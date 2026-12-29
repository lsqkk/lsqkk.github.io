const scheduleKey = 'quark_personal_notices';
const readKey = 'quark_notice_reads';
const inboxKey = 'quark_live_notices';
const timerKey = 'quark_notice_timers';
const rtdbStateKey = 'quark_notice_rtdb_state';
const pomodoroKey = 'quark:focus-relay:v1';
const maxLiveNotices = 50;

const labels = {
    announcement: '站点公告',
    celebration: '节日庆祝',
    personal: '个人提醒',
    social: '账号互动',
    timer: '定时提醒',
    system: '站内提醒',
};

const apiBase = '__API_BASE__';

function readJson(key, fallback) {
    try {
        const raw = localStorage.getItem(key);
        return raw ? JSON.parse(raw) : fallback;
    } catch { return fallback; }
}

function writeJson(key, value) {
    try {
        localStorage.setItem(key, JSON.stringify(value));
    } catch {}
}

export function localDate(date = new Date()) {
    const pad = (n) => String(n).padStart(2, '0');
    return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

export function formatTimeAgo(timestamp) {
    const diff = Math.max(0, Date.now() - Number(timestamp || 0));
    if (diff < 60_000) return '刚刚';
    if (diff < 3_600_000) return `${Math.floor(diff / 60_000)} 分钟前`;
    if (diff < 86_400_000) return `${Math.floor(diff / 3_600_000)} 小时前`;
    return localDate(new Date(timestamp));
}

function formatRemaining(ms) {
    const total = Math.max(0, Math.ceil(ms / 1000));
    const h = Math.floor(total / 3600);
    const m = Math.floor((total % 3600) / 60);
    const s = total % 60;
    const pad = (n) => String(n).padStart(2, '0');
    return h > 0 ? `${h}:${pad(m)}:${pad(s)}` : `${pad(m)}:${pad(s)}`;
}

function safeHref(raw) {
    if (typeof raw !== 'string') return '';
    return /^\/(?![\/\\])/.test(raw) ? raw : '';
}

function currentUserInfo() {
    try {
        const profile = window.QuarkUserProfile?.getProfile?.();
        const uid = window.QuarkUserProfile?.getUid?.() || localStorage.getItem('quark_uid') || '';
        const hasLogin = Boolean(
            localStorage.getItem('github_user') ||
            localStorage.getItem('qb_user') ||
            localStorage.getItem('github_code')
        );
        return {
            hasLogin,
            uid,
            login: String(profile?.login || '').trim(),
            nickname: String(profile?.nickname || localStorage.getItem('nickname') || '').trim(),
            loginType: String(profile?.loginType || localStorage.getItem('quark_login_type') || ''),
        };
    } catch {
        return { hasLogin: false, uid: '', login: '', nickname: '', loginType: '' };
    }
}

export function getPersonalNotices() {
    const entries = readJson(scheduleKey, []);
    return Array.isArray(entries) ? entries : [];
}

export function savePersonalNotices(entries) {
    writeJson(scheduleKey, entries);
    window.dispatchEvent(new Event('quark-notices-updated'));
}

export function getLiveNotices() {
    const entries = readJson(inboxKey, []);
    return Array.isArray(entries) ? entries : [];
}

function saveLiveNotices(entries) {
    const trimmed = entries.slice(0, maxLiveNotices);
    writeJson(inboxKey, trimmed);
    window.dispatchEvent(new Event('quark-notices-updated'));
    return trimmed;
}

export function getNoticeTimers() {
    const entries = readJson(timerKey, []);
    return Array.isArray(entries) ? entries : [];
}

function saveNoticeTimers(entries) {
    writeJson(timerKey, entries);
    window.dispatchEvent(new Event('quark-notices-updated'));
}

export function scheduleTimer({ title, minutes, content = '', href = '' }) {
    const mins = Number(minutes);
    if (!Number.isFinite(mins) || mins <= 0 || mins > 720) {
        throw new Error('定时时长需在 1 到 720 分钟之间');
    }
    const now = Date.now();
    const timer = {
        id: `timer-${now}-${Math.random().toString(36).slice(2, 7)}`,
        title: String(title || '倒计时提醒').trim().slice(0, 80),
        content: String(content || `设定的 ${mins} 分钟提醒时间到了。`).trim().slice(0, 240),
        durationMinutes: mins,
        createdAt: now,
        dueAt: now + Math.round(mins * 60_000),
        href: safeHref(href),
    };
    saveNoticeTimers([timer, ...getNoticeTimers()]);
    return timer;
}

export function cancelTimer(id) {
    const next = getNoticeTimers().filter((item) => item.id !== id);
    saveNoticeTimers(next);
}

export function getBrowserPermission() {
    if (typeof window === 'undefined' || !('Notification' in window)) return 'unsupported';
    return Notification.permission;
}

export async function requestBrowserPermission() {
    if (getBrowserPermission() === 'unsupported') return 'unsupported';
    try {
        const result = await Notification.requestPermission();
        if (result === 'granted') {
            await window.QuarkUserPreferences?.update?.({ noticeBrowserPush: true }, { sync: false });
        }
        window.dispatchEvent(new CustomEvent('quark-notices-permission', { detail: result }));
        window.dispatchEvent(new Event('quark-notices-updated'));
        return result;
    } catch {
        return getBrowserPermission();
    }
}

export async function sendBrowserNotification(item) {
    if (getBrowserPermission() !== 'granted') return false;
    const prefs = window.QuarkUserPreferences?.get?.();
    if (prefs?.noticeBrowserPush === false && !item?.forceBrowser) return false;
    const title = item.title || '奇夸克通知';
    const body = item.content || '';
    const href = safeHref(item.action?.href) || '/';
    const tag = item.id || `quark-notice-${Date.now()}`;
    const options = {
        body,
        tag,
        icon: '/assets/img/logo.png',
        badge: '/assets/img/logo.png',
        data: { url: href },
    };
    try {
        if ('serviceWorker' in navigator) {
            const reg = await navigator.serviceWorker.getRegistration();
            if (reg?.showNotification) {
                await reg.showNotification(title, options);
                return true;
            }
        }
    } catch { /* fallback to Notification constructor */ }
    try {
        const n = new Notification(title, options);
        n.onclick = () => {
            try { window.focus(); } catch {}
            if (href && href !== location.pathname + location.search + location.hash) {
                location.href = href;
            }
            n.close();
        };
        return true;
    } catch {
        return false;
    }
}

let toastEl = null;
let toastTimer = null;

function ensureToast() {
    if (toastEl?.isConnected) return toastEl;
    toastEl = document.createElement('aside');
    toastEl.id = 'quark-notice-toast';
    toastEl.className = 'quark-notice-toast glass-surface glass-popover';
    toastEl.setAttribute('role', 'status');
    toastEl.setAttribute('aria-live', 'polite');
    toastEl.innerHTML = `
        <span class="quark-toast-icon" aria-hidden="true">
            <svg class="interface-icon" width="16" height="16"><use href="/assets/img/interface-icons.svg#bell"></use></svg>
        </span>
        <div class="quark-toast-copy">
            <strong data-toast-title></strong>
            <p data-toast-body></p>
        </div>
        <a data-toast-link hidden></a>
        <button type="button" data-toast-close aria-label="关闭提醒">×</button>
    `;
    toastEl.querySelector('[data-toast-close]').addEventListener('click', () => hideToast());
    toastEl.querySelector('[data-toast-link]').addEventListener('click', () => hideToast());
    document.body.append(toastEl);
    return toastEl;
}

function hideToast() {
    clearTimeout(toastTimer);
    if (!toastEl) return;
    toastEl.classList.remove('is-visible');
}

export function showToast(item, duration = 6000) {
    if (!document.body || !item?.title) return;
    const el = ensureToast();
    el.querySelector('[data-toast-title]').textContent = item.title;
    const bodyEl = el.querySelector('[data-toast-body]');
    bodyEl.textContent = item.content || '';
    bodyEl.hidden = !item.content;
    const linkEl = el.querySelector('[data-toast-link]');
    const href = safeHref(item.action?.href);
    if (href) {
        linkEl.href = href;
        linkEl.textContent = item.action.label || '查看';
        linkEl.hidden = false;
    } else {
        linkEl.hidden = true;
    }
    el.classList.add('is-visible');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(hideToast, duration);
}

export function pushSiteNotice(input, options = {}) {
    if (!input?.title) return null;
    const now = Number(input.createdAt) || Date.now();
    const id = input.id || `live-${now}-${Math.random().toString(36).slice(2, 7)}`;
    const existing = getLiveNotices();
    if (existing.some((item) => item.id === id)) return null;
    const entry = {
        id,
        title: String(input.title).slice(0, 120),
        content: String(input.content || '').slice(0, 420),
        kind: input.kind || 'system',
        startDate: localDate(new Date(now)),
        createdAt: now,
        ...(safeHref(input.action?.href) ? {
            action: { label: String(input.action.label || '查看').slice(0, 24), href: safeHref(input.action.href) }
        } : {}),
    };
    saveLiveNotices([entry, ...existing]);
    if (options.toast !== false) showToast(entry);
    if (options.browser !== false) void sendBrowserNotification(entry);
    return entry;
}

let feed;
export function loadSiteNotices() {
    return feed ??= fetch('/json/notices.json').then((response) => {
        if (!response.ok) throw new Error('站点通知暂时无法加载');
        return response.json();
    }).catch((error) => {
        feed = undefined;
        throw error;
    });
}

export function organizeNotices(entries, today = localDate()) {
    const items = entries.flatMap((entry) => {
        if (!entry?.id || !entry.title) return [];
        if (entry.kind === 'social' || entry.kind === 'timer' || entry.kind === 'system') {
            return [{
                ...entry,
                date: entry.startDate || localDate(new Date(entry.createdAt || Date.now())),
                state: 'active',
                key: entry.id,
            }];
        }
        const year = Number(today.slice(0, 4));
        const firstYear = Math.max(year, Number(entry.startDate?.slice(0, 4)) || year);
        const years = [...new Set(Array.from({ length: 9 }, (_, index) => year - 8 + index)
            .concat(Array.from({ length: 9 }, (_, index) => firstYear + index)))];
        let dates = entry.annual
            ? years.map((y) => `${y}-${entry.annual}`)
                .filter((date) => (!entry.startDate || date >= entry.startDate) && localDate(new Date(`${date}T12:00:00`)) === date)
            : [entry.startDate];
        if (entry.annual) dates = [dates.filter((date) => date < today).at(-1),
            dates.find((date) => date === today), dates.find((date) => date > today)];
        return dates.filter(Boolean).map((date) => {
            const end = entry.annual ? date : entry.endDate;
            const state = date > today ? 'upcoming' : end && end < today ? 'archive' : 'active';
            return { ...entry, date, state, key: `${entry.id}@${date}` };
        });
    });
    const sortDesc = (a, b) => {
        const ta = a.createdAt || Date.parse(`${a.date}T00:00:00`) || 0;
        const tb = b.createdAt || Date.parse(`${b.date}T00:00:00`) || 0;
        return tb - ta || b.date.localeCompare(a.date);
    };
    return {
        active: items.filter((item) => item.state === 'active').sort(sortDesc),
        upcoming: items.filter((item) => item.state === 'upcoming').sort((a, b) => a.date.localeCompare(b.date)),
        archive: items.filter((item) => item.state === 'archive').sort(sortDesc),
    };
}

function noticeCategory(item) {
    if (item.kind === 'social') return 'social';
    if (item.kind === 'personal' || item.kind === 'timer') return 'reminder';
    return 'announcement';
}

async function fetchDbJson(path) {
    if (!apiBase || !/^https?:\/\//i.test(apiBase)) return null;
    const url = `${apiBase}/api/db?path=${encodeURIComponent(path)}`;
    const response = await fetch(url, { credentials: 'omit' });
    if (!response.ok) return null;
    const payload = await response.json().catch(() => null);
    return payload?.data ?? payload ?? null;
}

function isMyMessage(msg, user) {
    if (!msg) return false;
    if (msg.uid && user.uid && msg.uid === user.uid) return true;
    const login = String(msg.login || '').toLowerCase();
    if (login && user.login && login === user.login.toLowerCase()) return true;
    if (user.nickname && msg.nickname && msg.nickname === user.nickname && !msg.login) return true;
    return false;
}

let serverSyncing = false;
async function syncServerNotices() {
    if (serverSyncing || document.hidden) return;
    serverSyncing = true;
    try {
        const raw = await fetchDbJson('site_notices').catch(() => null);
        const serverMap = raw && typeof raw === 'object' ? raw : {};
        const serverItems = Object.entries(serverMap)
            .map(([key, item]) => ({ ...(item || {}), id: String(item?.id || key) }))
            .filter((item) => item.id && (item.content || item.title));
        const serverIds = new Set(serverItems.map((item) => item.id));
        const current = getLiveNotices();
        const nonServer = current.filter((item) => !item?.fromServer && !String(item?.id || '').startsWith('srv-'));
        const existingById = new Map(current.map((item) => [String(item?.id || ''), item]));
        let changed = current.some((item) => (item?.fromServer || String(item?.id || '').startsWith('srv-')) && !serverIds.has(String(item.id)));
        const mergedServer = serverItems
            .sort((a, b) => (Number(b.createdAt) || 0) - (Number(a.createdAt) || 0))
            .map((item) => {
                const prev = existingById.get(item.id);
                const nextTitle = String(item.title || item.content || '站点公告').slice(0, 80);
                const nextContent = String(item.content || item.title || '').slice(0, 600);
                const nextCreatedAt = Number(item.createdAt) || Date.now();
                if (!prev || !prev.fromServer || prev.content !== nextContent || prev.title !== nextTitle || Number(prev.createdAt) !== nextCreatedAt) changed = true;
                const action = item.href && safeHref(item.href)
                    ? { label: '查看详情', href: safeHref(item.href) }
                    : undefined;
                return {
                    id: item.id,
                    fromServer: true,
                    kind: ['announcement', 'celebration', 'system'].includes(item.kind) ? item.kind : 'announcement',
                    title: nextTitle,
                    content: nextContent,
                    createdAt: nextCreatedAt,
                    ...(action ? { action } : {}),
                };
            });
        if (changed) {
            saveLiveNotices([...mergedServer, ...nonServer].sort((a, b) => (Number(b.createdAt) || 0) - (Number(a.createdAt) || 0)));
        }
    } finally {
        serverSyncing = false;
    }
}

let rtdbSyncing = false;
async function syncSocialNotices() {
    if (rtdbSyncing || document.hidden) return;
    const prefs = window.QuarkUserPreferences?.get?.();
    if (prefs?.noticeSocial === false) return;
    const user = currentUserInfo();
    if (!user.hasLogin || !user.uid) return;
    rtdbSyncing = true;
    try {
        const allState = readJson(rtdbStateKey, {});
        const state = allState[user.uid] && typeof allState[user.uid] === 'object'
            ? allState[user.uid]
            : null;
        const seeded = Boolean(state);
        const nextState = state ? { ...state } : {
            stickyTs: 0,
            likeTotal: null,
            lybTs: 0,
            seededAt: Date.now(),
        };

        const [stickiesRaw, likesRaw, lybRaw] = await Promise.all([
            fetchDbJson(`user_space_stickies/${user.uid}/messages`).catch(() => null),
            fetchDbJson(`user_space_likes/${user.uid}`).catch(() => null),
            fetchDbJson('chatrooms/lsqkk-lyb/messages').catch(() => null),
        ]);

        // 1. 随心贴新留言
        if (stickiesRaw && typeof stickiesRaw === 'object') {
            const entries = Object.entries(stickiesRaw)
                .map(([key, val]) => ({ key, ...(val || {}) }))
                .filter((item) => item && item.text);
            const maxTs = entries.reduce((max, item) => Math.max(max, Number(item.timestamp) || 0), nextState.stickyTs || 0);
            if (seeded) {
                entries
                    .filter((item) => (Number(item.timestamp) || 0) > (nextState.stickyTs || 0))
                    .filter((item) => !user.login || String(item.authorLogin || '').toLowerCase() !== user.login.toLowerCase())
                    .sort((a, b) => (a.timestamp || 0) - (b.timestamp || 0))
                    .slice(-3)
                    .forEach((item) => {
                        pushSiteNotice({
                            id: `social-sticky-${user.uid}-${item.key}`,
                            kind: 'social',
                            title: `${item.authorNickname || '访客'} 在你的随心贴留言了`,
                            content: String(item.text).slice(0, 140),
                            createdAt: Number(item.timestamp) || Date.now(),
                            action: { label: '去随心贴查看', href: '/space/#stickies' },
                        });
                    });
            }
            nextState.stickyTs = maxTs;
        }

        // 2. 主页点赞
        if (likesRaw && typeof likesRaw === 'object') {
            const total = Number(likesRaw.total) || 0;
            if (seeded && nextState.likeTotal !== null && total > nextState.likeTotal) {
                const delta = total - nextState.likeTotal;
                pushSiteNotice({
                    id: `social-like-${user.uid}-${total}`,
                    kind: 'social',
                    title: `你的个人主页收到 ${delta} 个新点赞`,
                    content: `当前累计获赞 ${total} 次，去看看你的主页吧。`,
                    createdAt: Date.now(),
                    action: { label: '打开个人主页', href: '/space/' },
                });
            }
            nextState.likeTotal = total;
        }

        // 3. 留言板回复 / @提及
        if (lybRaw && typeof lybRaw === 'object') {
            const messages = Object.entries(lybRaw)
                .map(([key, val]) => ({ key, ...(val || {}) }))
                .filter((msg) => msg && msg.text);
            const myIds = new Set(messages.filter((msg) => isMyMessage(msg, user)).map((msg) => msg.key));
            const maxTs = messages.reduce((max, msg) => Math.max(max, Number(msg.timestamp) || 0), nextState.lybTs || 0);
            if (seeded) {
                const nameTokens = [user.nickname, user.login].filter((n) => n && n.length >= 2);
                messages
                    .filter((msg) => (Number(msg.timestamp) || 0) > (nextState.lybTs || 0))
                    .filter((msg) => !isMyMessage(msg, user))
                    .filter((msg) => {
                        const repliedToMe = msg.replyTo && myIds.has(String(msg.replyTo));
                        const repliedUid = msg.replyToUid && msg.replyToUid === user.uid;
                        const mentioned = nameTokens.some((tok) =>
                            String(msg.text).includes(`@${tok}`) || String(msg.replyToName || '') === tok
                        );
                        return repliedToMe || repliedUid || mentioned;
                    })
                    .sort((a, b) => (a.timestamp || 0) - (b.timestamp || 0))
                    .slice(-3)
                    .forEach((msg) => {
                        pushSiteNotice({
                            id: `social-lyb-${user.uid}-${msg.key}`,
                            kind: 'social',
                            title: `${msg.nickname || '访客'} 在留言板回复了你`,
                            content: String(msg.text).slice(0, 140),
                            createdAt: Number(msg.timestamp) || Date.now(),
                            action: { label: '前往留言板', href: '/blog/lyb/' },
                        });
                    });
            }
            nextState.lybTs = maxTs;
        }

        allState[user.uid] = nextState;
        writeJson(rtdbStateKey, allState);
    } catch {
        // Silent fail: RTDB may be unreachable offline
    } finally {
        rtdbSyncing = false;
    }
}

function checkDueTimers() {
    const prefs = window.QuarkUserPreferences?.get?.();
    if (prefs?.noticeTimers === false) return;
    const now = Date.now();

    // 1. Custom countdown timers
    const timers = getNoticeTimers();
    const due = timers.filter((item) => item.dueAt <= now);
    if (due.length) {
        const remaining = timers.filter((item) => item.dueAt > now);
        saveNoticeTimers(remaining);
        due.forEach((item) => {
            pushSiteNotice({
                id: `due-${item.id}`,
                kind: 'timer',
                title: `提醒：${item.title}`,
                content: item.content,
                createdAt: item.dueAt,
                action: item.href ? { label: '前往查看', href: item.href } : undefined,
            });
        });
    }

    // 2. Cross-page Pomodoro focus relay timer
    const pomo = readJson(pomodoroKey, null);
    if (pomo && typeof pomo.deadline === 'number' && pomo.deadline <= now) {
        const doneId = `pomo-done-${pomo.deadline}`;
        const label = pomo.mode === 'break' ? '休息时间结束' : '专注时间结束';
        const onPomodoroPage = location.pathname.startsWith('/tool/pomodoro');
        if (!onPomodoroPage) {
            pushSiteNotice({
                id: doneId,
                kind: 'timer',
                title: `${label}${pomo.task ? ` · ${pomo.task}` : ''}`,
                content: pomo.mode === 'break' ? '休息完毕，可以开始下一轮专注了。' : '这一轮专注已完成，点击返回番茄钟记录或休息。',
                createdAt: pomo.deadline,
                action: { label: '打开番茄钟', href: '/tool/pomodoro/' },
            });
        }
    }
}

export function mountNotices() {
    if (window.QuarkNotices?.__mounted) return;

    const dialog = document.createElement('dialog');
    dialog.className = 'quark-site-dialog quark-inbox glass-surface glass-popover';
    dialog.setAttribute('data-dialog-motion', '');
    dialog.setAttribute('aria-labelledby', 'quark-notice-title');
    dialog.innerHTML = `<header>
        <h2 id="quark-notice-title"><span><svg class="interface-icon" width="18" height="18" aria-hidden="true"><use href="/assets/img/interface-icons.svg#bell"></use></svg></span>通知中心</h2>
        <form method="dialog"><button aria-label="关闭通知"><svg class="interface-icon" width="18" height="18" aria-hidden="true"><use href="/assets/img/interface-icons.svg#close"></use></svg></button></form>
    </header>
    <div class="quark-notice-toolbar">
        <div class="quark-notice-tabs" role="tablist" aria-label="通知分类">
            <button type="button" role="tab" data-tab="all" aria-selected="true">全部 <span data-tab-count="all">0</span></button>
            <button type="button" role="tab" data-tab="social" aria-selected="false">互动 <span data-tab-count="social">0</span></button>
            <button type="button" role="tab" data-tab="reminder" aria-selected="false">提醒 <span data-tab-count="reminder">0</span></button>
            <button type="button" role="tab" data-tab="announcement" aria-selected="false">公告 <span data-tab-count="announcement">0</span></button>
        </div>
        <div class="quark-notice-toolbar-actions">
            <button type="button" class="quark-notice-action-link" data-browser-perm hidden></button>
            <button type="button" class="quark-notice-action-link" data-mark-all>全部已读</button>
        </div>
    </div>
    <div class="quark-notice-timers" data-active-timers hidden></div>
    <div class="quark-notice-body"></div>
    <footer>
        <button type="button" class="quark-notice-action-link is-subtle" data-clear-social hidden>清空已读互动</button>
        <a href="/settings/#notifications"><svg class="interface-icon" width="16" height="16" aria-hidden="true"><use href="/assets/img/interface-icons.svg#settings"></use></svg>通知设置与日程</a>
    </footer>`;
    document.body.append(dialog);
    dialog.addEventListener('click', (event) => { if (event.target === dialog) dialog.close(); });

    const body = dialog.querySelector('.quark-notice-body');
    const footer = dialog.querySelector('footer');
    const toolbar = dialog.querySelector('.quark-notice-toolbar');
    const tabsBar = dialog.querySelector('.quark-notice-tabs');
    const timerStrip = dialog.querySelector('[data-active-timers]');
    const permBtn = dialog.querySelector('[data-browser-perm]');
    const markAllBtn = dialog.querySelector('[data-mark-all]');
    const clearSocialBtn = dialog.querySelector('[data-clear-social]');

    let reads = readJson(readKey, {});
    if (!reads || typeof reads !== 'object' || Array.isArray(reads)) reads = {};
    let groups = organizeNotices([]);
    let loadFailed = false;
    let currentTab = 'all';

    const updatePermButton = () => {
        const perm = getBrowserPermission();
        if (perm === 'unsupported') {
            permBtn.hidden = true;
            return;
        }
        permBtn.hidden = false;
        permBtn.classList.toggle('is-granted', perm === 'granted');
        permBtn.classList.toggle('is-denied', perm === 'denied');
        if (perm === 'granted') {
            permBtn.textContent = '桌面通知已开';
            permBtn.title = '浏览器系统通知已授权';
        } else if (perm === 'denied') {
            permBtn.textContent = '通知已拦截';
            permBtn.title = '请在浏览器地址栏站点设置中重新允许通知权限';
        } else {
            permBtn.textContent = '开启桌面通知';
            permBtn.title = '授权浏览器通知，离开页面也能收到互动与定时提醒';
        }
    };

    const updateIndicators = () => {
        const unreadItems = groups.active.filter((item) => !reads[item.key]);
        const unread = unreadItems.length;
        document.querySelectorAll('[data-quark-notice-open]').forEach((button) => {
            const dot = button.querySelector('.quark-notice-dot');
            if (dot) {
                dot.toggleAttribute('hidden', !unread);
                dot.textContent = unread > 9 ? '9+' : unread > 0 ? String(unread) : '';
                dot.classList.toggle('is-count', unread > 0);
            }
            if (!button.hasAttribute('data-notice-icon-button')) return;
            button.setAttribute('aria-label', unread ? `通知中心，${unread} 条未读` : '通知中心');
        });
        for (const tab of ['all', 'social', 'reminder', 'announcement']) {
            const countEl = tabsBar.querySelector(`[data-tab-count="${tab}"]`);
            if (!countEl) continue;
            const n = tab === 'all'
                ? unread
                : unreadItems.filter((item) => noticeCategory(item) === tab).length;
            countEl.textContent = String(n);
            countEl.hidden = n === 0;
        }
        const hasReadLive = getLiveNotices().some((item) => reads[item.id]);
        clearSocialBtn.hidden = !hasReadLive;
    };

    const markRead = (items) => {
        if (!items.some((item) => !reads[item.key])) return;
        items.forEach((item) => { reads[item.key] = true; });
        writeJson(readKey, reads);
        updateIndicators();
    };

    const renderActiveTimers = () => {
        const now = Date.now();
        const custom = getNoticeTimers().filter((item) => item.dueAt > now);
        const pomo = readJson(pomodoroKey, null);
        const rows = [];
        if (pomo && typeof pomo.deadline === 'number' && pomo.deadline > now) {
            rows.push({
                id: '__pomodoro__',
                title: pomo.mode === 'break' ? '番茄钟 · 休息中' : `番茄钟 · 专注中${pomo.task ? ` (${pomo.task})` : ''}`,
                remaining: pomo.deadline - now,
                href: '/tool/pomodoro/',
                removable: false,
            });
        }
        custom.forEach((item) => {
            rows.push({
                id: item.id,
                title: item.title,
                remaining: item.dueAt - now,
                href: item.href,
                removable: true,
            });
        });
        timerStrip.hidden = !rows.length;
        if (!rows.length) {
            timerStrip.replaceChildren();
            return;
        }
        timerStrip.replaceChildren();
        rows.forEach((row) => {
            const el = document.createElement('div');
            el.className = 'quark-timer-row';
            const dot = document.createElement('span');
            dot.className = 'quark-timer-pulse';
            dot.setAttribute('aria-hidden', 'true');
            const label = document.createElement(row.href ? 'a' : 'span');
            label.className = 'quark-timer-label';
            label.textContent = row.title;
            if (row.href) label.href = row.href;
            const time = document.createElement('time');
            time.textContent = formatRemaining(row.remaining);
            el.append(dot, label, time);
            if (row.removable) {
                const cancel = document.createElement('button');
                cancel.type = 'button';
                cancel.textContent = '取消';
                cancel.onclick = () => { cancelTimer(row.id); renderActiveTimers(); };
                el.append(cancel);
            }
            timerStrip.append(el);
        });
    };

    function card(item, popup = false, expanded) {
        const entry = document.createElement(popup ? 'article' : 'details');
        entry.className = 'quark-notice-entry';
        const unread = !reads[item.key];
        entry.classList.toggle('is-unread', unread && !popup);
        entry.dataset.kind = item.kind || 'system';
        if (!popup) {
            entry.setAttribute('data-disclosure-motion', '');
            entry.dataset.noticeKey = item.key;
            entry.open = expanded ?? (unread || item.kind === 'social' || item.kind === 'timer');
            entry.classList.toggle('is-current', item.state === 'active');
        }
        const title = document.createElement(popup ? 'h3' : 'summary');
        const titleText = document.createElement('span');
        titleText.className = 'quark-notice-entry-title';
        titleText.textContent = item.title;
        if (!popup && unread) {
            const badge = document.createElement('i');
            badge.className = 'quark-notice-new-dot';
            badge.setAttribute('aria-label', '未读');
            title.append(badge);
        }
        title.append(titleText);

        const meta = document.createElement('small');
        const when = item.createdAt ? formatTimeAgo(item.createdAt) : `${item.date}${item.annual ? ' · 每年' : ''}`;
        meta.textContent = `${labels[item.kind] || '通知'} · ${when}`;

        const content = document.createElement('p');
        content.textContent = item.content;
        entry.append(title, meta, content);
        if (item.action && safeHref(item.action.href)) {
            const link = document.createElement('a');
            link.href = item.action.href;
            link.textContent = item.action.label || '查看详情';
            entry.append(link);
        }
        return entry;
    }

    function filterItems(list) {
        if (currentTab === 'all') return list;
        return list.filter((item) => noticeCategory(item) === currentTab);
    }

    function render(preserveExpanded = false) {
        const expanded = preserveExpanded
            ? new Map([...body.querySelectorAll('details')].map((entry) => [entry.dataset.noticeKey, entry.open]))
            : new Map();
        renderActiveTimers();
        body.replaceChildren();
        if (loadFailed) {
            const hint = document.createElement('p');
            hint.className = 'quark-notice-empty';
            hint.textContent = '站点公告暂时无法加载，互动与提醒仍可查看。';
            body.append(hint);
        }
        const activeList = filterItems(groups.active);
        const archiveList = filterItems(groups.archive);

        const activeHeading = document.createElement('h3');
        activeHeading.textContent = currentTab === 'all' ? '最新动态' : '当前内容';
        body.append(activeHeading);
        if (!activeList.length) {
            const empty = document.createElement('p');
            empty.className = 'quark-notice-empty';
            empty.textContent = currentTab === 'social'
                ? '暂无新的账号互动。登录并在主页收到随心贴、点赞或留言回复时会自动出现在这里。'
                : currentTab === 'reminder'
                    ? '暂无定时提醒。你可以在设置或直接让 QuarkBot 帮你定个倒计时。'
                    : '暂无新通知';
            body.append(empty);
        } else {
            activeList.forEach((item) => body.append(card(item, false, expanded.get(item.key))));
        }

        if (archiveList.length) {
            const archiveHeading = document.createElement('h3');
            archiveHeading.textContent = '往期公告';
            body.append(archiveHeading);
            archiveList.forEach((item) => body.append(card(item, false, expanded.get(item.key))));
        }
        updateIndicators();
    }

    async function refresh(autoOpen = false) {
        let site = [];
        try { site = await loadSiteNotices(); loadFailed = false; }
        catch { loadFailed = true; }
        groups = organizeNotices([...getLiveNotices(), ...getPersonalNotices(), ...site]);
        updateIndicators();
        updatePermButton();
        const home = document.getElementById('announcement-container');
        if (home) {
            const serverLatest = groups.active.find((item) => item.fromServer || String(item.id || '').startsWith('srv-'));
            const latest = serverLatest || groups.active.find((item) => item.kind === 'announcement' || item.kind === 'celebration');
            const labelEl = home.querySelector('[data-quark-notice-label]');
            if (labelEl) labelEl.textContent = latest?.title || '暂无当前站点通知';
        }
        if (dialog.open && !footer.hidden) render(true);
        const prefs = window.QuarkUserPreferences?.get?.();
        if (!autoOpen || !document.querySelector(':is(.header, header) [data-quark-notice-open]') || dialog.open || document.querySelector('dialog[open]') || prefs?.noticePopups === false) return;
        const item = groups.active.find((notice) => notice.popup && !reads[notice.key]
            && localStorage.getItem(`popup_never_${notice.id}`) !== 'true'
            && (notice.kind !== 'celebration' || prefs?.noticeCelebrations !== false));
        if (!item) return;
        footer.hidden = true;
        toolbar.hidden = true;
        timerStrip.hidden = true;
        body.replaceChildren(card(item, true));
        dialog.classList.toggle('is-celebration', item.kind === 'celebration');
        dialog.showModal();
        markRead([item]);
    }

    tabsBar.addEventListener('click', (event) => {
        const btn = event.target.closest?.('[data-tab]');
        if (!btn) return;
        currentTab = btn.dataset.tab;
        tabsBar.querySelectorAll('[data-tab]').forEach((tab) => {
            tab.setAttribute('aria-selected', String(tab === btn));
        });
        render(false);
    });

    permBtn.addEventListener('click', async () => {
        const perm = getBrowserPermission();
        if (perm === 'default') {
            const next = await requestBrowserPermission();
            if (next === 'granted') {
                showToast({
                    title: '浏览器桌面通知已开启',
                    content: '后续收到互动或定时提醒时，即使在后台也会通知你。',
                });
            }
        } else if (perm === 'granted') {
            void sendBrowserNotification({
                title: '奇夸克通知测试',
                content: '桌面通知工作正常！',
                forceBrowser: true,
                action: { href: '/settings/#notifications' },
            });
        } else {
            showToast({
                title: '通知权限已被浏览器拦截',
                content: '请点击浏览器地址栏左侧图标，将「通知」改为允许。',
            });
        }
        updatePermButton();
    });

    markAllBtn.addEventListener('click', () => {
        markRead(groups.active);
        if (dialog.open) render(true);
    });

    clearSocialBtn.addEventListener('click', () => {
        const remaining = getLiveNotices().filter((item) => !reads[item.id]);
        saveLiveNotices(remaining);
        void refresh();
    });

    document.addEventListener('click', (event) => {
        const opener = event.target.closest?.('[data-quark-notice-open]');
        if (!opener) return;
        event.preventDefault();
        if (dialog.open) return;
        footer.hidden = false;
        toolbar.hidden = false;
        dialog.classList.remove('is-celebration');
        updatePermButton();
        render();
        dialog.showModal();
        void refresh();
        void syncServerNotices();
        void syncSocialNotices();
    });

    window.addEventListener('quark-notices-updated', () => void refresh());
    window.addEventListener('quark-user-updated', () => void syncSocialNotices());
    window.addEventListener('storage', (event) => {
        if (event.key === readKey) {
            const current = readJson(readKey, {});
            reads = current && typeof current === 'object' && !Array.isArray(current) ? current : {};
            updateIndicators();
        }
        if (event.key === scheduleKey || event.key === inboxKey || event.key === timerKey) void refresh();
    });
    document.addEventListener('visibilitychange', () => {
        if (!document.hidden) {
            checkDueTimers();
            void syncServerNotices();
            void syncSocialNotices();
        }
    });

    let day = localDate();
    setInterval(() => {
        const today = localDate();
        if (today !== day) {
            day = today;
            void refresh(true);
        }
        checkDueTimers();
        if (dialog.open && !footer.hidden) renderActiveTimers();
    }, 1000);

    // Server hot announcements sync immediately; RTDB social polling runs when tab is active
    setInterval(() => void syncServerNotices(), 120_000);
    void syncServerNotices();
    setInterval(() => void syncSocialNotices(), 90_000);
    setTimeout(() => void syncSocialNotices(), 2800);

    window.QuarkNotices = {
        __mounted: true,
        push: pushSiteNotice,
        toast: showToast,
        scheduleTimer,
        getTimers: getNoticeTimers,
        cancelTimer,
        getPermission: getBrowserPermission,
        requestPermission: requestBrowserPermission,
        notifyBrowser: sendBrowserNotification,
        refresh: () => refresh(false),
        syncServer: syncServerNotices,
        syncSocial: syncSocialNotices,
        markAllRead: () => { markRead(groups.active); return groups.active.length; },
        getSummary: () => {
            const unread = groups.active.filter((item) => !reads[item.key]);
            return {
                totalActive: groups.active.length,
                unreadCount: unread.length,
                unreadByCategory: {
                    social: unread.filter((i) => noticeCategory(i) === 'social').length,
                    reminder: unread.filter((i) => noticeCategory(i) === 'reminder').length,
                    announcement: unread.filter((i) => noticeCategory(i) === 'announcement').length,
                },
                activeTimers: getNoticeTimers().filter((t) => t.dueAt > Date.now()).length,
                browserPermission: getBrowserPermission(),
                items: groups.active.slice(0, 8).map((i) => ({
                    title: i.title,
                    kind: i.kind,
                    unread: !reads[i.key],
                    date: i.date,
                    content: i.content?.slice(0, 120),
                    href: i.action?.href,
                })),
            };
        },
        open: () => {
            if (dialog.open) return;
            footer.hidden = false;
            toolbar.hidden = false;
            dialog.classList.remove('is-celebration');
            updatePermButton();
            render();
            dialog.showModal();
            void refresh();
        },
    };

    document.dispatchEvent(new Event('quark-notices-mounted'));
    checkDueTimers();
    void refresh(true);
}
