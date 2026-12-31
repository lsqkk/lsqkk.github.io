import { quotaHeaders, quotaLoginUrl, quotaNeedsVerification } from '../../../../js/quota-session.mjs';
import {
    canPublishSubmission, mergeWorkspaces, nextReviewSchedule, normalizeNote, normalizeSubmission,
    normalizeWorkspace, submissionKey, OJ_BATCH_SIZE, OJ_SOLUTION_TITLE_LIMIT, OJ_SOLUTION_BODY_LIMIT,
} from './account-schema.mjs';

const cachePrefix = 'quark_oj_pending_v1:';
const workspacePrefix = 'quark_oj_workspace_v1:';
const guestWorkspaceKey = 'quark_oj_workspace_guest_v1';
const sessionStorageKey = 'quark_quota_session';
const DAY_MS = 86_400_000;

function currentAccount() {
    const headers = quotaHeaders();
    const token = headers.Authorization?.split(' ')[1]?.split('.')[0];
    try {
        const claims = JSON.parse(atob(token.replaceAll('-', '+').replaceAll('_', '/')));
        if (!claims.networkLimited && /^[a-f0-9]{64}$/.test(claims.sub)) return { id: claims.sub, headers };
    } catch {}
    return null;
}

function readBlogIdentity() {
    try {
        const p = window.QuarkUserProfile?.getProfile?.();
        if (p && (p.nickname || p.login)) {
            return {
                nickname: p.nickname || p.login || '',
                login: p.login || '',
                avatarUrl: p.avatarUrl || '',
                avatarColor: p.avatarColor || '#176952',
                profileUrl: p.profileUrl || '',
                loginType: p.loginType || '',
            };
        }
    } catch {}
    return { nickname: '', login: '', avatarUrl: '', avatarColor: '#176952', profileUrl: '', loginType: '' };
}

async function request(op, { headers = {}, data, problemId, before, signal, timeoutMs = 9_000 } = {}) {
    const query = new URLSearchParams({ view: 'quark-oj', op });
    if (problemId != null) query.set('p', String(problemId));
    if (before) query.set('before', before);
    const timeout = AbortSignal.timeout(timeoutMs);
    const response = await fetch(`__API_BASE__/api/db?${query}`, {
        method: data === undefined ? 'GET' : 'POST',
        headers: data === undefined ? headers : { ...headers, 'Content-Type': 'application/json' },
        body: data === undefined ? undefined : JSON.stringify(data),
        credentials: 'omit',
        redirect: 'error',
        cache: 'no-store',
        signal: signal ? AbortSignal.any([timeout, signal]) : timeout,
    });
    const result = await response.json().catch(() => ({}));
    if (!response.ok || result.error) {
        const error = new Error(result.error || '账号服务暂不可用，请稍后重试。');
        error.status = response.status;
        throw error;
    }
    return result;
}

function readPending(prefix) {
    const pending = new Map();
    try {
        for (let index = 0; index < localStorage.length; index++) {
            const key = localStorage.key(index);
            if (key?.startsWith(prefix)) {
                const entry = JSON.parse(localStorage.getItem(key));
                if (entry) pending.set(key.slice(prefix.length), entry);
            }
        }
    } catch {}
    return pending;
}

function readStoredWorkspace(storageKey) {
    try {
        const raw = localStorage.getItem(storageKey);
        if (raw) return normalizeWorkspace(JSON.parse(raw));
        // Migrate legacy favorites if present
        const legacyFavs = JSON.parse(localStorage.getItem('quark_oj_favorites') || '[]');
        if (Array.isArray(legacyFavs) && legacyFavs.length) {
            return normalizeWorkspace({ favorites: legacyFavs, favoritesUpdatedAt: Date.now() });
        }
    } catch {}
    return normalizeWorkspace({});
}

function writeStoredWorkspace(storageKey, workspace) {
    try {
        localStorage.setItem(storageKey, JSON.stringify(workspace));
        return true;
    } catch {
        return false;
    }
}

function keyForPending(context, entry) {
    const key = submissionKey(entry);
    const persisted = JSON.stringify(entry);
    context.pending.set(key, entry);
    try {
        localStorage.setItem(context.prefix + key, persisted);
        return true;
    } catch {
        return false;
    }
}

function mergeEntries(context) {
    return [...new Map([...context.entries, ...context.pending]).values()]
        .sort((a, b) => b.timestamp - a.timestamp || b.id.localeCompare(a.id));
}

async function importableEntry(old) {
    if (!old?.id?.startsWith('old-')) return normalizeSubmission(old);
    const material = JSON.stringify([old.problemId, old.timestamp, old.status, old.languageId, old.code]);
    const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(material));
    const id = 'legacy-' + Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, '0')).join('');
    return normalizeSubmission({ ...old, id });
}

