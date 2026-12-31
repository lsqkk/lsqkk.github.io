import { createCipheriv, createDecipheriv, createHmac, randomBytes, randomUUID } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { allowOrigin, SITE_ORIGINS } from './_cors.js';
import { getDatabase } from './_firebase-admin.js';
import { quotaAccount } from './_quota-session.js';
import { canRunLocally, runLocalBatch } from './_quark-oj-local-runner.js';
import {
    canPublishSubmission, mergeWorkspaces, normalizeSubmission, normalizeWorkspace, submissionKey,
    validProblemId, validSubmissionKey,
    OJ_BATCH_SIZE, OJ_CODE_LIMIT, OJ_HISTORY_PAGE_SIZE, OJ_SOLUTION_TITLE_LIMIT, OJ_SOLUTION_BODY_LIMIT,
} from './_quark-oj-schema.js';

const root = 'quark_oj_v1';
const JUDGE0_ENDPOINT = process.env.OJ_JUDGE0_URL || 'https://ce.judge0.com/submissions';
const DAY_MS = 86_400_000;
const JUDGE_CONCURRENCY = 4;

class OjError extends Error {
    constructor(status, message) {
        super(message);
        this.status = status;
    }
}

function secretKey(label, subject) {
    const secret = process.env.FIREBASE_SERVICE_ACCOUNT || process.env.FIREBASE_SERVICE_ACCOUNT_JSON;
    if (!secret) throw new Error('Missing QuarkOJ storage key');
    return createHmac('sha256', secret).update(`quark-oj:${label}:${subject}`).digest();
}

function seal(secret, key, entry) {
    const nonce = randomBytes(12);
    const cipher = createCipheriv('aes-256-gcm', secret, nonce);
    cipher.setAAD(Buffer.from(key));
    const content = Buffer.concat([cipher.update(JSON.stringify(entry), 'utf8'), cipher.final()]);
    return Buffer.concat([nonce, cipher.getAuthTag(), content]).toString('base64');
}

function unseal(secret, key, sealed) {
    if (typeof sealed !== 'string') return null;
    try {
        const bytes = Buffer.from(sealed, 'base64');
        const cipher = createDecipheriv('aes-256-gcm', secret, bytes.subarray(0, 12));
        cipher.setAAD(Buffer.from(key));
        cipher.setAuthTag(bytes.subarray(12, 28));
        return JSON.parse(Buffer.concat([cipher.update(bytes.subarray(28)), cipher.final()]).toString('utf8'));
    } catch {
        return null;
    }
}

function accountSubject(req) {
    const account = quotaAccount(req);
    // Password login still relies on the legacy site directory. GitHub and verified
    // email are backed by independent proof of account ownership.
    return account && !account.networkLimited ? account.subject : '';
}

function solutionKey(account) {
    return secretKey('author', account).toString('hex').slice(0, 24);
}

function normalizeText(value, limit = 80) {
    if (typeof value !== 'string') return '';
    const clean = value.replace(/[\p{Cc}\p{Bidi_Control}]/gu, '').replace(/\s+/g, ' ').trim();
    return Array.from(clean).slice(0, limit).join('');
}

function normalizeUrl(value) {
    if (typeof value !== 'string') return '';
    const trimmed = value.trim();
    if (!trimmed || trimmed.length > 320) return '';
    try {
        const url = new URL(trimmed);
        return url.protocol === 'https:' || url.protocol === 'http:' ? url.href : '';
    } catch {
        return '';
    }
}

function dayStamp(timestamp = Date.now()) {
    const date = new Date(timestamp + 8 * 3600_000);
    return date.toISOString().slice(0, 10);
}

function computeStreak(daysObj, now = Date.now()) {
    const days = new Set(Object.keys(daysObj || {}).filter(k => (daysObj[k] || 0) > 0));
    if (!days.size) return { current: 0, longest: 0 };
    const today = dayStamp(now);
    const yesterday = dayStamp(now - DAY_MS);
    let current = 0;
    let cursor = days.has(today) ? now : days.has(yesterday) ? now - DAY_MS : 0;
    while (cursor && days.has(dayStamp(cursor))) {
        current++;
        cursor -= DAY_MS;
    }
    const sorted = [...days].sort();
    let longest = 0;
    let run = 0;
    let prev = null;
    for (const day of sorted) {
        const ms = Date.parse(`${day}T00:00:00Z`);
        if (prev != null && ms - prev === DAY_MS) run++;
        else run = 1;
        if (run > longest) longest = run;
        prev = ms;
    }
    return { current, longest };
}

