// /api/admin.js - 管理员会话管理（合并 admin-auth + admin-verify）
// POST ?action=auth   → 密码验证，生成 session token
// POST ?action=verify → 验证 session token
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { S3Client, ListObjectsV2Command, DeleteObjectCommand } from '@aws-sdk/client-s3';
import { allowOrigin, SITE_ORIGINS } from './_cors.js';
import { requestIp } from './_daily-quota.js';
import { getDatabase } from './_firebase-admin.js';
import { publishEvent } from './_waiter-bus.js';
import {
  beijingDay,
  clearRpmBuckets,
  getActiveRpmStats,
  invalidateAiConfigCache,
  loadAiConfig,
  normalizeAiConfig,
} from './_ai-config.js';
import { quotaDigest } from './_quota-session.js';

function pathHashKey(normalizedPath) {
  return crypto.createHash('sha1').update(normalizedPath).digest('hex').slice(0, 16);
}

function normalizeStatsPath(rawPath) {
  let p = String(rawPath || '/').split('?')[0].split('#')[0].trim();
  if (!p.startsWith('/')) p = `/${p}`;
  p = p.replace(/\/{2,}/g, '/').slice(0, 200);
  p = p.replace(/\/index\.html$/i, '/');
  if (p !== '/' && p.endsWith('/')) p = p.slice(0, -1);
  return p || '/';
}

async function logAudit(db, action, summary, meta = null) {
  try {
    const ref = db.ref('admin_audit_log');
    const snap = await ref.once('value');
    const list = Array.isArray(snap.val()) ? snap.val() : [];
    list.unshift({
      id: crypto.randomBytes(4).toString('hex'),
      action,
      summary: String(summary || '').slice(0, 180),
      meta: meta && typeof meta === 'object' ? meta : undefined,
      ts: Date.now(),
    });
    await ref.set(list.slice(0, 100));
  } catch {
    // Non-fatal
  }
}

const QZONE_COOKIE_PATH = process.env.QZONE_COOKIE_PATH || '/srv/services/quark-api-proxy/data/qzone-cookie.json';
const qzoneQrSessions = new Map(); // qrId -> { qrsig, createdAt }

function calcPtqrToken(qrsig) {
  let e = 0;
  for (let i = 0; i < qrsig.length; i += 1) {
    e += (e << 5) + qrsig.charCodeAt(i);
  }
  return 2147483647 & e;
}

function parseSetCookieMap(headers) {
  const map = {};
  const list = typeof headers.getSetCookie === 'function' ? headers.getSetCookie() : [];
  for (const raw of list) {
    const pair = String(raw || '').split(';')[0];
    const idx = pair.indexOf('=');
    if (idx > 0) {
      const k = pair.slice(0, idx).trim();
      const v = pair.slice(idx + 1).trim();
      if (k && v) map[k] = v;
    }
  }
  return map;
}

const SESSION_DURATION = 2 * 60 * 60 * 1000; // 2 小时
const MAX_FAILED_ATTEMPTS = 8;
const LOCKOUT_WINDOW_MS = 15 * 60 * 1000;
const failedAttempts = new Map();

function buildToken(payload, secret) {
  const payloadBase64 = Buffer.from(JSON.stringify(payload)).toString('base64url');
  const signature = crypto.createHmac('sha256', secret).update(payloadBase64).digest('hex');
  return `${payloadBase64}.${signature}`;
}