function dayStamp(timestamp = Date.now()) {
    const date = new Date(timestamp + 8 * 3600_000);
    return date.toISOString().slice(0, 10);
}

export function openOjAccount(guestHistory, saveGuest) {
    const account = new EventTarget();
    let active = null;
    let guestWorkspace = readStoredWorkspace(guestWorkspaceKey);
    let initialReady;
    const changed = () => account.dispatchEvent(new Event('change'));

    function currentWorkspace() {
        return active ? active.workspace : guestWorkspace;
    }

    function persistWorkspace(next, { pushCloud = true } = {}) {
        const normalized = normalizeWorkspace(next);
        if (active) {
            active.workspace = normalized;
            const ok = writeStoredWorkspace(active.workspaceKey, normalized);
            if (pushCloud) scheduleWorkspacePush(active);
            changed();
            return ok;
        }
        guestWorkspace = normalized;
        const ok = writeStoredWorkspace(guestWorkspaceKey, normalized);
        try { localStorage.setItem('quark_oj_favorites', JSON.stringify(normalized.favorites)); } catch {}
        changed();
        return ok;
    }

    function scheduleWorkspacePush(context) {
        if (!context || active !== context) return;
        clearTimeout(context.workspaceTimer);
        context.workspaceDirty = true;
        context.workspaceTimer = setTimeout(() => { void pushWorkspace(context); }, 1200);
    }

    async function pullWorkspace(context) {
        try {
            const res = await request('workspace', { headers: context.headers, signal: context.controller.signal });
            if (active !== context || !res?.workspace) return;
            const merged = mergeWorkspaces(context.workspace, res.workspace);
            context.workspace = merged;
            context.lastWorkspaceSync = res.syncedAt || Date.now();
            writeStoredWorkspace(context.workspaceKey, merged);
            changed();
        } catch {}
    }

    async function pushWorkspace(context) {
        if (!context || active !== context) return;
        clearTimeout(context.workspaceTimer);
        context.workspaceDirty = false;
        try {
            const res = await request('workspace', {
                headers: context.headers,
                data: { workspace: context.workspace },
                signal: context.controller.signal,
            });
            if (active !== context || !res?.workspace) return;
            context.workspace = mergeWorkspaces(context.workspace, res.workspace);
            context.lastWorkspaceSync = res.syncedAt || Date.now();
            writeStoredWorkspace(context.workspaceKey, context.workspace);
            changed();
        } catch {
            if (active === context) context.workspaceDirty = true;
        }
    }

    async function pushProfile(context) {
        if (!context || active !== context) return;
        const identity = readBlogIdentity();
        const reviewCount = Object.values(context.workspace.notes || {})
            .reduce((sum, note) => sum + (Number(note.reviewCount) || 0), 0);
        try {
            const res = await request('profile', {
                headers: context.headers,
                data: { ...identity, reviewCount },
                signal: context.controller.signal,
            });
            if (active === context && res?.profile) {
                context.profile = res.profile;
                changed();
            }
        } catch {}
    }

    function refreshIdentity() {
        const login = currentAccount();
        if ((active?.id || '') === (login?.id || '')) {
            if (active) active.headers = login.headers;
            return false;
        }
        if (active) {
            clearTimeout(active.workspaceTimer);
            active.controller.abort();
        }
        if (!login) {
            active = null;
            guestWorkspace = readStoredWorkspace(guestWorkspaceKey);
        } else {
            const prefix = cachePrefix + login.id + ':';
            const wsKey = workspacePrefix + login.id;
            active = {
                ...login,
                prefix,
                workspaceKey: wsKey,
                workspace: readStoredWorkspace(wsKey),
                workspaceTimer: null,
                workspaceDirty: false,
                lastWorkspaceSync: 0,
                profile: null,
                controller: new AbortController(),
                entries: new Map(),
                pending: readPending(prefix),
                pulling: null,
                flushing: null,
                nextCursor: undefined,
                error: '',
                confirmed: false,
            };
        }
        changed();
        return true;
    }

    function rememberError(context, error) {
        if (active !== context) return;
        if (error?.status === 401) {
            context.confirmed = false;
            context.error = '登录已失效，请重新登录。';
        } else {
            context.error = error?.name === 'TimeoutError' || error instanceof TypeError
                ? '连接账号服务失败，请检查网络后重试。'
                : error?.message || '同步失败，请稍后重试。';
        }
    }

    async function pullPage(context, before) {
        const result = await request('history', { headers: context.headers, before, signal: context.controller.signal });
        if (active !== context) return undefined;
        for (const entry of result.entries ?? []) {
            const checked = normalizeSubmission(entry, Date.now(), { allowVerified: true });
            if (checked) context.entries.set(submissionKey(checked), checked);
        }
        context.confirmed = true;
        changed();
        return result.nextCursor;
    }

    async function initialPull(context) {
        try {
            const initialPage = await pullPage(context);
            if (context.nextCursor === undefined) context.nextCursor = initialPage;
            context.error = '';
        } catch (error) {
            rememberError(context, error);
        } finally {
            if (active === context) changed();
        }
    }

    async function loadOlder(context) {
        if (context.pulling || !context.nextCursor || active !== context) return context.pulling;
        context.pulling = (async () => {
            try {
                while (context.nextCursor && active === context) {
                    const previous = context.nextCursor;
                    const next = await pullPage(context, previous);
                    context.nextCursor = next === previous ? null : next;
                }
            } catch (error) {
                rememberError(context, error);
            } finally {
                context.pulling = null;
                if (active === context) changed();
            }
        })();
        return context.pulling;
    }

    function flush(context) {
        if (context.flushing || active !== context) return context.flushing;
        context.flushing = (async () => {
            await Promise.resolve();
            try {
                while (active === context) {
                    const batch = [];
                    for (const entry of context.pending.values()) {
                        const checked = normalizeSubmission(entry);
                        if (checked) batch.push(checked);
                        if (batch.length >= OJ_BATCH_SIZE) break;
                    }
                    if (!batch.length) break;
                    await request('sync', { headers: context.headers, data: { entries: batch }, signal: context.controller.signal });
                    if (active !== context) break;
                    context.confirmed = true;
                    context.error = '';
                    for (const entry of batch) {
                        const key = submissionKey(entry);
                        context.entries.set(key, entry);
                        context.pending.delete(key);
                        try { localStorage.removeItem(context.prefix + key); } catch {}
                    }
                }
            } catch (error) {
                rememberError(context, error);
            } finally {
                context.flushing = null;
                if (active === context) changed();
            }
        })();
        return context.flushing;
    }

    function syncNow() {
        refreshIdentity();
        const context = active;
        if (!context) return Promise.resolve();
        if (context.refreshing) return context.refreshing;
        context.refreshing = Promise.resolve(context.pulling).then(() => {
            if (active !== context) return;
            context.nextCursor = undefined;
            return initialPull(context);
        }).then(() => {
            void loadOlder(context);
            void pullWorkspace(context).then(() => context.workspaceDirty ? pushWorkspace(context) : null);
            void pushProfile(context);
            return flush(context);
        }).finally(() => {
            context.refreshing = null;
            if (active === context) changed();
        });
        changed();
        return context.refreshing;
    }

    Object.defineProperties(account, {
        accountId: { get: () => active?.id || '' },
        ready: { get: () => initialReady },
        confirmed: { get: () => Boolean(active?.confirmed) },
        syncing: { get: () => Boolean(active?.refreshing || active?.flushing || active?.pulling || active?.initializing) },
        workspace: { get: () => currentWorkspace() },
        profile: { get: () => active?.profile || null },
        identity: { get: () => readBlogIdentity() },
        lastSyncAt: { get: () => active?.lastWorkspaceSync || 0 },
        message: { get: () => {
            if (!active) return quotaHeaders().Authorization || quotaNeedsVerification()
                ? '如需账号同步，请使用 GitHub 或邮箱验证码重新登录。'
                : '游客的提交记录、草稿与复盘笔记保存在当前浏览器。';
            if (active.error) return active.error;
            if (account.syncing) return '正在同步博客账号云端数据…';
            const localOnly = [...active.pending.values()].filter(entry => !normalizeSubmission(entry)).length;
            if (localOnly) return `已同步账号记录，${localOnly} 条超出同步限制的记录仅保存在当前浏览器。`;
            return '已连接博客账号云端同步（提交 · 草稿 · 收藏 · 复习队列）。';
        } },
    });

    account.entries = () => active ? mergeEntries(active) : guestHistory();
    account.findEntry = async id => {
        if (!id) return undefined;
        const context = active;
        const find = () => account.entries().find(entry => entry.id === id);
        const immediate = find();
        if (immediate || !context) return immediate;
        await initialReady;
        if (active !== context) return undefined;
        const recent = find();
        if (recent) return recent;
        await loadOlder(context);
        return active === context ? find() : undefined;
    };
    account.guestCount = () => guestHistory().length;
    account.sync = syncNow;
    account.save = (entry, expectedAccountId) => {
        refreshIdentity();
        if (expectedAccountId !== undefined && expectedAccountId !== account.accountId) return false;
        if (!active) {
            const saved = saveGuest(entry);
            changed();
            return saved;
        }
        const saved = keyForPending(active, entry);
        void flush(active);
        changed();
        return saved;
    };

    // Cloud Workspace APIs
    account.favoritesSet = () => new Set(currentWorkspace().favorites || []);
    account.toggleFavorite = problemId => {
        const ws = currentWorkspace();
        const set = new Set(ws.favorites || []);
        if (set.has(problemId)) set.delete(problemId);
        else set.add(problemId);
        return persistWorkspace({ ...ws, favorites: [...set], favoritesUpdatedAt: Date.now() });
    };
    account.getDraft = (problemId, languageId) => {
        const key = `${problemId}:${languageId}`;
        return currentWorkspace().drafts?.[key] || null;
    };
    account.saveDraft = (problemId, languageId, code) => {
        const ws = currentWorkspace();
        const key = `${problemId}:${languageId}`;
        const drafts = { ...(ws.drafts || {}), [key]: { code, updatedAt: Date.now() } };
        return persistWorkspace({ ...ws, drafts });
    };
    account.getNote = problemId => currentWorkspace().notes?.[String(problemId)] || null;
    account.saveNote = (problemId, patch) => {
        const ws = currentWorkspace();
        const existing = ws.notes?.[String(problemId)] || { problemId };
        const next = normalizeNote({ ...existing, ...patch, problemId, updatedAt: Date.now() });
        if (!next) return false;
        const notes = { ...(ws.notes || {}), [String(problemId)]: next };
        return persistWorkspace({ ...ws, notes });
    };
    account.recordReview = (problemId, rating, extra = {}) => {
        const existing = account.getNote(problemId);
        const schedule = nextReviewSchedule(existing?.intervalDays || 0, rating);
        return account.saveNote(problemId, {
            ...extra,
            ...schedule,
            reviewCount: (existing?.reviewCount || 0) + 1,
        });
    };
    account.autoQueueMistake = (problemId, status) => {
        if (!['WA', 'TLE', 'MLE', 'RTE'].includes(status)) return false;
        const existing = account.getNote(problemId);
        if (existing?.nextReviewAt && existing.nextReviewAt > Date.now()) return false;
        const suggestedTag = status === 'TLE' ? 'complexity' : status === 'MLE' ? 'ds' : 'boundary';
        const tags = existing?.mistakeTags?.length ? existing.mistakeTags : [suggestedTag];
        return account.saveNote(problemId, {
            mistakeTags: tags,
            mastery: Math.min(existing?.mastery || 1, 1),
            intervalDays: 1,
            nextReviewAt: Date.now() + DAY_MS,
        });
    };
    account.dueReviews = (now = Date.now()) => {
        const notes = Object.values(currentWorkspace().notes || {});
        return notes
            .filter(note => note.nextReviewAt > 0 && note.nextReviewAt <= now)
            .sort((a, b) => a.nextReviewAt - b.nextReviewAt);
    };
    account.upcomingReviews = (now = Date.now()) => {
        const notes = Object.values(currentWorkspace().notes || {});
        return notes
            .filter(note => note.nextReviewAt > now)
            .sort((a, b) => a.nextReviewAt - b.nextReviewAt);
    };
    account.mistakeBreakdown = () => {
        const counts = new Map();
        for (const note of Object.values(currentWorkspace().notes || {})) {
            for (const tag of note.mistakeTags || []) {
                counts.set(tag, (counts.get(tag) || 0) + 1);
            }
        }
        return [...counts.entries()].sort((a, b) => b[1] - a[1]);
    };
    account.setDailyGoal = dailyGoal => {
        const ws = currentWorkspace();
        return persistWorkspace({ ...ws, prefs: { ...ws.prefs, dailyGoal, updatedAt: Date.now() } });
    };
    account.heatmapData = (numDays = 91) => {
        const counts = {};
        for (const entry of account.entries()) {
            const key = dayStamp(entry.timestamp);
            counts[key] = (counts[key] || 0) + 1;
        }
        if (active?.profile?.days) {
            for (const [k, v] of Object.entries(active.profile.days)) {
                counts[k] = Math.max(counts[k] || 0, Number(v) || 0);
            }
        }
        const now = Date.now();
        const cells = [];
        for (let i = numDays - 1; i >= 0; i--) {
            const day = dayStamp(now - i * DAY_MS);
            cells.push({ day, count: counts[day] || 0 });
        }
        return { cells, counts, todayCount: counts[dayStamp(now)] || 0 };
    };
    account.streakInfo = () => {
        const { counts } = account.heatmapData(120);
        const now = Date.now();
        const today = dayStamp(now);
        const yesterday = dayStamp(now - DAY_MS);
        let current = 0;
        let cursor = counts[today] ? now : counts[yesterday] ? now - DAY_MS : 0;
        while (cursor && counts[dayStamp(cursor)]) {
            current++;
            cursor -= DAY_MS;
        }
        return {
            current: Math.max(current, active?.profile?.streak || 0),
            todayCount: counts[today] || 0,
            dailyGoal: currentWorkspace().prefs?.dailyGoal || 2,
        };
    };

    // Server-Side Judge & Telemetry APIs
    account.judge = async ({ problemId, languageId, code, mode = 'submit', stdin, expected, signal }) => {
        const context = active;
        const identity = readBlogIdentity();
        const res = await request('judge', {
            headers: context?.headers || {},
            data: { problemId, languageId, code, mode, stdin, expected, identity },
            signal,
            timeoutMs: 65_000,
        });
        if (res.submission && mode === 'submit') {
            if (context && active === context) {
                const checked = normalizeSubmission(res.submission, Date.now(), { allowVerified: true });
                if (checked) {
                    context.entries.set(submissionKey(checked), checked);
                    context.confirmed = true;
                }
                if (res.profile) context.profile = res.profile;
                changed();
            } else if (!context) {
                saveGuest(res.submission);
                changed();
            }
        }
        return res;
    };
    account.problemMeta = problemId => request('problem_meta', { problemId });
    account.catalogStats = () => request('catalog_stats');
    account.leaderboard = () => request('leaderboard', { headers: active?.headers || {} });

    account.importGuest = async () => {
        const context = active;
        if (!context?.confirmed) return { count: 0, skipped: 0 };
        let count = 0;
        let skipped = 0;
        for (const entry of guestHistory()) {
            const checked = await importableEntry(entry);
            if (active !== context) break;
            if (!checked) { skipped++; continue; }
            const key = submissionKey(checked);
            if (context.entries.has(key) || context.pending.has(key)) continue;
            keyForPending(context, checked);
            count++;
        }
        // Also merge guest workspace (favorites/notes) into cloud workspace
        const mergedWs = mergeWorkspaces(context.workspace, guestWorkspace);
        context.workspace = mergedWs;
        writeStoredWorkspace(context.workspaceKey, mergedWs);
        await Promise.all([flush(context), pushWorkspace(context)]);
        const pending = context.pending.size;
        return { count, skipped, pending };
    };
    account.solutions = problemId => request('solutions', {
        problemId, headers: active?.headers, signal: active?.controller.signal,
    });
    account.publish = async (problemId, submission, values) => {
        const context = active;
        if (!context?.confirmed) throw new Error('请先登录并完成账号同步。');
        await flush(context);
        if (active !== context) throw new Error('登录账号已切换。');
        const profile = readBlogIdentity();
        return request('publish', {
            problemId, headers: context.headers, signal: context.controller.signal,
            data: {
                ...values,
                submission,
                authorName: profile?.login ? profile.nickname || profile.login : undefined,
                authorAvatar: profile?.avatarUrl || undefined,
            },
        });
    };
    account.withdraw = problemId => request('withdraw', {
        problemId, headers: active?.headers, data: {}, signal: active?.controller.signal,
    });
    account.likeSolution = (problemId, author) => {
        if (!active?.confirmed) throw new Error('请先登录博客账号后再点赞。');
        return request('like_solution', {
            problemId, headers: active.headers, data: { author }, signal: active.controller.signal,
        });
    };

    refreshIdentity();
    const context = active;
    if (context) {
        context.initializing = true;
        initialReady = initialPull(context).then(() => {
            context.initializing = false;
            void loadOlder(context);
            void flush(context);
            void pullWorkspace(context);
            void pushProfile(context);
        });
    } else initialReady = Promise.resolve();

    window.addEventListener('online', () => void syncNow());
    window.addEventListener('storage', event => {
        if (!event.key || event.key === sessionStorageKey) {
            void syncNow();
        } else if (active && event.key.startsWith(active.prefix) && event.newValue) {
            const queue = readPending(active.prefix);
            for (const [key, entry] of queue) active.pending.set(key, entry);
            changed();
        } else if (!active && event.key.startsWith('quark_oj_')) {
            guestWorkspace = readStoredWorkspace(guestWorkspaceKey);
            changed();
        }
    });
    window.addEventListener('focus', () => {
        if (refreshIdentity() || active?.error) void syncNow();
    });
    return account;
}