function percentileLowerIsBetter(samples, value) {
    if (!Array.isArray(samples) || !samples.length || value == null) return null;
    const valid = samples.map(Number).filter(Number.isFinite);
    if (!valid.length) return null;
    const beaten = valid.filter(sample => sample >= value).length;
    return Math.round((beaten / valid.length) * 100);
}

function median(samples) {
    if (!Array.isArray(samples) || !samples.length) return null;
    const sorted = samples.map(Number).filter(Number.isFinite).sort((a, b) => a - b);
    if (!sorted.length) return null;
    const mid = Math.floor(sorted.length / 2);
    return sorted.length % 2 ? sorted[mid] : Number(((sorted[mid - 1] + sorted[mid]) / 2).toFixed(3));
}

function normalizeOutput(value) {
    return String(value ?? '').replace(/\r\n?/g, '\n').replace(/[ \t]+$/gm, '').replace(/\n+$/, '');
}

function b64Encode(value) {
    return Buffer.from(String(value ?? ''), 'utf8').toString('base64');
}

function b64Decode(value) {
    if (!value) return '';
    try { return Buffer.from(String(value), 'base64').toString('utf8'); }
    catch { return ''; }
}

function resolveProblemsDir(customDir) {
    const candidates = [
        customDir,
        process.env.OJ_PROBLEMS_DIR,
        resolve(process.cwd(), 'data/oj-problems'),
        resolve(process.cwd(), 'assets/pages/a/oj/problems'),
    ].filter(Boolean);
    return candidates.find(dir => existsSync(dir)) || '';
}

function createProblemLoader(customDir) {
    const cache = new Map();
    return function loadProblemSpec(problemId) {
        if (cache.has(problemId)) {
            const val = cache.get(problemId);
            cache.delete(problemId);
            cache.set(problemId, val);
            return val;
        }
        const dir = resolveProblemsDir(customDir);
        if (!dir) return null;
        const file = join(dir, `${problemId}.json`);
        if (!existsSync(file)) return null;
        try {
            const parsed = JSON.parse(readFileSync(file, 'utf8'));
            if (cache.size >= 32) cache.delete(cache.keys().next().value);
            cache.set(problemId, parsed);
            return parsed;
        } catch {
            return null;
        }
    };
}

async function runSingleJudge0(fetchImpl, { code, languageId, input, expected, cpu, memory }) {
    const language = Number(languageId);
    const cpuLimit = [71, 109, 102].includes(language) ? cpu + 2 : cpu;
    const memLimit = [91, 62, 102].includes(language) ? Math.max(memory, 1048576) : memory;
    const createRes = await fetchImpl(`${JUDGE0_ENDPOINT}?base64_encoded=true`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
            source_code: b64Encode(code),
            language_id: language,
            stdin: b64Encode(input),
            cpu_time_limit: cpuLimit,
            memory_limit: memLimit,
            enable_network: false,
        }),
        signal: AbortSignal.timeout(15_000),
    });
    if (createRes.status === 429) throw new OjError(429, '评测队列繁忙，请稍后重试。');
    if (!createRes.ok) throw new OjError(502, `评测节点返回 HTTP ${createRes.status}。`);
    const { token } = await createRes.json();
    if (!token) throw new OjError(502, '评测节点未返回任务编号。');

    const fields = 'status_id,stdout,stderr,compile_output,time,memory,message';
    for (let attempt = 0; attempt < 36; attempt++) {
        await new Promise(r => setTimeout(r, attempt < 4 ? 500 : 900));
        const pollRes = await fetchImpl(`${JUDGE0_ENDPOINT}/${encodeURIComponent(token)}?base64_encoded=true&fields=${fields}`, {
            signal: AbortSignal.timeout(10_000),
        });
        if (pollRes.status === 429) throw new OjError(429, '评测队列繁忙，请稍后重试。');
        if (!pollRes.ok) throw new OjError(502, `评测节点返回 HTTP ${pollRes.status}。`);
        const data = await pollRes.json();
        if (data.status_id === 1 || data.status_id === 2) continue;

        const stdout = b64Decode(data.stdout);
        const diagnostic = [b64Decode(data.compile_output), b64Decode(data.stderr), b64Decode(data.message)]
            .filter(Boolean).join('\n');
        const usedMemory = data.memory == null ? null : Number(data.memory);
        const usedTime = data.time == null ? null : Number(data.time);
        let status = ({ 4: 'WA', 5: 'TLE', 6: 'CE', 7: 'RTE', 8: 'RTE', 9: 'RTE', 10: 'RTE', 11: 'RTE', 12: 'RTE' })[data.status_id] || 'SYS_ERR';
        if (data.status_id === 3) {
            status = expected === undefined ? 'OK' : normalizeOutput(stdout) === normalizeOutput(expected) ? 'AC' : 'WA';
        }
        if (usedMemory != null && usedMemory > memory && ['OK', 'AC', 'WA'].includes(status)) status = 'MLE';
        return {
            status,
            time: usedTime,
            memory: usedMemory,
            stdout: stdout.slice(0, 4000),
            diagnostic: diagnostic.slice(0, 4000),
        };
    }
    throw new OjError(504, '评测等待超时，请稍后重试。');
}

