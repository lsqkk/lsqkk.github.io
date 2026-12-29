// /api/db.js - minimal Firebase RTDB proxy (read-only for now)
import { getDatabase } from './_firebase-admin.js';
import { resolveOrigin } from './_cors.js';
import { isAdminRequest } from './admin.js';
import managedChat from './_chat-room.js';
import { createOjHandler } from './_quark-oj.js';

const onlineWindowMs = 15 * 60 * 1000;
const quarkOj = createOjHandler();
const readCache = new Map();
const MAX_CACHE_ENTRIES = 500;

function getCacheTtlMs(path, view) {
  if (path === 'user_activity' && view === 'count') return 300_000;
  if (path === 'presence' && view === 'online') return 10_000;
  if (path === 'user_badges' || path === 'site_notices' || path === 'site_config') return 30_000;
  return 3_000;
}

function readFromCache(key) {
  const entry = readCache.get(key);
  if (!entry) return null;
  if (entry.expiresAt <= Date.now()) {
    readCache.delete(key);
    return null;
  }
  return entry;
}

function writeToCache(key, data, ttlMs) {
  if (readCache.size >= MAX_CACHE_ENTRIES) {
    const oldest = readCache.keys().next().value;
    if (oldest !== undefined) readCache.delete(oldest);
  }
  readCache.set(key, { data, expiresAt: Date.now() + ttlMs });
}

function invalidateCacheForPath(path) {
  const clean = String(path || '').replace(/^\/+/, '');
  const root = clean.split('/')[0];
  if (!root) return;
  for (const key of readCache.keys()) {
    if (key.startsWith(`${root}|`) || key.startsWith(`${root}/`)) {
      readCache.delete(key);
    }
  }
}

function isAllowedOrigin(req) {
  const requestOrigin = resolveOrigin(req, ['localhost:8000', 'lsqkk.github.io']);
  return requestOrigin;
}
function isAllowedPath(path) {
  const allowedRoots = [
    'presence',
    'user_activity',
    'chatrooms/lsqkk-lyb',
    'dynamic_posts',
    'post_annotations',
    'oj-discussions',
    'qb_users',
    'qb_email_index',
    'pic_upload_limits',
    'user_space_likes',
    'xjtu360',
    'rooms',
    'user_badges',
    'user_space_stickies',
    'site_notices',
    'site_config'
  ];
  const clean = String(path || '').replace(/^\/+/, '');
  if (!clean) return false;
  return allowedRoots.some((root) => clean === root || clean.startsWith(`${root}/`));
}

function redactUserRecord(record, includeEmail = false) {
  if (!record || typeof record !== 'object' || Array.isArray(record)) return record;
  const { passwordHash, salt, email, ...safe } = record;
  if (includeEmail && email !== undefined) safe.email = email;
  return safe;
}

function redactDbRead(path, data) {
  if (!data || typeof data !== 'object') return data;
  const clean = String(path || '').replace(/^\/+/, '').replace(/\/+$/, '');
  if (clean === 'qb_users') {
    const out = {};
    for (const [k, v] of Object.entries(data)) {
      out[k] = redactUserRecord(v, false);
    }
    return out;
  }
  if (/^qb_users\/[^/]+$/.test(clean)) {
    return redactUserRecord(data, true);
  }
  return data;
}

function applyQuery(ref, query) {
  let chain = ref;
  if (query.orderByChild) {
    chain = chain.orderByChild(String(query.orderByChild));
  }
  if (typeof query.startAt !== 'undefined') {
    chain = chain.startAt(query.startAt);
  }
  if (typeof query.endAt !== 'undefined') {
    chain = chain.endAt(query.endAt);
  }
  if (typeof query.equalTo !== 'undefined') {
    chain = chain.equalTo(query.equalTo);
  }
  if (query.limitToLast) {
    chain = chain.limitToLast(Number(query.limitToLast));
  }
  if (query.limitToFirst) {
    chain = chain.limitToFirst(Number(query.limitToFirst));
  }
  return chain;
}