function element(tag, text, className) {
    const item = document.createElement(tag);
    if (text != null && text !== '') item.textContent = text;
    if (className) item.className = className;
    return item;
}

function button(text, action, className = '') {
    const item = element('button', text, className);
    item.type = 'button';
    item.addEventListener('click', action);
    return item;
}

function loginLink(text = '登录并同步 ↗', className = '') {
    const login = element('a', text, className);
    login.href = quotaLoginUrl();
    return login;
}

function avatarNode(identity, sizeClass = '') {
    if (identity?.avatarUrl) {
        const img = document.createElement('img');
        img.src = identity.avatarUrl;
        img.alt = identity.nickname || identity.login || '头像';
        img.className = `oj-avatar ${sizeClass}`.trim();
        img.referrerPolicy = 'no-referrer';
        img.loading = 'lazy';
        return img;
    }
    const letter = (identity?.nickname || identity?.login || '游').trim().charAt(0).toUpperCase();
    const fallback = element('span', letter, `oj-avatar oj-avatar-fallback ${sizeClass}`.trim());
    fallback.style.background = identity?.avatarColor || 'var(--oj-accent)';
    return fallback;
}

export function mountOjHeaderAccount(host, account) {
    if (!host) return;
    function render() {
        const signedIn = Boolean(account.accountId);
        const identity = account.identity;
        const streak = account.streakInfo().current;
        const dueCount = account.dueReviews().length;
        const pill = element('div', '', 'oj-account-pill');

        if (signedIn) {
            const profileLink = element('a', '', 'oj-account-trigger');
            profileLink.href = '/a/account';
            profileLink.title = `${identity.nickname || identity.login || '博客账号'} · 点击进入账号管理`;
            const dot = element('span', '', `oj-sync-dot ${account.syncing ? 'is-syncing' : account.confirmed ? 'is-ok' : 'is-warn'}`);
            dot.setAttribute('aria-hidden', 'true');
            const name = element('span', identity.nickname || identity.login || '已登录账号', 'oj-account-name');
            profileLink.append(avatarNode(identity, 'is-sm'), name, dot);
            pill.append(profileLink);
            if (streak > 0) {
                const flame = element('span', `🔥 ${streak}天`, 'oj-pill-stat');
                flame.title = `已连续练习 ${streak} 天`;
                pill.append(flame);
            }
            if (dueCount > 0) {
                const due = element('a', `复习 ${dueCount}`, 'oj-pill-due');
                due.href = '/a/oj#oj-review-section';
                due.title = `今日有 ${dueCount} 道题待复习`;
                pill.append(due);
            }
        } else {
            const login = loginLink('登录同步 ↗', 'oj-pill-login');
            pill.append(login);
        }
        host.replaceChildren(pill);
    }
    account.addEventListener('change', render);
    window.addEventListener('quark-profile-updated', render);
    render();
}

