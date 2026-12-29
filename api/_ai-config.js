// Shared hot-configurable AI quota, risk-control rules, and lightweight usage tracking.
import { getDatabase } from './_firebase-admin.js';

export const DEFAULT_AI_CONFIG = {
  enabled: true,
  disabledNotice: '站点免费 AI 正在维护中，请稍后再试或切换到自定义 API。',
  guestLimit: 5,
  accountLimit: 40,
  siteLimit: 120,
  maxTokens: 1000,
  maxPromptChars: 12000,
  rpmLimit: 20,
  modelOverride: '',
  systemPromptExtra: '',
  blockedKeywords: [],
  blockedIps: [],
  overrides: [], // [{ target, type: 'ip'|'account', limit: number, note?: string, createdAt: number }]
  updatedAt: 0,
};

let cache = { value: null, expiresAt: 0 };
const CACHE_TTL_MS = 10_000;
const rpmBuckets = new Map(); // ip -> number[] timestamps

export function invalidateAiConfigCache() {
  cache = { value: null, expiresAt: 0 };
}

function toInt(v, fallback, min, max) {
  const n = Number(v);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, Math.floor(n)));
}

function normalizeStringList(raw, maxItems = 100, maxLen = 80) {
  const arr = Array.isArray(raw)
    ? raw
    : typeof raw === 'string'
      ? raw.split(/[\n,，]+/)
      : [];
  const seen = new Set();
  const out = [];
  for (const item of arr) {
    const s = String(item || '').trim().slice(0, maxLen);
    if (!s || seen.has(s.toLowerCase())) continue;
    seen.add(s.toLowerCase());
    out.push(s);
    if (out.length >= maxItems) break;
  }
  return out;
}

export function normalizeAiConfig(raw = {}) {
  const src = raw && typeof raw === 'object' ? raw : {};
  const overridesRaw = Array.isArray(src.overrides) ? src.overrides : [];
  const overrides = overridesRaw
    .filter((o) => o && typeof o === 'object' && String(o.target || '').trim())
    .slice(0, 100)
    .map((o) => ({
      target: String(o.target).trim().slice(0, 80),
      type: o.type === 'account' ? 'account' : 'ip',
      limit: toInt(o.limit, 100, 0, 10000),
      note: String(o.note || '').trim().slice(0, 80),
      createdAt: Number(o.createdAt) || Date.now(),
    }));

  return {
    enabled: src.enabled !== false,
    disabledNotice: String(src.disabledNotice || DEFAULT_AI_CONFIG.disabledNotice).trim().slice(0, 200),
    guestLimit: toInt(src.guestLimit, DEFAULT_AI_CONFIG.guestLimit, 0, 1000),
    accountLimit: toInt(src.accountLimit, DEFAULT_AI_CONFIG.accountLimit, 0, 5000),
    siteLimit: toInt(src.siteLimit, DEFAULT_AI_CONFIG.siteLimit, 0, 50000),
    maxTokens: toInt(src.maxTokens, DEFAULT_AI_CONFIG.maxTokens, 100, 4096),
    maxPromptChars: toInt(src.maxPromptChars, DEFAULT_AI_CONFIG.maxPromptChars, 500, 60000),
    rpmLimit: toInt(src.rpmLimit, DEFAULT_AI_CONFIG.rpmLimit, 1, 300),
    modelOverride: String(src.modelOverride || '').trim().slice(0, 80),
    systemPromptExtra: String(src.systemPromptExtra || '').trim().slice(0, 1200),
    blockedKeywords: normalizeStringList(src.blockedKeywords, 80, 60),
    blockedIps: normalizeStringList(src.blockedIps, 200, 64),
    overrides,
    updatedAt: Number(src.updatedAt) || 0,
  };
}

export async function loadAiConfig() {
  const now = Date.now();
  if (cache.value && cache.expiresAt > now) return cache.value;
  try {
    const snap = await getDatabase().ref('ai_config').once('value');
    const normalized = normalizeAiConfig(snap.val() || {});
    cache = { value: normalized, expiresAt: now + CACHE_TTL_MS };
    return normalized;
  } catch {
    return normalizeAiConfig({});
  }
}

export function checkRpm(ip, rpmLimit) {
  if (!ip || rpmLimit <= 0) return { allowed: true, count: 0 };
  const now = Date.now();
  const windowStart = now - 60_000;
  const list = (rpmBuckets.get(ip) || []).filter((ts) => ts > windowStart);
  if (list.length >= rpmLimit) {
    rpmBuckets.set(ip, list);
    return { allowed: false, count: list.length };
  }
  list.push(now);
  rpmBuckets.set(ip, list);
  if (rpmBuckets.size > 500) {
    for (const [k, v] of rpmBuckets.entries()) {
      if (!v.length || v[v.length - 1] <= windowStart) rpmBuckets.delete(k);
    }
  }
  return { allowed: true, count: list.length };
}

export function clearRpmBuckets() {
  const cleared = rpmBuckets.size;
  rpmBuckets.clear();
  return cleared;
}

export function getActiveRpmStats() {
  const windowStart = Date.now() - 60_000;
  let totalLastMinute = 0;
  let activeIps = 0;
  for (const list of rpmBuckets.values()) {
    const recent = list.filter((ts) => ts > windowStart);
    if (recent.length) {
      activeIps += 1;
      totalLastMinute += recent.length;
    }
  }
  return { totalLastMinute, activeIps };
}

