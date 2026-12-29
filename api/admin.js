// /api/admin.js - 管理员会话管理（合并 admin-auth + admin-verify）
// POST ?action=auth   → 密码验证，生成 session token
// POST ?action=verify → 验证 session token
import crypto from 'node:crypto';
import { allowOrigin, SITE_ORIGINS } from './_cors.js';
import { requestIp } from './_daily-quota.js';
import { getDatabase } from './_firebase-admin.js';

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
  res.setHeader('Access-Control-Allow-Methods', 'POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization, X-Admin-Token');

  if (req.method === 'OPTIONS') return res.status(200).end();
  if (req.method !== 'POST') return res.status(405).json({ error: 'Method not allowed' });

  const action = req.query?.action;
  if (!action || !['auth', 'verify', 'stats', 'cleanup'].includes(action)) {
    return res.status(400).json({ error: 'Invalid action. Use ?action=auth, verify, stats, or cleanup' });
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

  // ── Token 验证 ──
  const authHeader = String(req.headers.authorization || '');
  const bearer = authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : '';
  const token = bearer || body?.token || String(req.headers['x-admin-token'] || '').trim();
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