export function mountOjSync(host, account) {
    if (!host) return;
    const header = element('div', '', 'oj-sync-head');
    const summary = element('div', '', 'oj-sync-stats');
    const status = element('p', '', 'oj-muted');
    status.setAttribute('role', 'status');
    const actions = element('div', '', 'oj-actions');
    const message = element('p', '', 'oj-muted');
    message.setAttribute('role', 'status');
    let importing = false;

    const retry = button('立即同步', () => void account.sync());
    const importButton = button('导入此浏览器的游客记录', async () => {
        importing = true;
        render();
        try {
            const { count, skipped, pending } = await account.importGuest();
            message.textContent = `已加入账号同步 ${count} 条${pending ? '，部分记录待同步' : ''}${skipped ? `，跳过 ${skipped} 条无法导入的记录` : ''}。`;
        } catch {
            message.textContent = '导入失败，请稍后重试。';
        } finally {
            importing = false;
            render();
        }
    });
    const manage = element('a', '账号管理 ↗', 'oj-button');
    manage.href = '/a/account';
    const login = loginLink('登录博客账号 · 开启云端同步 ↗', 'oj-button is-primary');
    actions.append(retry, importButton, manage, login);

    function render() {
        const signedIn = Boolean(account.accountId);
        const identity = account.identity;
        const ws = account.workspace;
        const entries = account.entries();
        const verifiedCount = entries.filter(e => e.verified && e.status === 'AC').length;
        const draftCount = Object.keys(ws.drafts || {}).length;
        const noteCount = Object.keys(ws.notes || {}).length;
        const favCount = (ws.favorites || []).length;

        header.replaceChildren();
        if (signedIn) {
            const info = element('div', '', 'oj-sync-identity');
            const titleRow = element('div', '', 'oj-sync-name-row');
            titleRow.append(
                element('strong', identity.nickname || identity.login || '已连接博客账号'),
                element('span', account.confirmed ? '云端实时同步' : '待验证', `oj-badge ${account.confirmed ? 'is-good' : 'is-warn'}`)
            );
            const sub = identity.login ? `@${identity.login}` : 'GitHub / 邮箱认证账号';
            info.append(titleRow, element('span', sub, 'oj-muted'));
            header.append(avatarNode(identity, 'is-md'), info);
        } else {
            const info = element('div', '', 'oj-sync-identity');
            info.append(
                element('strong', '游客本地模式'),
                element('span', '登录博客账号后，提交记录、云端草稿、收藏夹与遗忘曲线复习队列将跨设备同步，并参与站内练习榜。', 'oj-muted')
            );
            header.append(avatarNode({ nickname: '游', avatarColor: '#64748b' }, 'is-md'), info);
        }

        summary.replaceChildren(
            element('span', `提交 ${entries.length}`),
            element('span', `服务端认证 AC ${verifiedCount}`),
            element('span', `云草稿 ${draftCount}`),
            element('span', `复盘笔记 ${noteCount}`),
            element('span', `收藏 ${favCount}`),
        );

        status.textContent = account.message;
        retry.hidden = !signedIn;
        retry.disabled = account.syncing;
        importButton.hidden = !signedIn || !account.guestCount();
        importButton.disabled = importing || !account.confirmed;
        manage.hidden = !account.confirmed;
        login.hidden = account.confirmed;
        login.textContent = signedIn ? '重新登录 ↗' : '登录博客账号 · 开启云端同步 ↗';
    }
    host.replaceChildren(header, summary, status, actions, message);
    account.addEventListener('change', render);
    render();
}

