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
    'analytics', 'r2-list', 'r2-delete',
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

  // ── 访问分析（近 7 天 PV/UV 与热门页面 Top 10） ──
  if (action === 'analytics') {
    try {
      const db = getDatabase();
      const snap = await db.ref('user_activity').once('value');
      const users = snap.val() || {};
      const days = [];
      const dayMap = new Map();
      const nowSh = new Date(Date.now() + 8 * 3600_000);
      for (let i = 6; i >= 0; i -= 1) {
        const d = new Date(nowSh.getTime() - i * 86_400_000).toISOString().slice(0, 10);
        const entry = { date: d, pv: 0, uvSet: new Set() };
        days.push(entry);
        dayMap.set(d, entry);
      }
      const pageCounts = new Map();
      const hourly = Array.from({ length: 24 }, (_, hour) => ({ hour, pv: 0 }));
      for (const [uid, info] of Object.entries(users)) {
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
          }
          if (ev.path && bucket) {
            const p = String(ev.path).split('?')[0].slice(0, 80);
            pageCounts.set(p, (pageCounts.get(p) || 0) + 1);
          }
        }
      }
      const series = days.map((d) => ({ date: d.date, pv: d.pv, uv: d.uvSet.size }));
      const topPages = Array.from(pageCounts.entries())
        .sort((a, b) => b[1] - a[1])
        .slice(0, 10)
        .map(([page, count]) => ({ page, count }));
      const [lybSnap, noticeSnap, dynSnap] = await Promise.all([
        db.ref('chatrooms/lsqkk-lyb/messages').once('value').catch(() => null),
        db.ref('site_notices').once('value').catch(() => null),
        db.ref('cms_dynamics').once('value').catch(() => null),
      ]);
      const counts = {
        lyb: Object.keys(lybSnap?.val() || {}).length,
        notices: Object.keys(noticeSnap?.val() || {}).length,
        dynamics: Object.keys(dynSnap?.val() || {}).length,
      };
      return res.status(200).json({ ok: true, series, hourly, topPages, counts });
    } catch (error) {
      console.error('admin analytics error:', error);
      return res.status(500).json({ error: 'Analytics failed' });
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