function safeEqualString(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string') return false;
  const bufA = Buffer.from(a, 'utf8');
  const bufB = Buffer.from(b, 'utf8');
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

export function verifyToken(token, secret = process.env.ADMIN_SESSION_SECRET) {
  if (!secret || !token || typeof token !== 'string') return null;
  const parts = token.split('.');
  if (parts.length !== 2) return null;
  const [payloadBase64, signature] = parts;
  const expected = crypto.createHmac('sha256', secret).update(payloadBase64).digest('hex');
  if (!safeEqualString(expected, signature)) return null;
  try {
    const payload = JSON.parse(Buffer.from(payloadBase64, 'base64url').toString('utf8'));
    if (!payload?.exp || Date.now() > payload.exp) return null;
    return payload;
  } catch {
    return null;
  }
}

export function isAdminRequest(req) {
  const auth = String(req.headers.authorization || '');
  const bearer = auth.startsWith('Bearer ') ? auth.slice(7).trim() : '';
  const headerToken = String(req.headers['x-admin-token'] || '').trim();
  const token = bearer || headerToken;
  return Boolean(verifyToken(token));
}

function checkRateLimit(ip) {
  if (!ip) return { blocked: false, retryAfter: 0 };
  const now = Date.now();
  const record = failedAttempts.get(ip);
  if (!record) return { blocked: false, retryAfter: 0 };
  const recent = record.filter((ts) => now - ts < LOCKOUT_WINDOW_MS);
  if (recent.length) failedAttempts.set(ip, recent);
  else failedAttempts.delete(ip);
  if (recent.length >= MAX_FAILED_ATTEMPTS) {
    const retryAfter = Math.max(1, Math.ceil((LOCKOUT_WINDOW_MS - (now - recent[0])) / 1000));
    return { blocked: true, retryAfter };
  }
  return { blocked: false, retryAfter: 0 };
}

function recordFailure(ip) {
  if (!ip) return;
  const now = Date.now();
  const recent = (failedAttempts.get(ip) || []).filter((ts) => now - ts < LOCKOUT_WINDOW_MS);
  recent.push(now);
  failedAttempts.set(ip, recent);
}

export default async function handler(req, res) {
  allowOrigin(req, res, SITE_ORIGINS);
  res.setHeader('Vary', 'Origin');
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization, X-Admin-Token');

  if (req.method === 'OPTIONS') return res.status(200).end();
  if (req.method !== 'POST' && req.method !== 'GET') return res.status(405).json({ error: 'Method not allowed' });

  const action = req.query?.action;
  const VALID_ACTIONS = [
    'auth', 'verify', 'stats', 'cleanup', 'backup',
    'analytics', 'stats-override', 'stats-sync-busuanzi',
    'ai-dashboard', 'ai-config-save', 'ai-reset-quota', 'ai-clear-rpm',
    'post-meta', 'post-publish',
    'health-probe', 'audit-log', 'db-inspect',
    'r2-list', 'r2-delete',
    'config-save', 'config-history', 'config-rollback',
    'lyb-list', 'lyb-moderate',
    'dynamic-list', 'dynamic-save', 'dynamic-delete',
    'qzone-status', 'qzone-qr', 'qzone-qr-check', 'qzone-sync',
  ];
  if (!action || !VALID_ACTIONS.includes(action)) {
    return res.status(400).json({ error: 'Invalid action' });
  }

  let body = {};
  try {
    body = typeof req.body === 'string' ? (req.body ? JSON.parse(req.body) : {}) : (req.body || {});
  } catch {
    return res.status(400).json({ error: 'Invalid JSON format' });
  }

  const secret = process.env.ADMIN_SESSION_SECRET;
  if (!secret) {
    return res.status(500).json({ error: 'Missing ADMIN_SESSION_SECRET' });
  }

  // ── 密码验证（带 IP 限流防爆破） ──
  if (action === 'auth') {
    const ip = requestIp(req) || String(req.headers['x-real-ip'] || req.socket?.remoteAddress || '');
    const rl = checkRateLimit(ip);
    if (rl.blocked) {
      res.setHeader('Retry-After', String(rl.retryAfter));
      return res.status(429).json({
        success: false,
        error: `尝试次数过多，请 ${Math.ceil(rl.retryAfter / 60)} 分钟后再试`,
      });
    }

    const submittedHash = body.passwordHash;
    if (!submittedHash || typeof submittedHash !== 'string' || submittedHash.length !== 64) {
      return res.status(400).json({ error: 'Invalid request data' });
    }

    const correctHash = process.env.ADMIN_PASSWORD_HASH;
    const isCorrect = Boolean(correctHash) && safeEqualString(submittedHash, correctHash);

    if (!isCorrect) {
      recordFailure(ip);
      return res.status(401).json({ success: false, error: 'Authentication failed' });
    }

    if (ip) failedAttempts.delete(ip);
    const payload = {
      exp: Date.now() + SESSION_DURATION,
      iat: Date.now(),
      nonce: crypto.randomBytes(8).toString('hex'),
    };
    const token = buildToken(payload, secret);

    return res.status(200).json({
      success: true,
      message: 'Authentication successful',
      token,
      expiresAt: payload.exp,
    });
  }

  // ── Token 验证（支持 Header / body / query token 用于下载备份） ──
  const authHeader = String(req.headers.authorization || '');
  const bearer = authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : '';
  const token = bearer || body?.token || String(req.headers['x-admin-token'] || req.query?.token || '').trim();
  if (!token || typeof token !== 'string') {
    return res.status(400).json({ valid: false, error: 'Missing token' });
  }

  const payload = verifyToken(token, secret);
  if (!payload) {
    return res.status(401).json({ valid: false, error: 'Invalid or expired token' });
  }

  if (action === 'verify') {
    return res.status(200).json({ valid: true, expiresAt: payload.exp });
  }

  // ── 管理员诊断统计 ──
  if (action === 'stats') {
    try {
      const db = getDatabase();
      const roots = [];
      if (db.sqlite) {
        for (const row of db.sqlite.prepare('SELECT root, length(value) AS bytes FROM rtdb_nodes ORDER BY bytes DESC').all()) {
          roots.push({ root: row.root, bytes: row.bytes });
        }
      }
      return res.status(200).json({
        ok: true,
        uptimeSec: Math.floor(process.uptime()),
        memoryMB: Number((process.memoryUsage().rss / (1024 * 1024)).toFixed(1)),
        dbBackend: db.sqlite ? 'sqlite' : 'firebase',
        roots,
      });
    } catch (error) {
      console.error('admin stats error:', error);
      return res.status(500).json({ error: 'Stats unavailable' });
    }
  }

  // ── 一键导出 SQLite 安全备份 ──
  if (action === 'backup') {
    const db = getDatabase();
    if (!db.sqlite) return res.status(400).json({ error: 'SQLite backend not active' });
    const stamp = new Date().toISOString().replace(/[:.T]/g, '-').slice(0, 19);
    const tmpFile = path.join(os.tmpdir(), `quark-backup-${stamp}-${crypto.randomBytes(4).toString('hex')}.sqlite`);
    try {
      db.sqlite.exec(`VACUUM INTO '${tmpFile.replace(/'/g, "''")}'`);
      const buf = fs.readFileSync(tmpFile);
      res.setHeader('Content-Type', 'application/octet-stream');
      res.setHeader('Content-Disposition', `attachment; filename="rtdb-backup-${stamp}.sqlite"`);
      res.setHeader('Content-Length', String(buf.length));
      return res.status(200).send(buf);
    } catch (error) {
      console.error('admin backup error:', error);
      return res.status(500).json({ error: 'Backup failed' });
    } finally {
      try { if (fs.existsSync(tmpFile)) fs.unlinkSync(tmpFile); } catch { /* ignore */ }
    }
  }

  // ── 访问分析（支持 7 / 30 天、自建 site_stats、地域分布、实时在线雷达） ──
  if (action === 'analytics') {
    try {
      const db = getDatabase();
      const rangeDays = Number(body.range) === 30 ? 30 : 7;
      const [snap, totalsSnap, pagesSnap, presenceSnap, lybSnap, noticeSnap, dynSnap] = await Promise.all([
        db.ref('user_activity').once('value'),
        db.ref('site_stats/totals').once('value').catch(() => null),
        db.ref('site_stats/pages').once('value').catch(() => null),
        db.ref('presence').once('value').catch(() => null),
        db.ref('chatrooms/lsqkk-lyb/messages').once('value').catch(() => null),
        db.ref('site_notices').once('value').catch(() => null),
        db.ref('cms_dynamics').once('value').catch(() => null),
      ]);
      const users = snap.val() || {};
      const days = [];
      const dayMap = new Map();
      const nowMs = Date.now();
      const nowSh = new Date(nowMs + 8 * 3600_000);
      for (let i = rangeDays - 1; i >= 0; i -= 1) {
        const d = new Date(nowSh.getTime() - i * 86_400_000).toISOString().slice(0, 10);
        const entry = { date: d, pv: 0, uvSet: new Set() };
        days.push(entry);
        dayMap.set(d, entry);
      }
      const pageCounts = new Map();
      const geoCounts = new Map();
      const hourly = Array.from({ length: 24 }, (_, hour) => ({ hour, pv: 0 }));
      for (const [uid, info] of Object.entries(users)) {
        const prof = info?.profile;
        const prov = String(prof?.province || '').trim();
        if (prov) {
          const cleanProv = prov.replace(/(省|市|壮族自治区|回族自治区|维吾尔自治区|自治区|特别行政区)$/g, '') || prov;
          geoCounts.set(cleanProv, (geoCounts.get(cleanProv) || 0) + 1);
        }
        const events = info?.events;
        if (!events || typeof events !== 'object') continue;
        for (const ev of Object.values(events)) {
          if (!ev || typeof ev !== 'object') continue;
          const ts = Number(ev.ts || ev.time || ev.timestamp || 0);
          if (!ts) continue;
          const shDate = new Date(ts + 8 * 3600_000);
          const dStr = shDate.toISOString().slice(0, 10);
          const bucket = dayMap.get(dStr);
          if (bucket) {
            bucket.pv += 1;
            bucket.uvSet.add(uid);
            hourly[shDate.getUTCHours()].pv += 1;
            if (ev.path) {
              const p = normalizeStatsPath(ev.path);
              pageCounts.set(p, (pageCounts.get(p) || 0) + 1);
            }
          }
        }
      }
      const series = days.map((d) => ({ date: d.date, pv: d.pv, uv: d.uvSet.size }));
      const topPages = Array.from(pageCounts.entries())
        .sort((a, b) => b[1] - a[1])
        .slice(0, 20)
        .map(([page, count]) => ({ page, count }));
      const geo = Array.from(geoCounts.entries())
        .sort((a, b) => b[1] - a[1])
        .slice(0, 12)
        .map(([name, count]) => ({ name, count }));

      const rawPages = pagesSnap?.val() || {};
      const trackedPages = Object.values(rawPages)
        .filter((p) => p && typeof p === 'object' && p.path)
        .sort((a, b) => (Number(b.pv) || 0) - (Number(a.pv) || 0))
        .slice(0, 50)
        .map((p) => ({
          path: p.path,
          pv: Number(p.pv) || 0,
          seededFrom: p.seededFrom || 'server',
          updatedAt: Number(p.updatedAt) || 0,
        }));

      const onlineWindow = 15 * 60 * 1000;
      const rawPresence = presenceSnap?.val() || {};
      const livePresence = Object.entries(rawPresence)
        .map(([uid, v]) => ({ uid, ...(v && typeof v === 'object' ? v : {}) }))
        .filter((p) => p.lastSeen && (nowMs - Number(p.lastSeen)) <= onlineWindow)
        .sort((a, b) => (Number(b.lastSeen) || 0) - (Number(a.lastSeen) || 0))
        .slice(0, 30)
        .map((p) => ({
          uid: p.uid,
          name: p.nickname || p.login || `访客${String(p.uid).slice(-4)}`,
          login: p.login || '',
          path: normalizeStatsPath(p.path || '/'),
          city: p.city || p.province || '',
          lastSeen: Number(p.lastSeen) || 0,
        }));

      const totals = totalsSnap?.val() || { site_pv: 0, site_uv: 0, seededFrom: 'none', updatedAt: 0 };
      const counts = {
        lyb: Object.keys(lybSnap?.val() || {}).length,
        notices: Object.keys(noticeSnap?.val() || {}).length,
        dynamics: Object.keys(dynSnap?.val() || {}).length,
        trackedPages: Object.keys(rawPages).length,
      };
      return res.status(200).json({ ok: true, range: rangeDays, series, hourly, topPages, geo, totals, trackedPages, livePresence, counts });
    } catch (error) {
      console.error('admin analytics error:', error);
      return res.status(500).json({ error: 'Analytics failed' });
    }
  }

  // ── 手动修正自建访问统计 ──
  if (action === 'stats-override') {
    try {
      const db = getDatabase();
      const target = String(body.target || 'totals').trim();
      if (target === 'totals') {
        const totalsRef = db.ref('site_stats/totals');
        const snap = await totalsRef.once('value');
        const cur = snap.val() || { site_pv: 0, site_uv: 0 };
        const next = {
          ...cur,
          ...(body.site_pv !== undefined ? { site_pv: Math.max(0, Math.floor(Number(body.site_pv) || 0)) } : {}),
          ...(body.site_uv !== undefined ? { site_uv: Math.max(0, Math.floor(Number(body.site_uv) || 0)) } : {}),
          seededFrom: 'manual',
          updatedAt: Date.now(),
        };
        await totalsRef.set(next);
        await logAudit(db, 'stats-override', `修正全站统计：PV=${next.site_pv}, UV=${next.site_uv}`);
        return res.status(200).json({ ok: true, totals: next });
      }
      const p = normalizeStatsPath(body.path);
      const pv = Math.max(0, Math.floor(Number(body.pv) || 0));
      const key = pathHashKey(p);
      const next = { path: p, pv, seededFrom: 'manual', updatedAt: Date.now() };
      await db.ref(`site_stats/pages/${key}`).set(next);
      await logAudit(db, 'stats-override', `修正页面统计：${p} -> PV=${pv}`);
      return res.status(200).json({ ok: true, page: next });
    } catch (error) {
      return res.status(500).json({ error: error.message || '修正失败' });
    }
  }

  // ── 从不蒜子手动拉取/校准指定页面 ──
  if (action === 'stats-sync-busuanzi') {
    const p = normalizeStatsPath(body.path || '/');
    const apply = body.apply === true;
    try {
      const referer = `https://lsqkk.github.io${p === '/' ? '/' : p}`;
      const resp = await fetch('https://busuanzi.ibruce.info/busuanzi?jsonpCallback=QuarkAdminCb', {
        headers: { Referer: referer, 'User-Agent': 'Mozilla/5.0 (compatible; QuarkStatsAdmin/1.0)' },
        signal: AbortSignal.timeout(4000),
      });
      if (!resp.ok) return res.status(502).json({ error: `不蒜子返回 HTTP ${resp.status}` });
      const text = await resp.text();
      const match = text.match(/QuarkAdminCb\((\{[\s\S]*?\})\)/);
      if (!match) return res.status(502).json({ error: '不蒜子响应格式异常' });
      const bsz = JSON.parse(match[1]);
      if (apply) {
        const db = getDatabase();
        if (p === '/' || body.syncTotals) {
          await db.ref('site_stats/totals').set({
            site_pv: Math.max(0, Math.floor(Number(bsz.site_pv) || 0)),
            site_uv: Math.max(0, Math.floor(Number(bsz.site_uv) || 0)),
            seededFrom: 'busuanzi',
            seededAt: Date.now(),
            updatedAt: Date.now(),
          });
        }
        await db.ref(`site_stats/pages/${pathHashKey(p)}`).set({
          path: p,
          pv: Math.max(0, Math.floor(Number(bsz.page_pv) || 0)),
          seededFrom: 'busuanzi',
          seededAt: Date.now(),
          updatedAt: Date.now(),
        });
        await logAudit(db, 'stats-sync-busuanzi', `从不蒜子同步 ${p}（PV=${bsz.page_pv}，全站=${bsz.site_pv}/${bsz.site_uv}）`);
      }
      return res.status(200).json({ ok: true, path: p, applied: apply, busuanzi: bsz });
    } catch (error) {
      return res.status(502).json({ error: `拉取不蒜子失败：${error.message}` });
    }
  }

  // ── AI 免费额度用量大盘与热更新风控规则 ──
  if (action === 'ai-dashboard') {
    try {
      const db = getDatabase();
      const config = await loadAiConfig();
      const today = beijingDay();
      const days = [];
      for (let i = 6; i >= 0; i -= 1) {
        days.push(beijingDay(Date.now() - i * 86_400_000));
      }
      const [usageSnap, quotaSnap, logsSnap, uaSnap, qbUsersSnap] = await Promise.all([
        db.ref('ai_usage_daily').once('value').catch(() => null),
        db.ref('quarkbot_free_quota').once('value').catch(() => null),
        db.ref('ai_recent_logs').once('value').catch(() => null),
        db.ref('user_activity').once('value').catch(() => null),
        db.ref('qb_users').once('value').catch(() => null),
      ]);
      // Build reverse hash -> human-readable username map for legacy quota tokens
      const hashToName = new Map();
      const addAlias = (identity, display) => {
        const d = String(display || '').trim();
        if (!d) return;
        const h = quotaDigest(identity);
        if (h && !hashToName.has(h)) hashToName.set(h, d);
      };
      const qbUsers = qbUsersSnap?.val() || {};
      for (const [uname, rec] of Object.entries(qbUsers)) {
        addAlias(`local:${uname}`, rec?.nickname ? `${rec.nickname} (@${uname})` : uname);
        if (rec?.email) addAlias(`email:${String(rec.email).toLowerCase()}`, uname);
      }
      const uaUsers = uaSnap?.val() || {};
      for (const [uid, info] of Object.entries(uaUsers)) {
        const p = info?.profile || {};
        const login = String(p.login || '').trim();
        const nick = String(p.nickname || '').trim();
        const display = nick && login ? `${nick} (@${login})` : (login || nick);
        if (login) {
          addAlias(`local:${login}`, display);
          addAlias(`github:${login}`, display);
        }
        if (uid && /^\d+$/.test(String(uid).replace(/^gh_/, ''))) {
          addAlias(`github:${String(uid).replace(/^gh_/, '')}`, display);
        }
        if (p.githubId) addAlias(`github:${p.githubId}`, display);
      }
      const resolveLabel = (rawLabel) => {
        const s = String(rawLabel || '').trim();
        if (/^[a-f0-9]{64}$/.test(s)) {
          return hashToName.get(s) || `账号 #${s.slice(0, 6)}`;
        }
        return s || '未知';
      };

      const rawUsage = usageSnap?.val() || {};
      const usage7d = days.map((d) => {
        const u = rawUsage[d] || {};
        return {
          day: d,
          requests: Number(u.requests) || 0,
          blocked: Number(u.blocked) || 0,
          errors: Number(u.errors) || 0,
          guestRequests: Number(u.guestRequests) || 0,
          accountRequests: Number(u.accountRequests) || 0,
          estTokens: Number(u.estTokens) || 0,
          promptTokens: Number(u.promptTokens) || 0,
          completionTokens: Number(u.completionTokens) || 0,
        };
      });
      const totalReqs = usage7d.reduce((s, d) => s + d.requests, 0);
      const totalTokens = usage7d.reduce((s, d) => s + d.estTokens, 0);
      const totalBlocked = usage7d.reduce((s, d) => s + d.blocked, 0);
      const summary7d = {
        totalReqs,
        totalTokens,
        totalBlocked,
        avgTokens: totalReqs ? Math.round(totalTokens / totalReqs) : 0,
        blockRate: (totalReqs + totalBlocked) ? Math.round((totalBlocked / (totalReqs + totalBlocked)) * 100) : 0,
      };
      const todayRaw = rawUsage[today] || {};
      const clients = Object.values(todayRaw.clients || {})
        .filter((c) => c && typeof c === 'object')
        .map((c) => ({ ...c, rawLabel: c.label, label: resolveLabel(c.label) }))
        .sort((a, b) => ((b.count || 0) + (b.blocked || 0)) - ((a.count || 0) + (a.blocked || 0)))
        .slice(0, 25);
      const recentLogs = (Array.isArray(logsSnap?.val()) ? logsSnap.val() : []).slice(0, 25).map((l) => ({
        ...l,
        label: resolveLabel(l.label),
      }));
      const q = quotaSnap?.val() || {};
      const quotaUsedToday = q.day === today ? (Number(q.total) || 0) : 0;
      return res.status(200).json({
        ok: true,
        config,
        today,
        usage7d,
        summary7d,
        clients,
        recentLogs,
        quotaUsedToday,
        activeRpm: getActiveRpmStats(),
        envModel: String(process.env.QUARKBOT_MODEL || 'alibaba/qwen3.5-flash'),
        hasCustomKey: Boolean(String(process.env.QUARKBOT_API_KEY || '').trim()),
      });
    } catch (error) {
      return res.status(500).json({ error: error.message || 'AI 大盘加载失败' });
    }
  }

  if (action === 'ai-config-save') {
    try {
      const db = getDatabase();
      const next = normalizeAiConfig(body);
      next.updatedAt = Date.now();
      await db.ref('ai_config').set(next);
      invalidateAiConfigCache();
      await logAudit(
        db,
        'ai-config-save',
        `更新 AI 规则：enabled=${next.enabled}, 访客=${next.guestLimit}/账号=${next.accountLimit}/全站=${next.siteLimit}, RPM=${next.rpmLimit}`
      );
      return res.status(200).json({ ok: true, config: next });
    } catch (error) {
      return res.status(500).json({ error: error.message || '保存 AI 配置失败' });
    }
  }

  if (action === 'ai-reset-quota') {
    try {
      const db = getDatabase();
      await db.ref('quarkbot_free_quota').set({ day: beijingDay(), total: 0, clients: {} });
      const clearedRpm = clearRpmBuckets();
      await logAudit(db, 'ai-reset-quota', `重置今日免费 AI 额度计数并清空 RPM 桶 (${clearedRpm})`);
      return res.status(200).json({ ok: true, clearedRpm });
    } catch (error) {
      return res.status(500).json({ error: error.message || '重置失败' });
    }
  }

  if (action === 'ai-clear-rpm') {
    const clearedRpm = clearRpmBuckets();
    return res.status(200).json({ ok: true, clearedRpm });
  }

  // ── 文章发布元数据（实时查询 GitHub main 分支目录与专栏/标签） ──
  if (action === 'post-meta') {
    const token = String(process.env.GITHUB_API_KEY || '').trim();
    const repo = 'lsqkk/lsqkk.github.io';
    const year = String(body.year || new Date(Date.now() + 8 * 3600_000).getUTCFullYear());
    const yy = year.slice(-2);
    const ghHeaders = {
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      Accept: 'application/vnd.github+json',
      'User-Agent': 'quark-console-post-publisher',
    };
    try {
      let nextSeq = `${yy}01`;
      let existingFiles = [];
      const dirResp = await fetch(`https://api.github.com/repos/${repo}/contents/posts/${encodeURIComponent(year)}?ref=main`, {
        headers: ghHeaders,
        signal: AbortSignal.timeout(8000),
      });
      if (dirResp.ok) {
        const list = await dirResp.json();
        if (Array.isArray(list)) {
          existingFiles = list.filter((f) => f.type === 'file' && /\.md$/i.test(f.name)).map((f) => f.name);
          const nums = existingFiles
            .map((name) => {
              const m = /^(\d{4})\.md$/i.exec(name);
              return m && m[1].startsWith(yy) ? Number(m[1]) : 0;
            })
            .filter((n) => n > 0);
          if (nums.length) nextSeq = String(Math.max(...nums) + 1);
        }
      }
      const tagsSet = new Set();
      const colsSet = new Set();
      const postsResp = await fetch('https://lsqkk.github.io/json/posts.json', { signal: AbortSignal.timeout(6000) }).catch(() => null);
      if (postsResp?.ok) {
        const posts = await postsResp.json().catch(() => []);
        (Array.isArray(posts) ? posts : []).forEach((p) => {
          (Array.isArray(p.tags) ? p.tags : []).forEach((t) => t && tagsSet.add(String(t).trim()));
          (Array.isArray(p.columns) ? p.columns : (p.columns ? [p.columns] : [])).forEach((c) => c && colsSet.add(String(c).trim()));
        });
      }
      return res.status(200).json({
        ok: true,
        year,
        nextPath: `${year}/${nextSeq}.md`,
        existingCount: existingFiles.length,
        latestFile: existingFiles.sort().slice(-1)[0] || '',
        tags: [...tagsSet].sort((a, b) => a.localeCompare(b, 'zh-CN')),
        columns: [...colsSet].sort((a, b) => a.localeCompare(b, 'zh-CN')),
        hasGithubToken: Boolean(token),
      });
    } catch (error) {
      return res.status(502).json({ error: `获取文章元数据失败：${error.message}` });
    }
  }

  // ── 发布 Markdown 文章（直推 GitHub main，不依赖本地过期 git 仓库） ──
  if (action === 'post-publish') {
    const token = String(process.env.GITHUB_API_KEY || '').trim();
    if (!token) {
      return res.status(500).json({ error: '服务器未配置 GITHUB_API_KEY，无法推送文章' });
    }
    const repo = 'lsqkk/lsqkk.github.io';
    const content = String(body.content || '').trim();
    if (!content) return res.status(400).json({ error: '文章内容不能为空' });

    const nowSh = new Date(Date.now() + 8 * 3600_000);
    const year = String(body.year || nowSh.getUTCFullYear());
    const yy = year.slice(-2);
    const title = String(body.title || '').trim().slice(0, 120) || '新文章';
    const overwrite = body.overwrite === true;

    const ghHeaders = {
      Authorization: `Bearer ${token}`,
      Accept: 'application/vnd.github+json',
      'User-Agent': 'quark-console-post-publisher',
      'Content-Type': 'application/json',
    };

    try {
      let relPath = String(body.path || '').trim().replace(/\\/g, '/').replace(/^\/+/, '').replace(/^posts\//, '');
      if (relPath) {
        if (relPath.includes('..') || !/^[a-zA-Z0-9_\-./\u4e00-\u9fff]+\.md$/i.test(relPath)) {
          return res.status(400).json({ error: '文章路径格式不合法，必须是以 .md 结尾的相对路径' });
        }
      } else {
        // Auto-compute next sequence against live GitHub main branch
        let nextSeq = `${yy}01`;
        const dirResp = await fetch(`https://api.github.com/repos/${repo}/contents/posts/${encodeURIComponent(year)}?ref=main`, {
          headers: ghHeaders,
          signal: AbortSignal.timeout(8000),
        });
        if (dirResp.ok) {
          const list = await dirResp.json();
          if (Array.isArray(list)) {
            const nums = list
              .filter((f) => f.type === 'file')
              .map((f) => {
                const m = /^(\d{4})\.md$/i.exec(f.name);
                return m && m[1].startsWith(yy) ? Number(m[1]) : 0;
              })
              .filter((n) => n > 0);
            if (nums.length) nextSeq = String(Math.max(...nums) + 1);
          }
        }
        relPath = `${year}/${nextSeq}.md`;
      }

      const fullRepoPath = `posts/${relPath}`;
      const apiUrl = `https://api.github.com/repos/${repo}/contents/${fullRepoPath.split('/').map(encodeURIComponent).join('/')}`;

      let existingSha;
      const checkResp = await fetch(`${apiUrl}?ref=main`, { headers: ghHeaders, signal: AbortSignal.timeout(8000) });
      if (checkResp.ok) {
        const meta = await checkResp.json();
        existingSha = meta?.sha;
        if (!overwrite) {
          return res.status(409).json({ error: `文件 ${fullRepoPath} 已存在，请更换路径或勾选覆盖` });
        }
      }

      const commitMsg = existingSha ? `更新 - 修改文章：${title}` : `更新 - 发布文章：${title}`;
      const putResp = await fetch(apiUrl, {
        method: 'PUT',
        headers: ghHeaders,
        body: JSON.stringify({
          message: commitMsg,
          content: Buffer.from(`${content}\n`, 'utf8').toString('base64'),
          branch: 'main',
          ...(existingSha ? { sha: existingSha } : {}),
        }),
        signal: AbortSignal.timeout(15000),
      });
      const putData = await putResp.json().catch(() => ({}));
      if (!putResp.ok) {
        return res.status(502).json({ error: `GitHub 推送失败：${putData?.message || putResp.status}` });
      }

      const db = getDatabase();
      await logAudit(db, 'post-publish', `${existingSha ? '更新' : '发布'}文章 ${fullRepoPath}（${title}）`);
      publishEvent('post', { op: existingSha ? 'update' : 'create', path: fullRepoPath, title });

      const slug = relPath.replace(/\.md$/i, '');
      return res.status(200).json({
        ok: true,
        path: fullRepoPath,
        postUrl: `https://lsqkk.github.io/posts/${slug}`,
        commitUrl: putData?.commit?.html_url || '',
        commitSha: String(putData?.commit?.sha || '').slice(0, 7),
      });
    } catch (error) {
      return res.status(502).json({ error: `发布失败：${error.message}` });
    }
  }

  // ── 全链路服务健康与延迟探针 ──
  if (action === 'health-probe') {
    const probe = async (name, fn) => {
      const t0 = Date.now();
      try {
        const detail = await fn();
        return { name, ok: true, latencyMs: Date.now() - t0, detail };
      } catch (e) {
        return { name, ok: false, latencyMs: Date.now() - t0, detail: String(e?.message || '失败').slice(0, 100) };
      }
    };
    const results = await Promise.all([
      probe('SQLite 数据引擎', async () => {
        const snap = await getDatabase().ref('site_stats/totals').once('value');
        return snap.exists() ? '读写正常' : '已连接（待初始化）';
      }),
      probe('不蒜子统计源', async () => {
        const r = await fetch('https://busuanzi.ibruce.info/busuanzi?jsonpCallback=cb', {
          headers: { Referer: 'https://lsqkk.github.io/' },
          signal: AbortSignal.timeout(3500),
        });
        if (!r.ok) throw new Error(`HTTP ${r.status}`);
        return '上游正常';
      }),
      probe('AI 模型上游', async () => {
        const key = String(process.env.QUARKBOT_API_KEY || '').trim();
        const base = String(process.env.QUARKBOT_BASE_URL || 'https://dashscope.aliyuncs.com/compatible-mode/v1').trim();
        if (!key) return '使用默认 OIDC 网关';
        const r = await fetch(base, { method: 'GET', signal: AbortSignal.timeout(3500) });
        return `已配置自定义 Key（HTTP ${r.status}）`;
      }),
      probe('GitHub API', async () => {
        const r = await fetch('https://api.github.com/rate_limit', {
          headers: { 'User-Agent': 'QuarkConsoleProbe/1.0' },
          signal: AbortSignal.timeout(3500),
        });
        if (!r.ok) throw new Error(`HTTP ${r.status}`);
        const d = await r.json();
        return `剩余额度 ${d?.rate?.remaining ?? '-'}/${d?.rate?.limit ?? '-'}`;
      }),
      probe('R2 对象存储', async () => {
        const configured = Boolean(process.env.R2_ACCESS_KEY_ID && process.env.R2_SECRET_ACCESS_KEY && process.env.R2_BUCKET);
        if (!configured) throw new Error('环境变量未完整配置');
        return `Bucket: ${process.env.R2_BUCKET}`;
      }),
    ]);
    return res.status(200).json({
      ok: true,
      node: process.version,
      uptime: Math.floor(process.uptime()),
      memory: process.memoryUsage(),
      probes: results,
    });
  }

  // ── 管理员操作审计日志 ──
  if (action === 'audit-log') {
    const db = getDatabase();
    const snap = await db.ref('admin_audit_log').once('value');
    return res.status(200).json({ ok: true, items: Array.isArray(snap.val()) ? snap.val() : [] });
  }

  // ── SQLite 节点在线预览（只读） ──
  if (action === 'db-inspect') {
    const nodePath = String(body.path || 'site_stats/totals').trim().replace(/^\/+|\/+$/g, '').slice(0, 120);
    if (!nodePath || nodePath.includes('..') || /auth_users|secret|password/i.test(nodePath)) {
      return res.status(400).json({ error: '该节点不允许在线预览' });
    }
    try {
      const snap = await getDatabase().ref(nodePath).once('value');
      const val = snap.val();
      const raw = JSON.stringify(val, null, 2) || 'null';
      const truncated = raw.length > 30_000;
      return res.status(200).json({
        ok: true,
        path: nodePath,
        exists: snap.exists(),
        size: Buffer.byteLength(raw, 'utf8'),
        truncated,
        preview: truncated ? `${raw.slice(0, 30_000)}\n…（内容过长已截断）` : raw,
      });
    } catch (error) {
      return res.status(500).json({ error: error.message || '读取节点失败' });
    }
  }

  // ── R2 图床管理（列出 / 删除） ──
  if (action === 'r2-list' || action === 'r2-delete') {
    const accessKeyId = String(process.env.R2_ACCESS_KEY_ID || '').trim();
    const secretAccessKey = String(process.env.R2_SECRET_ACCESS_KEY || '').trim();
    const endpoint = String(process.env.R2_ENDPOINT || '').trim();
    const bucket = String(process.env.R2_BUCKET || '').trim();
    const publicBase = String(process.env.R2_PUBLIC_BASE_URL || '').replace(/\/+$/, '');
    if (!accessKeyId || !secretAccessKey || !endpoint || !bucket) {
      return res.status(500).json({ error: 'R2 环境变量未完整配置' });
    }
    const client = new S3Client({ region: 'auto', endpoint, credentials: { accessKeyId, secretAccessKey } });
    try {
      if (action === 'r2-list') {
        const prefix = String(body.prefix || '').replace(/^\/+/, '').slice(0, 60);
        const result = await client.send(new ListObjectsV2Command({ Bucket: bucket, Prefix: prefix || undefined, MaxKeys: 200 }));
        const items = (result.Contents || [])
          .filter((obj) => obj.Key)
          .sort((a, b) => (b.LastModified?.getTime?.() || 0) - (a.LastModified?.getTime?.() || 0))
          .slice(0, 100)
          .map((obj) => ({
            key: obj.Key,
            size: obj.Size || 0,
            lastModified: obj.LastModified ? obj.LastModified.toISOString() : '',
            url: publicBase ? `${publicBase}/${obj.Key}` : '',
          }));
        return res.status(200).json({ ok: true, items, total: (result.Contents || []).length });
      }
      const key = String(body.key || '').trim();
      if (!key || key.includes('..')) return res.status(400).json({ error: 'Invalid object key' });
      await client.send(new DeleteObjectCommand({ Bucket: bucket, Key: key }));
      return res.status(200).json({ ok: true, deleted: key });
    } catch (error) {
      console.error(`admin ${action} error:`, error);
      return res.status(500).json({ error: `R2 操作失败: ${error.message}` });
    }
  }

  // ── 热配置保存（带历史快照） / 历史列表 / 一键回滚 ──
  if (action === 'config-save') {
    try {
      const db = getDatabase();
      const prevSnap = await db.ref('site_config').once('value');
      const prev = prevSnap.val() || {};
      const next = {
        mood: String(body.mood || '').slice(0, 80),
        tagline: String(body.tagline || '').slice(0, 160),
        banner: String(body.banner || '').slice(0, 160),
        lybWelcome: String(body.lybWelcome || '').slice(0, 300),
        updatedAt: Date.now(),
      };
      const histSnap = await db.ref('site_config_history').once('value');
      const history = Array.isArray(histSnap.val()) ? histSnap.val() : [];
      history.unshift({ id: crypto.randomBytes(4).toString('hex'), savedAt: Date.now(), snapshot: prev });
      await db.ref('site_config_history').set(history.slice(0, 20));
      await db.ref('site_config').set(next);
      publishEvent('config', { op: 'set', path: 'site_config' });
      await logAudit(db, 'config-save', `更新站点热配置（状态：${next.mood || '默认'}）`);
      return res.status(200).json({ ok: true, config: next, historyCount: Math.min(history.length, 20) });
    } catch (error) {
      console.error('config-save error:', error);
      return res.status(500).json({ error: '保存失败' });
    }
  }

  if (action === 'config-history') {
    const db = getDatabase();
    const snap = await db.ref('site_config_history').once('value');
    return res.status(200).json({ ok: true, history: Array.isArray(snap.val()) ? snap.val() : [] });
  }

  if (action === 'config-rollback') {
    try {
      const id = String(body.id || '').trim();
      const db = getDatabase();
      const snap = await db.ref('site_config_history').once('value');
      const history = Array.isArray(snap.val()) ? snap.val() : [];
      const target = history.find((h) => h.id === id);
      if (!target || !target.snapshot) return res.status(404).json({ error: '未找到该历史快照' });
      const restored = { ...target.snapshot, updatedAt: Date.now() };
      await db.ref('site_config').set(restored);
      publishEvent('config', { op: 'rollback', path: 'site_config' });
      await logAudit(db, 'config-rollback', `回滚站点热配置至快照 ${id}`);
      return res.status(200).json({ ok: true, config: restored });
    } catch (error) {
      return res.status(500).json({ error: '回滚失败' });
    }
  }

  // ── 留言审核（列表 / 置顶 / 删除 / 封禁） ──
  if (action === 'lyb-list') {
    const db = getDatabase();
    const [msgSnap, banSnap] = await Promise.all([
      db.ref('chatrooms/lsqkk-lyb/messages').once('value'),
      db.ref('lyb_banned').once('value'),
    ]);
    const raw = msgSnap.val() || {};
    const items = Object.entries(raw)
      .map(([id, v]) => {
        const obj = v && typeof v === 'object' ? v : {};
        const tsNum = Number(obj.timestamp || obj.ts || obj.time || obj.createdAt || 0) || 0;
        return { id, ...obj, timestamp: tsNum };
      })
      .sort((a, b) => (b.pinned ? 1 : 0) - (a.pinned ? 1 : 0) || (b.timestamp - a.timestamp))
      .slice(0, 300);
    return res.status(200).json({ ok: true, items, banned: banSnap.val() || {} });
  }

  if (action === 'lyb-moderate') {
    const db = getDatabase();
    const op = String(body.op || '').trim();
    const id = String(body.id || '').trim();
    const uid = String(body.uid || '').trim();
    if (op === 'pin' && id) {
      await db.ref(`chatrooms/lsqkk-lyb/messages/${id}`).update({ pinned: true });
    } else if (op === 'unpin' && id) {
      await db.ref(`chatrooms/lsqkk-lyb/messages/${id}`).update({ pinned: false });
    } else if (op === 'delete' && id) {
      await db.ref(`chatrooms/lsqkk-lyb/messages/${id}`).remove();
    } else if (op === 'ban' && uid) {
      await db.ref(`lyb_banned/${uid}`).set({ bannedAt: Date.now(), reason: String(body.reason || '管理员封禁').slice(0, 80) });
    } else if (op === 'unban' && uid) {
      await db.ref(`lyb_banned/${uid}`).remove();
    } else {
      return res.status(400).json({ error: 'Invalid moderation op' });
    }
    publishEvent('lyb', { op, id, uid });
    return res.status(200).json({ ok: true });
  }

  // ── 动态管理（cms_dynamics 独立节点增删改查，不与 dynamic_posts 点赞表混淆） ──
  if (action === 'dynamic-list') {
    const db = getDatabase();
    const snap = await db.ref('cms_dynamics').once('value');
    const raw = snap.val() || {};
    const items = Object.entries(raw)
      .filter(([, v]) => v && typeof v === 'object' && (v.content || v.title || (Array.isArray(v.images) && v.images.length)))
      .map(([id, v]) => ({ id, ...v }))
      .sort((a, b) => Number(b.ts || 0) - Number(a.ts || 0));
    return res.status(200).json({ ok: true, items });
  }

  if (action === 'dynamic-save') {
    const db = getDatabase();
    const content = String(body.content || '').trim();
    const images = Array.isArray(body.images)
      ? body.images.map((u) => String(u || '').trim()).filter(Boolean).slice(0, 9)
      : String(body.images || '').split(/[\n,]+/).map((u) => u.trim()).filter(Boolean).slice(0, 9);
    if (!content && !images.length) return res.status(400).json({ error: '动态内容与图片不能同时为空' });
    const id = String(body.id || '').trim() || `dyn_${Date.now()}_${crypto.randomBytes(3).toString('hex')}`;
    const now = Date.now();
    const existing = (await db.ref(`cms_dynamics/${id}`).once('value')).val();
    const ts = Number(body.ts || existing?.ts || now);
    const date = String(body.date || existing?.date || new Date(ts + 8 * 3600_000).toISOString().slice(0, 10));
    const firstLine = content.split(/\r?\n/)[0].trim();
    const title = String(body.title || existing?.title || (firstLine.length > 28 ? `${firstLine.slice(0, 28)}…` : firstLine) || `动态 ${date}`);
    const record = {
      ...(existing && typeof existing === 'object' ? existing : {}),
      id,
      title,
      date,
      content: content.slice(0, 4000),
      images,
      source: existing?.source || String(body.source || 'console'),
      ts,
      updatedAt: now,
    };
    await db.ref(`cms_dynamics/${id}`).set(record);
    publishEvent('dynamic', { op: 'save', id });
    return res.status(200).json({ ok: true, item: record });
  }

  if (action === 'dynamic-delete') {
    const db = getDatabase();
    const id = String(body.id || '').trim();
    if (!id) return res.status(400).json({ error: 'Missing id' });
    await db.ref(`cms_dynamics/${id}`).remove();
    publishEvent('dynamic', { op: 'delete', id });
    return res.status(200).json({ ok: true });
  }

  // ── Qzone 一键扫码续期与手动同步 ──
  if (action === 'qzone-status') {
    try {
      if (!fs.existsSync(QZONE_COOKIE_PATH)) {
        return res.status(200).json({ ok: true, hasCookie: false });
      }
      const stat = fs.statSync(QZONE_COOKIE_PATH);
      const data = JSON.parse(fs.readFileSync(QZONE_COOKIE_PATH, 'utf8'));
      return res.status(200).json({
        ok: true,
        hasCookie: Boolean(data?.p_skey || data?.skey),
        uin: String(data?.uin || '').replace(/^o0*/, ''),
        updatedAt: stat.mtimeMs,
      });
    } catch (error) {
      return res.status(200).json({ ok: true, hasCookie: false, error: error.message });
    }
  }

  if (action === 'qzone-qr') {
    try {
      const now = Date.now();
      for (const [k, v] of qzoneQrSessions.entries()) {
        if (now - v.createdAt > 5 * 60_000) qzoneQrSessions.delete(k);
      }
      const qrUrl = `https://ssl.ptlogin2.qq.com/ptqrshow?appid=549000912&e=2&l=M&s=3&d=72&v=4&t=${Math.random()}&daid=5&pt_3rd_aid=0`;
      const resp = await fetch(qrUrl, { signal: AbortSignal.timeout(12000) });
      if (!resp.ok) return res.status(502).json({ error: `获取二维码失败: HTTP ${resp.status}` });
      const cookies = parseSetCookieMap(resp.headers);
      if (!cookies.qrsig) return res.status(502).json({ error: '未获取到 qrsig' });
      const buf = Buffer.from(await resp.arrayBuffer());
      const qrId = crypto.randomBytes(12).toString('hex');
      qzoneQrSessions.set(qrId, { qrsig: cookies.qrsig, createdAt: now });
      return res.status(200).json({
        ok: true,
        qrId,
        image: `data:image/png;base64,${buf.toString('base64')}`,
      });
    } catch (error) {
      return res.status(502).json({ error: `获取二维码失败: ${error.message}` });
    }
  }

  if (action === 'qzone-qr-check') {
    const qrId = String(body.qrId || '').trim();
    const session = qzoneQrSessions.get(qrId);
    if (!session) return res.status(404).json({ ok: false, status: 'expired', message: '二维码会话不存在或已过期' });
    try {
      const ptqrtoken = calcPtqrToken(session.qrsig);
      const url = 'https://ssl.ptlogin2.qq.com/ptqrlogin'
        + '?u1=https%3A%2F%2Fqzs.qq.com%2Fqzone%2Fv5%2Floginsucc.html%3Fpara%3Dizone'
        + `&ptqrtoken=${ptqrtoken}&ptredirect=0&h=1&t=1&g=1&from_ui=1&ptlang=2052&action=0-0-${Date.now()}`
        + '&js_ver=20032614&js_type=1&login_sig=&pt_uistyle=40&aid=549000912&daid=5&';
      const resp = await fetch(url, {
        headers: { Cookie: `qrsig=${session.qrsig}`, 'User-Agent': 'Mozilla/5.0' },
        signal: AbortSignal.timeout(12000),
      });
      const text = await resp.text();
      if (text.includes('二维码未失效')) return res.status(200).json({ ok: true, status: 'waiting', message: '等待手机 QQ 扫码...' });
      if (text.includes('二维码认证中')) return res.status(200).json({ ok: true, status: 'confirming', message: '已扫码，请在手机 QQ 上确认登录' });
      if (text.includes('二维码已失效')) {
        qzoneQrSessions.delete(qrId);
        return res.status(200).json({ ok: true, status: 'expired', message: '二维码已失效，请重新获取' });
      }
      if (text.includes('登录成功')) {
        qzoneQrSessions.delete(qrId);
        const loginCookies = parseSetCookieMap(resp.headers);
        const sigMatch = /ptsigx=(.*?)&/.exec(text);
        if (!sigMatch || !loginCookies.uin) {
          return res.status(502).json({ ok: false, status: 'error', message: '登录成功但未解析到 ptsigx' });
        }
        const checkUrl = 'https://ptlogin2.qzone.qq.com/check_sig'
          + `?pttype=1&uin=${encodeURIComponent(loginCookies.uin)}`
          + `&service=ptqrlogin&nodirect=0&ptsigx=${encodeURIComponent(sigMatch[1])}`
          + '&s_url=https%3A%2F%2Fqzs.qq.com%2Fqzone%2Fv5%2Floginsucc.html%3Fpara%3Dizone'
          + '&f_url=&ptlang=2052&ptredirect=100&aid=549000912&daid=5&j_later=0'
          + '&low_login_hour=0&regmaster=0&pt_login_type=3&pt_aid=0&pt_aaid=16&pt_light=0&pt_3rd_aid=0';
        const cookieHeader = Object.entries(loginCookies).map(([k, v]) => `${k}=${v}`).join('; ');
        const sigResp = await fetch(checkUrl, {
          headers: { Cookie: cookieHeader, 'User-Agent': 'Mozilla/5.0' },
          redirect: 'manual',
          signal: AbortSignal.timeout(12000),
        });
        const finalCookies = { ...loginCookies, ...parseSetCookieMap(sigResp.headers) };
        fs.mkdirSync(path.dirname(QZONE_COOKIE_PATH), { recursive: true });
        fs.writeFileSync(QZONE_COOKIE_PATH, JSON.stringify(finalCookies, null, 2) + '\n', { mode: 0o600 });
        return res.status(200).json({
          ok: true,
          status: 'success',
          uin: String(finalCookies.uin || '').replace(/^o0*/, ''),
          message: 'QQ 登录成功，Cookie 已保存至 ECS',
        });
      }
      qzoneQrSessions.delete(qrId);
      return res.status(200).json({ ok: true, status: 'error', message: '扫码已取消或返回未知状态' });
    } catch (error) {
      return res.status(502).json({ ok: false, status: 'error', message: error.message });
    }
  }

  if (action === 'qzone-sync') {
    const scriptPath = path.resolve(process.cwd(), 'scripts', 'ecs-sync-qzone.mjs');
    if (!fs.existsSync(scriptPath)) {
      return res.status(500).json({ error: '同步脚本未部署' });
    }
    try {
      const output = await new Promise((resolve, reject) => {
        execFile(process.execPath, ['--no-warnings', scriptPath, '--push-static'], { timeout: 45_000, env: process.env }, (err, stdout, stderr) => {
          if (err) reject(new Error(String(stderr || stdout || err.message).trim()));
          else resolve((stdout || '同步完成').trim());
        });
      });
      publishEvent('dynamic', { op: 'sync', source: 'qzone' });
      return res.status(200).json({ ok: true, output });
    } catch (error) {
      return res.status(500).json({ error: error.message });
    }
  }

  // ── 管理员一键清理过期数据 ──
  try {
    const db = getDatabase();
    const now = Date.now();
    const sevenDaysMs = 7 * 86_400_000;
    const removed = {};
    const pSnap = await db.ref('presence').once('value');
    const presence = pSnap.val();
    if (presence && typeof presence === 'object') {
      const kept = {};
      let pruned = 0;
      for (const [k, v] of Object.entries(presence)) {
        if (v && typeof v === 'object' && typeof v.lastSeen === 'number' && (now - v.lastSeen) <= sevenDaysMs) {
          kept[k] = v;
        } else {
          pruned += 1;
        }
      }
      if (pruned > 0) {
        await db.ref('presence').set(kept);
        removed.presence = pruned;
      }
    }
    for (const root of ['rooms', 'remote-desktop', 'signaling', 'quark_email_challenges']) {
      const snap = await db.ref(root).once('value');
      if (snap.exists()) {
        await db.ref(root).remove();
        removed[root] = true;
      }
    }
    return res.status(200).json({ ok: true, removed });
  } catch (error) {
    console.error('admin cleanup error:', error);
    return res.status(500).json({ error: 'Cleanup failed' });
  }
}