async function runBatchJudge(fetchImpl, tests, baseOptions) {
    const results = new Array(tests.length);
    let stopAll = false;
    let nextIndex = 0;

    async function worker() {
        while (!stopAll) {
            const idx = nextIndex++;
            if (idx >= tests.length) break;
            const test = tests[idx];
            const res = await runSingleJudge0(fetchImpl, {
                ...baseOptions,
                input: test.input,
                expected: test.expected,
            });
            results[idx] = res;
            if (res.status === 'CE' || res.status === 'SYS_ERR') {
                stopAll = true;
            }
        }
    }

    const workers = Array.from({ length: Math.min(JUDGE_CONCURRENCY, tests.length) }, () => worker());
    await Promise.all(workers);
    return results.filter(Boolean);
}

async function recordProblemTelemetry(db, problemId, { status, time, memory }) {
    const ref = db.ref(`${root}/problem_stats/${problemId}`);
    const current = (await ref.once('value')).val() || { total: 0, ac: 0, timeSamples: [], memorySamples: [] };
    const total = (Number(current.total) || 0) + 1;
    const ac = (Number(current.ac) || 0) + (status === 'AC' ? 1 : 0);
    const timeSamples = Array.isArray(current.timeSamples) ? current.timeSamples.slice(-99) : [];
    const memorySamples = Array.isArray(current.memorySamples) ? current.memorySamples.slice(-99) : [];
    let timeBeat = null;
    let memoryBeat = null;
    if (status === 'AC') {
        if (time != null) {
            timeBeat = percentileLowerIsBetter(timeSamples, time);
            timeSamples.push(Number(time));
        }
        if (memory != null) {
            memoryBeat = percentileLowerIsBetter(memorySamples, memory);
            memorySamples.push(Number(memory));
        }
    }
    await ref.set({ total, ac, timeSamples, memorySamples, updatedAt: Date.now() });
    return {
        total,
        ac,
        acRate: total ? Math.round((ac / total) * 100) : 0,
        timeBeat,
        memoryBeat,
        medianTime: median(timeSamples),
        medianMemory: median(memorySamples),
    };
}