export default async function handler(req, res) {
  if (req.query?.view === 'quark-oj') {
    try {
      return await quarkOj(req, res);
    } catch (error) {
      console.error('Unable to start QuarkOJ:', error.code || error.name);
      return res.status(503).json({ error: 'QuarkOJ 账号服务暂不可用，请稍后重试。' });
    }
  }
  if (req.query?.view === 'chat-room' || (req.method === 'GET' && process.env.CRON_SECRET &&
      req.headers.authorization === 'Bearer ' + process.env.CRON_SECRET)) return managedChat(req, res);
  const requestOrigin = isAllowedOrigin(req);
  const path = String(req.query?.path || req.body?.path || '').trim();
  const view = req.query?.view;
  const countView = req.method === 'GET' && path === 'user_activity' && view === 'count';
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization, X-Admin-Token');
  res.setHeader('Cache-Control', 'no-store');
  if (countView) {
    res.setHeader('Access-Control-Allow-Origin', '*');
  } else if (requestOrigin) {
    res.setHeader('Access-Control-Allow-Origin', requestOrigin);
  }

  if (req.method === 'OPTIONS') {
    return res.status(200).end();
  }

  if (!requestOrigin && !countView) {
    return res.status(403).json({ error: 'Forbidden' });
  }

  if (!path || !isAllowedPath(path)) {
    return res.status(400).json({ error: 'Invalid path' });
  }

  try {
    const db = getDatabase();

    if (req.method === 'GET') {
      const ttlMs = getCacheTtlMs(path, view);
      const cacheKey = `${path}|${view || ''}|${req.query?.orderByChild || ''}|${req.query?.startAt ?? ''}|${req.query?.endAt ?? ''}|${req.query?.equalTo ?? ''}|${req.query?.limitToLast || ''}|${req.query?.limitToFirst || ''}`;
      const cached = readFromCache(cacheKey);
      if (cached) {
        if (countView) {
          res.setHeader('Cache-Control', 'public, max-age=60, s-maxage=300');
        } else {
          res.setHeader('Cache-Control', `public, max-age=${Math.max(1, Math.floor(ttlMs / 1000))}`);
        }
        res.setHeader('X-Cache', 'HIT');
        return res.status(200).json({ ok: true, data: cached.data });
      }

      const ref = db.ref(path);
      if (countView) {
        const snap = await ref.once('value');
        let count = 0;
        snap.forEach((user) => {
          const nickname = user.child('profile/nickname').val();
          const login = user.child('profile/login').val();
          if ((typeof nickname === 'string' && nickname.trim())
              || (typeof login === 'string' && login.trim())) {
            count++;
          }
        });
        writeToCache(cacheKey, count, ttlMs);
        res.setHeader('Cache-Control', 'public, max-age=60, s-maxage=300');
        res.setHeader('X-Cache', 'MISS');
        return res.status(200).json({ ok: true, data: count });
      }

      if (path === 'presence' && view === 'online') {
        const snap = await ref.orderByChild('lastSeen')
          .startAt(Date.now() - onlineWindowMs)
          .endAt(Number.MAX_SAFE_INTEGER)
          .once('value');
        const data = snap.val();
        writeToCache(cacheKey, data, ttlMs);
        res.setHeader('Cache-Control', `public, max-age=${Math.max(1, Math.floor(ttlMs / 1000))}`);
        res.setHeader('X-Cache', 'MISS');
        return res.status(200).json({ ok: true, data });
      }

      const query = {
        orderByChild: req.query?.orderByChild,
        startAt: req.query?.startAt,
        endAt: req.query?.endAt,
        equalTo: req.query?.equalTo,
        limitToLast: req.query?.limitToLast,
        limitToFirst: req.query?.limitToFirst
      };
      const snap = await applyQuery(ref, query).once('value');
      const rawData = snap.exists() ? snap.val() : null;
      const data = redactDbRead(path, rawData);
      writeToCache(cacheKey, data, ttlMs);
      res.setHeader('Cache-Control', `public, max-age=${Math.max(1, Math.floor(ttlMs / 1000))}`);
      res.setHeader('X-Cache', 'MISS');
      return res.status(200).json({ ok: true, data });
    }

    if (req.method !== 'POST') {
      return res.status(405).json({ error: 'Method not allowed' });
    }

    const cleanPath = String(path || '').replace(/^\/+/, '');
    const isAdminOnlyRoot = ['user_badges', 'site_notices', 'site_config'].some(
      (root) => cleanPath === root || cleanPath.startsWith(`${root}/`)
    );
    if (isAdminOnlyRoot && !isAdminRequest(req)) {
      return res.status(401).json({ error: 'Admin authorization required' });
    }

    const op = String(req.body?.op || '').trim();
    const value = req.body?.value;
    const ref = db.ref(path);

    if (op === 'set') {
      await ref.set(value);
      invalidateCacheForPath(path);
      return res.status(200).json({ ok: true });
    }
    if (op === 'update') {
      await ref.update(value || {});
      invalidateCacheForPath(path);
      return res.status(200).json({ ok: true });
    }
    if (op === 'remove') {
      await ref.remove();
      invalidateCacheForPath(path);
      return res.status(200).json({ ok: true });
    }
    if (op === 'push') {
      const child = ref.push();
      await child.set(value);
      invalidateCacheForPath(path);
      return res.status(200).json({ ok: true, key: child.key });
    }

    return res.status(400).json({ error: 'Invalid op' });
  } catch (error) {
    console.error('db proxy error:', error);
    return res.status(500).json({ error: 'Internal error' });
  }
}