export function mountOjSolutions(host, { account, problemId, languages }) {
    if (!host) return;
    const list = element('div', '', 'oj-solutions-list');
    const status = element('p', '正在加载题解…', 'oj-muted');
    status.setAttribute('role', 'status');
    const signedOut = element('p', '登录并通过本题后可以发布题解。', 'oj-muted');
    signedOut.append(' ', loginLink('登录 ↗'));
    const gate = element('p', '', 'oj-muted');

    const form = element('form', '', 'oj-solution-form');
    const title = element('input');
    title.type = 'text';
    title.maxLength = OJ_SOLUTION_TITLE_LIMIT;
    title.required = true;
    const titleLabel = element('label', '题解标题');
    titleLabel.append(title);
    const explanation = element('textarea');
    explanation.rows = 5;
    explanation.maxLength = OJ_SOLUTION_BODY_LIMIT;
    explanation.required = true;
    explanation.placeholder = '用 Markdown 说明思路、关键步骤和复杂度';
    const explanationLabel = element('label', '正文');
    explanationLabel.append(explanation);
    const selection = element('select');
    const selectionLabel = element('label', '附上通过的提交');
    selectionLabel.append(selection);
    const code = element('pre');
    const attachment = element('details', '', 'oj-solution-detail');
    const attachmentLabel = element('summary');
    attachment.append(attachmentLabel, code);
    const disclosure = element('p', '发布后，正文与所附源码将公开显示。', 'oj-muted');
    const actions = element('div', '', 'oj-actions');
    const submit = element('button', '发布题解', 'is-primary');
    submit.type = 'submit';
    const withdraw = button('撤下题解', async () => {
        if (!await window.QuarkDialog.confirm({ title: '撤下题解', message: '要撤下这篇公开题解吗？', confirmLabel: '撤下', danger: true })) return;
        await update('题解已撤下。', () => account.withdraw(problemId));
    });
    actions.append(submit, withdraw);
    form.append(titleLabel, explanationLabel, selectionLabel, attachment, disclosure, actions);
    host.replaceChildren(element('h2', '题解'), status, list, signedOut, gate, form);

    let own;
    let selectedKey = '';
    let solutionsLoaded = false;
    let busy = false;
    let owner = account.accountId;
    let requestId = 0;
    const languageName = id => languages[id]?.[0] || `语言 ${id}`;
    const dateFormat = new Intl.DateTimeFormat('zh-CN', { dateStyle: 'short', timeStyle: 'medium' });
    function attachments() {
        const options = new Map();
        for (const entry of account.entries()) {
            if (entry.problemId === problemId && canPublishSubmission(normalizeSubmission(entry, Date.now(), { allowVerified: true }))) {
                options.set(submissionKey(entry), entry);
            }
        }
        if (own?.submission && !options.has(own.submission)) {
            options.set(own.submission, { ...own, timestamp: Number(own.submission.slice(0, 13)) });
        }
        return options;
    }
    function renderState() {
        const options = attachments();
        if (!options.has(selectedKey)) selectedKey = own?.submission || options.keys().next().value || '';
        const selected = options.get(selectedKey);
        const labels = Array.from(options, ([key, entry]) => {
            const current = own?.submission === key ? ' · 当前已发布' : '';
            const ver = entry.verified ? ' · 服务端认证' : '';
            return `${dateFormat.format(entry.timestamp)} · ${languageName(entry.languageId)}${ver}${current}`;
        });
        const currentOptions = Array.from(selection.options);
        const keys = [...options.keys()];
        if (currentOptions.length !== options.size
            || !currentOptions.every((option, index) => option.value === keys[index] && option.text === labels[index])) {
            selection.replaceChildren(...keys.map((key, index) => new Option(labels[index], key)));
        }
        selection.value = selectedKey;
        selectionLabel.hidden = options.size < 2;
        selection.disabled = busy;
        attachment.hidden = !selected;
        attachmentLabel.textContent = selected ? `预览源码 · ${languageName(selected.languageId)}` : '';
        code.textContent = selected?.code || '';
        signedOut.hidden = Boolean(account.accountId);
        gate.hidden = !account.accountId || !solutionsLoaded || Boolean(account.confirmed && (selected || own));
        gate.textContent = account.confirmed
            ? '通过本题后，这里会显示发布入口。'
            : '同步账号后可以发布题解。';
        form.hidden = !solutionsLoaded || !account.confirmed || (!selected && !own);
        submit.disabled = busy || !selected;
        withdraw.disabled = busy;
        withdraw.hidden = !own;
        submit.textContent = own ? '更新题解' : '发布题解';
    }

    function renderSolution(solution) {
        const detail = element('details', '', 'oj-solution-detail');
        const summary = element('summary');
        const isOwn = solution.author === own?.author;
        const label = solution.authorName || (isOwn ? '我的题解' : `练习者 ${solution.author.slice(0, 6)}`);
        summary.append(element('strong', solution.title), element('span', label, 'oj-muted'));
        if (solution.verified) {
            summary.append(element('span', '✓ 服务端认证', 'oj-badge is-good oj-verified-chip'));
        }
        const explanationEl = element('div', solution.explanation, 'oj-solution-text');
        if (window.QuarkSafeMarkdown) {
            explanationEl.classList.add('oj-markdown');
            explanationEl.innerHTML = window.QuarkSafeMarkdown(solution.explanation);
        }
        const footer = element('div', '', 'oj-actions oj-solution-foot');
        footer.append(element('span', languageName(solution.languageId), 'oj-muted'));
        const likeBtn = button(`👍 有帮助 (${solution.likes || 0})`, async () => {
            if (!account.confirmed) {
                status.textContent = '请先登录博客账号后再点赞题解。';
                return;
            }
            likeBtn.disabled = true;
            try {
                const res = await account.likeSolution(problemId, solution.author);
                solution.likes = res.likes;
                solution.liked = res.liked;
                likeBtn.textContent = `👍 有帮助 (${res.likes})`;
                likeBtn.classList.toggle('is-primary', res.liked);
            } catch (err) {
                status.textContent = err.message || '点赞失败。';
            } finally {
                likeBtn.disabled = false;
            }
        }, solution.liked ? 'oj-like-btn is-primary' : 'oj-like-btn');
        footer.append(likeBtn);

        detail.append(summary, explanationEl, footer, element('pre', solution.code));
        return detail;
    }

    async function load(success = '') {
        const sequence = ++requestId;
        try {
            const data = await account.solutions(problemId);
            if (sequence !== requestId) return;
            own = data.own;
            selectedKey = own?.submission || '';
            solutionsLoaded = true;
            const solutions = data.solutions ?? [];
            if (own && !solutions.some(item => item.author === own.author)) solutions.unshift(own);
            list.replaceChildren(...solutions.map(renderSolution));
            title.value = own?.title || '';
            explanation.value = own?.explanation || '';
            status.textContent = success || (solutions.length ? '' : '还没有公开题解。');
        } catch (error) {
            if (sequence !== requestId) return;
            status.replaceChildren('题解加载失败。 ', button('重试', () => void load()));
        } finally {
            if (sequence === requestId) renderState();
        }
    }

    async function update(success, operation) {
        busy = true;
        status.textContent = '正在保存…';
        renderState();
        try {
            await operation();
            await load(success);
        } catch (error) {
            status.textContent = error.message || '操作失败，请稍后重试。';
        } finally {
            busy = false;
            renderState();
        }
    }

    form.addEventListener('submit', event => {
        event.preventDefault();
        if (!selectedKey || busy) return;
        const submission = selectedKey;
        void update('题解已发布。', () => account.publish(problemId, submission, {
            title: title.value, explanation: explanation.value,
        }));
    });
    selection.addEventListener('change', () => {
        selectedKey = selection.value;
        renderState();
    });
    account.addEventListener('change', () => {
        if (owner !== account.accountId) {
            owner = account.accountId;
            own = null;
            selectedKey = '';
            solutionsLoaded = false;
            title.value = '';
            explanation.value = '';
            void load();
        }
        renderState();
    });
    renderState();
    void load();
}