async function updateProfileActivity(db, account, { problemId, status, verified = false, identity = null, reviewCount = null }) {
    if (!account) return null;
    const author = solutionKey(account);
    const ref = db.ref(`${root}/profiles/${author}`);
    const existing = (await ref.once('value')).val() || {};
    const now = Date.now();
    const solvedMap = { ...(existing.solvedIds || {}) };
    const verifiedMap = { ...(existing.verifiedIds || {}) };
    if (problemId && status === 'AC') {
        solvedMap[String(problemId)] = true;
        if (verified) verifiedMap[String(problemId)] = true;
    }
    const days = { ...(existing.days || {}) };
    if (problemId) {
        const key = dayStamp(now);
        days[key] = (Number(days[key]) || 0) + 1;
        // Keep last 120 days
        const cutoff = dayStamp(now - 120 * DAY_MS);
        for (const d of Object.keys(days)) {
            if (d < cutoff) delete days[d];
        }
    }
    const streak = computeStreak(days, now);
    const solved = Object.keys(solvedMap).length;
    const verifiedSolved = Object.keys(verifiedMap).length;
    const totalSubmissions = (Number(existing.totalSubmissions) || 0) + (problemId ? 1 : 0);
    const nextReviewCount = reviewCount != null ? Number(reviewCount) || 0 : (Number(existing.reviewCount) || 0);
    const nickname = normalizeText(identity?.nickname, 60) || existing.nickname || '';
    const login = normalizeText(identity?.login, 60) || existing.login || '';
    const avatarUrl = normalizeUrl(identity?.avatarUrl) || existing.avatarUrl || '';
    const profileUrl = normalizeUrl(identity?.profileUrl) || existing.profileUrl || '';
    const score = verifiedSolved * 15 + solved * 5 + streak.current * 3 + nextReviewCount * 2;
    const next = {
        author,
        nickname,
        login,
        avatarUrl,
        profileUrl,
        solved,
        verifiedSolved,
        totalSubmissions,
        reviewCount: nextReviewCount,
        streak: streak.current,
        longestStreak: Math.max(Number(existing.longestStreak) || 0, streak.longest),
        score,
        days,
        solvedIds: solvedMap,
        verifiedIds: verifiedMap,
        backfilled: Boolean(existing.backfilled),
        lastActiveAt: now,
    };
    await ref.set(next);
    return publicProfile(next);
}

function publicProfile(profile) {
    if (!profile) return null;
    return {
        author: profile.author,
        nickname: profile.nickname || profile.login || `练习者 ${String(profile.author || '').slice(0, 6)}`,
        login: profile.login || '',
        avatarUrl: profile.avatarUrl || '',
        profileUrl: profile.profileUrl || '',
        solved: Number(profile.solved) || 0,
        verifiedSolved: Number(profile.verifiedSolved) || 0,
        totalSubmissions: Number(profile.totalSubmissions) || 0,
        reviewCount: Number(profile.reviewCount) || 0,
        streak: Number(profile.streak) || 0,
        longestStreak: Number(profile.longestStreak) || 0,
        score: Number(profile.score) || 0,
        days: profile.days || {},
        lastActiveAt: profile.lastActiveAt || 0,
    };
}

async function history(db, account, cursor) {
    if (cursor != null && !validSubmissionKey(cursor)) throw new OjError(400, '提交记录页码无效。');
    const secret = secretKey('history', account);
    let query = db.ref(`${root}/history/${account}`).orderByKey();
    if (cursor) query = query.endBefore(cursor);
    const snap = await query.limitToLast(OJ_HISTORY_PAGE_SIZE + 1).once('value');
    const rows = [];
    snap.forEach(child => { rows.unshift([child.key, child.val()]); });
    const page = rows.slice(0, OJ_HISTORY_PAGE_SIZE);
    return {
        entries: page.map(([key, value]) => unseal(secret, key, value)).filter(Boolean),
        nextCursor: rows.length > page.length ? page.at(-1)[0] : null,
    };
}

async function saveHistory(db, account, body) {
    if (!Array.isArray(body?.entries) || body.entries.length < 1 || body.entries.length > OJ_BATCH_SIZE) {
        throw new OjError(400, '提交记录批次无效。');
    }
    const entries = body.entries.map(entry => normalizeSubmission(entry, Date.now(), { allowVerified: false }));
    if (entries.some(entry => !entry)) throw new OjError(400, '提交记录格式无效或超过容量限制。');
    const secret = secretKey('history', account);
    await db.ref(`${root}/history/${account}`).update(Object.fromEntries(entries.map(entry => {
        const key = submissionKey(entry);
        return [key, seal(secret, key, entry)];
    })));
    return {};
}