export function resolveOverrideLimit(config, ip, account) {
  const overrides = config?.overrides || [];
  if (account?.subject) {
    const subj = String(account.subject).toLowerCase();
    const login = String(account.login || '').toLowerCase();
    const matched = overrides.find((o) =>
      o.type === 'account' && (o.target.toLowerCase() === subj || (login && o.target.toLowerCase() === login))
    );
    if (matched) return matched.limit;
  }
  if (ip) {
    const matched = overrides.find((o) => o.type === 'ip' && o.target === ip);
    if (matched) return matched.limit;
  }
  return null;
}

export function findBlockedKeyword(config, messages) {
  const keywords = config?.blockedKeywords || [];
  if (!keywords.length || !Array.isArray(messages)) return '';
  const lastUser = [...messages].reverse().find((m) => m?.role === 'user');
  const text = String(lastUser?.content || '').toLowerCase();
  if (!text) return '';
  return keywords.find((kw) => text.includes(kw.toLowerCase())) || '';
}

export function beijingDay(ts = Date.now()) {
  return new Date(ts + 8 * 3600_000).toISOString().slice(0, 10);
}

export function estimateTokens(text) {
  const s = String(text || '');
  if (!s) return 0;
  // Simple mixed CJK / Latin heuristic
  const cjk = (s.match(/[\u4e00-\u9fff]/g) || []).length;
  const rest = Math.max(0, s.length - cjk);
  return Math.max(1, Math.round(cjk * 1.15 + rest / 3.8));
}

export function maskClientKey(ip, account) {
  if (account?.login || account?.subject) {
    const name = String(account.login || account.subject).slice(0, 40);
    return { id: `acct:${name}`, label: name, type: 'account' };
  }
  const cleanIp = String(ip || 'unknown').trim().slice(0, 45);
  return { id: `ip:${cleanIp}`, label: cleanIp, type: 'ip' };
}

export async function recordAiUsage({
  ip = '',
  account = null,
  status = 'ok', // 'ok' | 'blocked' | 'error'
  model = '',
  reason = '',
  durationMs = 0,
  promptChars = 0,
  completionChars = 0,
  promptTokens = 0,
  completionTokens = 0,
}) {
  try {
    const day = beijingDay();
    const db = getDatabase();
    const ref = db.ref(`ai_usage_daily/${day}`);
    const snap = await ref.once('value');
    const cur = snap.val() || {
      day,
      requests: 0,
      blocked: 0,
      errors: 0,
      guestRequests: 0,
      accountRequests: 0,
      promptChars: 0,
      completionChars: 0,
      promptTokens: 0,
      completionTokens: 0,
      estTokens: 0,
      clients: {},
      updatedAt: 0,
    };

    const pTok = promptTokens > 0 ? promptTokens : Math.round(promptChars / 2.6);
    const cTok = completionTokens > 0 ? completionTokens : Math.round(completionChars / 2.4);

    if (status === 'ok') {
      cur.requests = (Number(cur.requests) || 0) + 1;
      if (account) cur.accountRequests = (Number(cur.accountRequests) || 0) + 1;
      else cur.guestRequests = (Number(cur.guestRequests) || 0) + 1;
      cur.promptChars = (Number(cur.promptChars) || 0) + promptChars;
      cur.completionChars = (Number(cur.completionChars) || 0) + completionChars;
      cur.promptTokens = (Number(cur.promptTokens) || 0) + pTok;
      cur.completionTokens = (Number(cur.completionTokens) || 0) + cTok;
      cur.estTokens = (Number(cur.estTokens) || 0) + pTok + cTok;
    } else if (status === 'blocked') {
      cur.blocked = (Number(cur.blocked) || 0) + 1;
    } else {
      cur.errors = (Number(cur.errors) || 0) + 1;
    }

    const client = maskClientKey(ip, account);
    const clients = cur.clients && typeof cur.clients === 'object' ? cur.clients : {};
    const prev = clients[client.id] || { label: client.label, type: client.type, count: 0, blocked: 0, tokens: 0, lastAt: 0 };
    if (status === 'ok') {
      prev.count = (Number(prev.count) || 0) + 1;
      prev.tokens = (Number(prev.tokens) || 0) + pTok + cTok;
    } else if (status === 'blocked') {
      prev.blocked = (Number(prev.blocked) || 0) + 1;
    }
    prev.lastAt = Date.now();
    clients[client.id] = prev;

    // Keep bounded top 40 clients by count+blocked
    const entries = Object.entries(clients);
    if (entries.length > 40) {
      entries.sort((a, b) => ((b[1].count + b[1].blocked) - (a[1].count + a[1].blocked)) || ((b[1].lastAt || 0) - (a[1].lastAt || 0)));
      cur.clients = Object.fromEntries(entries.slice(0, 40));
    } else {
      cur.clients = clients;
    }
    cur.updatedAt = Date.now();
    await ref.set(cur);

    // Compact recent call log ring buffer (last 30 entries)
    const logRef = db.ref('ai_recent_logs');
    const logSnap = await logRef.once('value');
    const logs = Array.isArray(logSnap.val()) ? logSnap.val() : [];
    logs.unshift({
      ts: Date.now(),
      label: client.label,
      type: client.type,
      status,
      model: String(model || '').slice(0, 48),
      reason: String(reason || '').slice(0, 60),
      durationMs: Math.max(0, Math.round(Number(durationMs) || 0)),
      tokens: status === 'ok' ? pTok + cTok : 0,
    });
    await logRef.set(logs.slice(0, 30));
  } catch {
    // Non-fatal: never break chat responses due to telemetry
  }
}
