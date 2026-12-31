export const OJ_BATCH_SIZE = 8;
export const OJ_CODE_LIMIT = 24_000;
export const OJ_SOLUTION_TITLE_LIMIT = 80;
export const OJ_SOLUTION_BODY_LIMIT = 5_000;
export const OJ_HISTORY_PAGE_SIZE = 20;
export const OJ_MAX_FAVORITES = 400;
export const OJ_MAX_DRAFTS = 40;
export const OJ_MAX_NOTES = 300;
export const OJ_NOTE_BODY_LIMIT = 2_500;

export const OJ_MISTAKE_TAGS = [
    'boundary',
    'complexity',
    'overflow',
    'state',
    'ds',
    'parsing',
    'logic',
];

const mistakeTagSet = new Set(OJ_MISTAKE_TAGS);
const submissionIdPattern = /^[A-Za-z0-9_-]{1,95}$/;
const statuses = new Set(['AC', 'WA', 'TLE', 'CE', 'RTE', 'MLE', 'SYS_ERR', 'OK']);
const draftKeyPattern = /^(\d{1,9}):(\d{1,4})$/;

export const validProblemId = id => Number.isSafeInteger(id) && id > 0 && id <= 999_999_999;
export const validSubmissionKey = key => typeof key === 'string' && /^\d{13}_[A-Za-z0-9_-]{1,95}$/.test(key);

export function submissionKey(entry) {
    return `${String(entry.timestamp).padStart(13, '0')}_${entry.id}`;
}

function metric(value) {
    if (!['string', 'number'].includes(typeof value) || value === '') return null;
    const number = Number(value);
    return Number.isFinite(number) && number >= 0 && number <= 1e9 ? number : null;
}

export function normalizeSubmission(entry, now = Date.now(), { allowVerified = false } = {}) {
    if (!entry || typeof entry.id !== 'string' || !submissionIdPattern.test(entry.id)
        || !validProblemId(entry.problemId) || !statuses.has(entry.status) || !Number.isSafeInteger(entry.timestamp)
        || entry.timestamp < 1 || entry.timestamp > now + 300_000 || entry.timestamp >= 1e13) return null;
    if (!['string', 'number', 'undefined'].includes(typeof entry.languageId)
        || (entry.languageId != null && !/^\d{1,4}$/.test(String(entry.languageId)))) return null;
    if (entry.code != null && (typeof entry.code !== 'string' || entry.code.length > OJ_CODE_LIMIT)) return null;
    if (entry.cases != null && (!Array.isArray(entry.cases) || entry.cases.length > 200
        || entry.cases.some(test => !test || !statuses.has(test.status)))) return null;
    if (entry.totalCases != null && (!Number.isInteger(entry.totalCases)
        || entry.totalCases < (entry.cases?.length ?? 0) || entry.totalCases > 200)) return null;
    const submission = {
        id: entry.id,
        problemId: entry.problemId,
        status: entry.status,
        timestamp: entry.timestamp,
        time: metric(entry.time),
        memory: metric(entry.memory),
    };
    if (entry.languageId != null) submission.languageId = String(entry.languageId);
    if (typeof entry.code === 'string') submission.code = entry.code;
    if (entry.cases?.length) {
        submission.cases = entry.cases.map(test => ({
            status: test.status,
            time: metric(test.time),
            memory: metric(test.memory),
        }));
    }
    if (entry.totalCases != null) submission.totalCases = entry.totalCases;
    if (allowVerified && entry.verified === true) submission.verified = true;
    return submission;
}

export function canPublishSubmission(entry) {
    if (entry?.status !== 'AC' || !entry.code?.trim() || !entry.languageId) return false;
    if (entry.totalCases == null && !entry.cases) return true;
    return entry.totalCases > 0 && entry.cases?.length === entry.totalCases
        && entry.cases.every(test => test.status === 'AC');
}

export function normalizeNote(raw, now = Date.now()) {
    if (!raw || typeof raw !== 'object') return null;
    const problemId = Number(raw.problemId);
    if (!validProblemId(problemId)) return null;
    const mastery = Number.isInteger(raw.mastery) ? Math.min(5, Math.max(0, raw.mastery)) : 0;
    const intervalDays = Number.isFinite(Number(raw.intervalDays))
        ? Math.min(180, Math.max(0, Math.round(Number(raw.intervalDays))))
        : 0;
    const nextReviewAt = Number.isSafeInteger(raw.nextReviewAt) && raw.nextReviewAt >= 0 && raw.nextReviewAt < 1e14
        ? raw.nextReviewAt : 0;
    const reviewCount = Number.isInteger(raw.reviewCount) ? Math.min(999, Math.max(0, raw.reviewCount)) : 0;
    const updatedAt = Number.isSafeInteger(raw.updatedAt) && raw.updatedAt > 0 && raw.updatedAt <= now + 300_000
        ? raw.updatedAt : now;
    const note = typeof raw.note === 'string' ? raw.note.slice(0, OJ_NOTE_BODY_LIMIT) : '';
    const mistakeTags = Array.isArray(raw.mistakeTags)
        ? [...new Set(raw.mistakeTags.filter(tag => typeof tag === 'string' && mistakeTagSet.has(tag)))].slice(0, 7)
        : [];
    return { problemId, mastery, intervalDays, nextReviewAt, reviewCount, mistakeTags, note, updatedAt };
}