async function getWorkspace(db, account) {
    const secret = secretKey('workspace', account);
    const sealed = (await db.ref(`${root}/workspace/${account}`).once('value')).val();
    const unsealed = sealed ? unseal(secret, 'workspace', sealed) : null;
    return { workspace: normalizeWorkspace(unsealed || {}), syncedAt: Date.now() };
}

async function saveWorkspace(db, account, body) {
    const secret = secretKey('workspace', account);
    const ref = db.ref(`${root}/workspace/${account}`);
    const existingSealed = (await ref.once('value')).val();
    const existing = existingSealed ? unseal(secret, 'workspace', existingSealed) : null;
    const merged = mergeWorkspaces(existing || {}, body?.workspace || body || {});
    await ref.set(seal(secret, 'workspace', merged));
    const reviewCount = Object.values(merged.notes || {}).reduce((sum, n) => sum + (Number(n.reviewCount) || 0), 0);
    await updateProfileActivity(db, account, { reviewCount }).catch(() => {});
    return { workspace: merged, syncedAt: Date.now() };
}

async function syncProfile(db, account, body) {
    const author = solutionKey(account);
    const ref = db.ref(`${root}/profiles/${author}`);
    const existing = (await ref.once('value')).val() || {};
    if (!existing.backfilled) {
        const secret = secretKey('history', account);
        const snap = await db.ref(`${root}/history/${account}`).orderByKey().limitToLast(200).once('value');
        const solvedIds = { ...(existing.solvedIds || {}) };
        const verifiedIds = { ...(existing.verifiedIds || {}) };
        const days = { ...(existing.days || {}) };
        let count = 0;
        snap.forEach(child => {
            const entry = unseal(secret, child.key, child.val());
            if (!entry) return;
            count++;
            if (entry.status === 'AC') {
                solvedIds[String(entry.problemId)] = true;
                if (entry.verified) verifiedIds[String(entry.problemId)] = true;
            }
            const day = dayStamp(entry.timestamp);
            days[day] = (Number(days[day]) || 0) + 1;
        });
        await ref.set({
            ...existing,
            solvedIds,
            verifiedIds,
            days,
            totalSubmissions: Math.max(Number(existing.totalSubmissions) || 0, count),
            backfilled: true,
        });
    }
    const profile = await updateProfileActivity(db, account, {
        identity: {
            nickname: body?.nickname,
            login: body?.login,
            avatarUrl: body?.avatarUrl,
            profileUrl: body?.profileUrl,
        },
        reviewCount: body?.reviewCount,
    });
    return { profile };
}

function publicSolution(solution, ownKey = '') {
    const { author, authorName, authorAvatar, title, explanation, code, languageId, updatedAt, verified, likedBy } = solution;
    const voters = likedBy && typeof likedBy === 'object' ? Object.keys(likedBy) : [];
    return {
        author,
        authorName,
        authorAvatar: authorAvatar || '',
        title,
        explanation,
        code,
        languageId,
        updatedAt,
        verified: Boolean(verified),
        likes: voters.length,
        liked: Boolean(ownKey && likedBy?.[ownKey]),
    };
}

async function listSolutions(db, account, problemId) {
    const ref = db.ref(`${root}/solutions/${problemId}`);
    const ownKey = account ? solutionKey(account) : '';
    const [snapshot, mine] = await Promise.all([
        ref.orderByChild('updatedAt').limitToLast(20).once('value'),
        ownKey ? ref.child(ownKey).once('value') : null,
    ]);
    const solutions = [];
    snapshot.forEach(child => { solutions.unshift(publicSolution(child.val(), ownKey)); });
    return { solutions, own: mine?.val() ?? null };
}

async function saveSolution(db, account, problemId, body) {
    const title = typeof body?.title === 'string' ? body.title.trim() : '';
    const explanation = typeof body?.explanation === 'string' ? body.explanation.trim() : '';
    if (!title || title.length > OJ_SOLUTION_TITLE_LIMIT
        || !explanation || explanation.length > OJ_SOLUTION_BODY_LIMIT || !validSubmissionKey(body?.submission)) {
        throw new OjError(400, '请检查题解标题、正文和通过的提交。');
    }
    const snapshot = await db.ref(`${root}/history/${account}/${body.submission}`).once('value');
    const entry = unseal(secretKey('history', account), body.submission, snapshot.val());
    if (entry?.problemId !== problemId || !canPublishSubmission(entry)) {
        throw new OjError(409, '请先同步这道题已通过的提交，再发布题解。');
    }

    const author = solutionKey(account);
    const ref = db.ref(`${root}/solutions/${problemId}/${author}`);
    const previous = (await ref.once('value')).val();
    const solution = {
        author,
        title,
        explanation,
        code: entry.code,
        languageId: entry.languageId,
        submission: body.submission,
        verified: Boolean(entry.verified),
        updatedAt: Date.now(),
    };
    const authorName = normalizeText(body.authorName, 80);
    if (authorName) solution.authorName = authorName;
    else if (previous?.authorName) solution.authorName = previous.authorName;

    const authorAvatar = normalizeUrl(body.authorAvatar);
    if (authorAvatar) solution.authorAvatar = authorAvatar;
    else if (previous?.authorAvatar) solution.authorAvatar = previous.authorAvatar;

    if (previous?.likedBy) solution.likedBy = previous.likedBy;

    await ref.set(solution);
    return { own: solution };
}

async function deleteSolution(db, account, problemId) {
    await db.ref(`${root}/solutions/${problemId}/${solutionKey(account)}`).remove();
    return {};
}

async function toggleSolutionLike(db, account, problemId, body) {
    const targetAuthor = typeof body?.author === 'string' && /^[a-f0-9]{24}$/.test(body.author) ? body.author : '';
    if (!targetAuthor) throw new OjError(400, '题解作者标识无效。');
    const voter = solutionKey(account);
    const ref = db.ref(`${root}/solutions/${problemId}/${targetAuthor}`);
    const existing = (await ref.once('value')).val();
    if (!existing) throw new OjError(404, '题解不存在。');
    const likedBy = { ...(existing.likedBy || {}) };
    const liked = !likedBy[voter];
    if (liked) likedBy[voter] = true;
    else delete likedBy[voter];
    await ref.update({ likedBy: Object.keys(likedBy).length ? likedBy : null });
    return { likes: Object.keys(likedBy).length, liked };
}

async function getProblemMeta(db, _account, problemId) {
    const [statsSnap, solutionsSnap] = await Promise.all([
        db.ref(`${root}/problem_stats/${problemId}`).once('value'),
        db.ref(`${root}/solutions/${problemId}`).once('value'),
    ]);
    const stats = statsSnap.val() || {};
    const total = Number(stats.total) || 0;
    const ac = Number(stats.ac) || 0;
    let solutionCount = 0;
    solutionsSnap.forEach(() => { solutionCount++; });
    return {
        problemId,
        total,
        ac,
        acRate: total ? Math.round((ac / total) * 100) : null,
        medianTime: median(stats.timeSamples),
        medianMemory: median(stats.memorySamples),
        solutionCount,
    };
}

let catalogStatsCache = { data: null, expiresAt: 0 };

async function getCatalogStats(db) {
    if (catalogStatsCache.data && catalogStatsCache.expiresAt > Date.now()) {
        return { stats: catalogStatsCache.data };
    }
    const snap = await db.ref(`${root}/problem_stats`).once('value');
    const stats = {};
    snap.forEach(child => {
        const val = child.val();
        if (val && (val.total || val.ac)) {
            stats[child.key] = { ac: Number(val.ac) || 0, total: Number(val.total) || 0 };
        }
    });
    catalogStatsCache = { data: stats, expiresAt: Date.now() + 15_000 };
    return { stats };
}

async function getLeaderboard(db, account) {
    const snap = await db.ref(`${root}/profiles`).once('value');
    const list = [];
    snap.forEach(child => {
        const val = child.val();
        if (val && (val.solved > 0 || val.totalSubmissions > 0)) {
            list.push(publicProfile(val));
        }
    });
    list.sort((a, b) => b.score - a.score || b.verifiedSolved - a.verifiedSolved || b.solved - a.solved || b.lastActiveAt - a.lastActiveAt);
    const ownKey = account ? solutionKey(account) : '';
    const ownIndex = ownKey ? list.findIndex(item => item.author === ownKey) : -1;
    const own = ownIndex >= 0 ? { ...list[ownIndex], rank: ownIndex + 1 } : null;
    return {
        entries: list.slice(0, 30).map((item, idx) => ({ ...item, rank: idx + 1 })),
        totalUsers: list.length,
        own,
    };
}