export function normalizeWorkspace(raw, now = Date.now()) {
    const favorites = Array.isArray(raw?.favorites)
        ? [...new Set(raw.favorites.map(Number).filter(validProblemId))].slice(0, OJ_MAX_FAVORITES)
        : [];
    const favoritesUpdatedAt = Number.isSafeInteger(raw?.favoritesUpdatedAt) && raw.favoritesUpdatedAt > 0
        ? Math.min(raw.favoritesUpdatedAt, now + 300_000) : 0;

    const drafts = {};
    if (raw?.drafts && typeof raw.drafts === 'object' && !Array.isArray(raw.drafts)) {
        const items = [];
        for (const [key, value] of Object.entries(raw.drafts)) {
            if (!draftKeyPattern.test(key) || !value || typeof value !== 'object') continue;
            if (typeof value.code !== 'string' || value.code.length > OJ_CODE_LIMIT) continue;
            const updatedAt = Number.isSafeInteger(value.updatedAt) && value.updatedAt > 0
                ? Math.min(value.updatedAt, now + 300_000) : now;
            items.push([key, { code: value.code, updatedAt }]);
        }
        items.sort((a, b) => b[1].updatedAt - a[1].updatedAt);
        for (const [key, value] of items.slice(0, OJ_MAX_DRAFTS)) drafts[key] = value;
    }

    const notes = {};
    if (raw?.notes && typeof raw.notes === 'object' && !Array.isArray(raw.notes)) {
        const items = [];
        for (const [key, value] of Object.entries(raw.notes)) {
            const parsed = normalizeNote({ ...value, problemId: value?.problemId ?? Number(key) }, now);
            if (parsed) items.push([String(parsed.problemId), parsed]);
        }
        items.sort((a, b) => b[1].updatedAt - a[1].updatedAt);
        for (const [key, value] of items.slice(0, OJ_MAX_NOTES)) notes[key] = value;
    }

    const prefs = {
        language: raw?.prefs?.language && /^\d{1,4}$/.test(String(raw.prefs.language)) ? String(raw.prefs.language) : '105',
        dailyGoal: Number.isInteger(raw?.prefs?.dailyGoal) ? Math.min(20, Math.max(1, raw.prefs.dailyGoal)) : 2,
        updatedAt: Number.isSafeInteger(raw?.prefs?.updatedAt) && raw.prefs.updatedAt > 0
            ? Math.min(raw.prefs.updatedAt, now + 300_000) : 0,
    };

    return { favorites, favoritesUpdatedAt, drafts, notes, prefs };
}

export function mergeWorkspaces(base, incoming, now = Date.now()) {
    const a = normalizeWorkspace(base, now);
    const b = normalizeWorkspace(incoming, now);

    const favorites = b.favoritesUpdatedAt >= a.favoritesUpdatedAt ? b.favorites : a.favorites;
    const favoritesUpdatedAt = Math.max(a.favoritesUpdatedAt, b.favoritesUpdatedAt);

    const draftEntries = new Map(Object.entries(a.drafts));
    for (const [key, value] of Object.entries(b.drafts)) {
        const existing = draftEntries.get(key);
        if (!existing || value.updatedAt >= existing.updatedAt) draftEntries.set(key, value);
    }
    const drafts = Object.fromEntries(
        [...draftEntries.entries()].sort((x, y) => y[1].updatedAt - x[1].updatedAt).slice(0, OJ_MAX_DRAFTS)
    );

    const noteEntries = new Map(Object.entries(a.notes));
    for (const [key, value] of Object.entries(b.notes)) {
        const existing = noteEntries.get(key);
        if (!existing || value.updatedAt >= existing.updatedAt) noteEntries.set(key, value);
    }
    const notes = Object.fromEntries(
        [...noteEntries.entries()].sort((x, y) => y[1].updatedAt - x[1].updatedAt).slice(0, OJ_MAX_NOTES)
    );

    const prefs = b.prefs.updatedAt >= a.prefs.updatedAt ? b.prefs : a.prefs;
    return { favorites, favoritesUpdatedAt, drafts, notes, prefs };
}

export function nextReviewSchedule(currentIntervalDays, rating, now = Date.now()) {
    const DAY = 86_400_000;
    const current = Number.isFinite(Number(currentIntervalDays)) ? Math.max(0, Number(currentIntervalDays)) : 0;
    let intervalDays;
    let mastery;
    if (rating === 'hard' || rating === 1) {
        intervalDays = 1;
        mastery = 1;
    } else if (rating === 'good' || rating === 2) {
        intervalDays = current <= 1 ? 3 : Math.min(30, Math.round(current * 2.2));
        mastery = Math.min(4, Math.max(2, current >= 7 ? 4 : 3));
    } else {
        intervalDays = current <= 1 ? 7 : Math.min(60, Math.round(current * 2.8));
        mastery = 5;
    }
    return {
        mastery,
        intervalDays,
        nextReviewAt: now + intervalDays * DAY,
    };
}