const judgeRateWindow = new Map();
function checkJudgeRateLimit(key) {
    const now = Date.now();
    const bucket = (judgeRateWindow.get(key) || []).filter(ts => now - ts < 60_000);
    if (bucket.length >= 15) throw new OjError(429, '提交过于频繁，请稍候 1 分钟再试。');
    bucket.push(now);
    judgeRateWindow.set(key, bucket);
    if (judgeRateWindow.size > 500) {
        for (const [k, v] of judgeRateWindow) {
            if (!v.some(ts => now - ts < 60_000)) judgeRateWindow.delete(k);
        }
    }
}

export function createOjHandler(openDatabase = getDatabase, options = {}) {
    const fetchImpl = options.fetch || globalThis.fetch;
    const loadProblemSpec = createProblemLoader(options.problemsDir);

    async function judge(db, account, req) {
        const body = req.body || {};
        const problemId = Number(body.problemId);
        const languageId = String(body.languageId ?? '');
        const code = typeof body.code === 'string' ? body.code : '';
        const mode = body.mode === 'custom' ? 'custom' : 'submit';
        if (!validProblemId(problemId)) throw new OjError(400, '题号无效。');
        if (!/^\d{1,4}$/.test(languageId)) throw new OjError(400, '语言不受支持。');
        if (!code.trim() || code.length > OJ_CODE_LIMIT) throw new OjError(400, '源码为空或超出长度限制。');

        const ip = String(req.headers?.['x-forwarded-for'] || req.socket?.remoteAddress || 'anon').split(',')[0].trim();
        checkJudgeRateLimit(account || `ip:${ip}`);

        const spec = loadProblemSpec(problemId);
        if (!spec) throw new OjError(404, '服务端暂未配置该题的评测数据。');

        const cpu = Math.max(0.5, Math.min(10, (parseFloat(spec.time_limit) || 1000) / 1000));
        const memory = Math.max(16384, Math.min(1048576, (parseFloat(spec.memory_limit) || 64) * 1024));

        let tests;
        if (mode === 'custom') {
            const stdin = typeof body.stdin === 'string' ? body.stdin.slice(0, 65_536) : '';
            const expected = typeof body.expected === 'string' ? body.expected.slice(0, 65_536) : undefined;
            tests = [{ input: stdin, expected }];
        } else {
            const hidden = Array.isArray(spec.hidden_tests) ? spec.hidden_tests : [];
            if (!hidden.length) throw new OjError(404, '这道题暂缺服务端评测用例。');
            tests = hidden.map(t => ({ input: t.input ?? '', expected: t.expected_output ?? '' }));
        }

        const useLocal = !options.fetch && canRunLocally(languageId);
        const results = useLocal
            ? await runLocalBatch(tests, { code, languageId, cpu })
            : await runBatchJudge(fetchImpl, tests, { code, languageId, cpu, memory });
        const passed = results.filter(r => r.status === 'AC').length;
        const outcome = results.find(r => r.status === 'SYS_ERR')?.status
            ?? results.find(r => !['AC', 'OK'].includes(r.status))?.status
            ?? results[0]?.status
            ?? 'SYS_ERR';

        const peak = key => {
            const values = results.map(r => r[key]).filter(v => v != null).map(Number);
            return values.length ? Math.max(...values) : null;
        };
        const peakTime = peak('time');
        const peakMemory = peak('memory');

        let firstFailureShown = false;
        const cases = results.map((r, idx) => {
            const item = { status: r.status, time: r.time, memory: r.memory };
            if (mode === 'custom') {
                item.stdout = r.stdout;
                item.diagnostic = r.diagnostic;
                if (tests[idx].expected !== undefined) item.expected = tests[idx].expected;
            } else if (r.status !== 'AC' && !firstFailureShown) {
                firstFailureShown = true;
                item.stdout = r.stdout;
                item.diagnostic = r.diagnostic;
                if (r.status === 'WA') item.expected = String(tests[idx].expected ?? '').slice(0, 4000);
            }
            return item;
        });

        let percentiles = null;
        let submission = null;
        let profile = null;

        if (mode === 'submit' && outcome !== 'SYS_ERR') {
            percentiles = await recordProblemTelemetry(db, problemId, { status: outcome, time: peakTime, memory: peakMemory });
            catalogStatsCache.expiresAt = 0;

            submission = {
                id: randomUUID(),
                problemId,
                languageId,
                code,
                status: outcome,
                timestamp: Date.now(),
                time: peakTime,
                memory: peakMemory,
                cases: results.map(r => ({ status: r.status, time: r.time, memory: r.memory })),
                totalCases: tests.length,
                verified: true,
            };

            if (account) {
                const secret = secretKey('history', account);
                const key = submissionKey(submission);
                await db.ref(`${root}/history/${account}/${key}`).set(seal(secret, key, submission));
                profile = await updateProfileActivity(db, account, {
                    problemId,
                    status: outcome,
                    verified: true,
                    identity: body.identity || null,
                });
            }
        }

        return {
            status: outcome,
            passed,
            totalCases: tests.length,
            time: peakTime,
            memory: peakMemory,
            cases,
            verified: mode === 'submit' && outcome !== 'SYS_ERR',
            submission,
            percentiles,
            profile,
        };
    }

    const routes = {
        history: { method: 'GET', run: (db, account, req) => history(db, account, req.query?.before) },
        sync: { method: 'POST', run: (db, account, req) => saveHistory(db, account, req.body) },
        workspace: {
            method: 'ANY',
            run: (db, account, req) => req.method === 'POST' ? saveWorkspace(db, account, req.body) : getWorkspace(db, account),
        },
        profile: { method: 'POST', run: (db, account, req) => syncProfile(db, account, req.body) },
        judge: { method: 'POST', public: true, run: judge },
        problem_meta: { method: 'GET', public: true, problem: true, run: getProblemMeta },
        catalog_stats: { method: 'GET', public: true, run: db => getCatalogStats(db) },
        leaderboard: { method: 'GET', public: true, run: (db, account) => getLeaderboard(db, account) },
        solutions: { method: 'GET', public: true, problem: true, run: listSolutions },
        publish: { method: 'POST', problem: true, run: saveSolution },
        withdraw: { method: 'POST', problem: true, run: deleteSolution },
        like_solution: { method: 'POST', problem: true, run: toggleSolutionLike },
    };

    return async function quarkOj(req, res) {
        const allowed = allowOrigin(req, res, SITE_ORIGINS);
        res.setHeader('Vary', 'Origin');
        res.setHeader('Cache-Control', 'no-store');
        res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
        res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization');
        if (!allowed) return res.status(403).json({ error: '来源不受支持。' });
        if (req.method === 'OPTIONS') return res.status(204).end();

        const op = req.query?.op;
        const route = typeof op === 'string' && Object.hasOwn(routes, op) ? routes[op] : null;
        if (!route) return res.status(404).json({ error: '未知的 QuarkOJ 操作。' });
        if (route.method !== 'ANY' && route.method !== req.method) return res.status(405).json({ error: '请求方式不受支持。' });
        const account = accountSubject(req);
        if (!route.public && !account) return res.status(401).json({ error: '请使用 GitHub 或邮箱验证码登录。' });
        const problemId = Number(req.query?.p);
        if (route.problem && !validProblemId(problemId)) return res.status(400).json({ error: '题号无效。' });

        try {
            const db = openDatabase();
            const result = route.problem
                ? await route.run(db, account, problemId, req.body)
                : await route.run(db, account, req);
            return res.status(200).json(result);
        } catch (error) {
            if (error instanceof OjError) return res.status(error.status).json({ error: error.message });
            console.error('QuarkOJ storage unavailable:', error.code || error.name, error.message);
            return res.status(503).json({ error: 'QuarkOJ 账号服务暂不可用，请稍后重试。' });
        }
    };
}
