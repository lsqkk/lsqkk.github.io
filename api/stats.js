// /api/stats.js - Self-hosted PV/UV counter with one-time Busuanzi seeding
import crypto from 'node:crypto';
import { resolveOrigin } from './_cors.js';
import { requestIp } from './_daily-quota.js';
import { getDatabase } from './_firebase-admin.js';

const SITE_ORIGIN = 'https://lsqkk.github.io';
const BOT_UA_RE = /bot|spider|crawl|slurp|bingpreview|lighthouse|headlesschrome|curl\/|wget\/|python-requests|go-http-client/i;
const BUSUANZI_TIMEOUT_MS = 2800;

function normalizePath(rawPath) {
  let p = String(rawPath || '/').split('?')[0].split('#')[0].trim();
  if (!p.startsWith('/')) p = `/${p}`;
  p = p.replace(/\/{2,}/g, '/');
  if (p.length > 200) p = p.slice(0, 200);
  // Keep root as '/', normalize trailing '/index.html'
  p = p.replace(/\/index\.html$/i, '/');
  if (p !== '/' && p.endsWith('/')) p = p.slice(0, -1);
  return p || '/';
}

function pathKey(normalizedPath) {
  return crypto.createHash('sha1').update(normalizedPath).digest('hex').slice(0, 16);
}

function dayKey() {
  return new Date(Date.now() + 8 * 3600_000).toISOString().slice(0, 10);
}

function visitorHash(req, bodyVid) {
  const ip = requestIp(req) || String(req.headers['x-real-ip'] || req.socket?.remoteAddress || '');
  const vid = String(bodyVid || '').trim().slice(0, 64);
  const raw = vid || `${ip}|${String(req.headers['user-agent'] || '').slice(0, 120)}`;
  if (!raw) return '';
  return crypto.createHash('sha256').update(`qstat:${raw}`).digest('hex').slice(0, 16);
}

async function fetchBusuanziSeed(normalizedPath) {
  const referer = `${SITE_ORIGIN}${normalizedPath === '/' ? '/' : normalizedPath}`;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), BUSUANZI_TIMEOUT_MS);
  try {
    const resp = await fetch('https://busuanzi.ibruce.info/busuanzi?jsonpCallback=QuarkSeedCb', {
      headers: {
        Referer: referer,
        'User-Agent': 'Mozilla/5.0 (compatible; QuarkStatsSeed/1.0)',
      },
      signal: controller.signal,
    });
    if (!resp.ok) return null;
    const text = await resp.text();
    const match = text.match(/QuarkSeedCb\((\{[\s\S]*?\})\)/);
    if (!match) return null;
    const data = JSON.parse(match[1]);
    return {
      site_pv: Number.isFinite(Number(data.site_pv)) ? Math.max(0, Math.floor(Number(data.site_pv))) : null,
      site_uv: Number.isFinite(Number(data.site_uv)) ? Math.max(0, Math.floor(Number(data.site_uv))) : null,
      page_pv: Number.isFinite(Number(data.page_pv)) ? Math.max(0, Math.floor(Number(data.page_pv))) : null,
    };
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

export default async function handler(req, res) {
  const origin = resolveOrigin(req);
  res.setHeader('Vary', 'Origin');
  res.setHeader('Access-Control-Allow-Origin', origin || '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
  res.setHeader('Cache-Control', 'no-store');

  if (req.method === 'OPTIONS') return res.status(204).end();
  if (req.method !== 'GET' && req.method !== 'POST') {
    return res.status(405).json({ error: 'Method not allowed' });
  }

  let body = {};
  if (req.method === 'POST') {
    try {
      body = typeof req.body === 'string' ? (req.body ? JSON.parse(req.body) : {}) : (req.body || {});
    } catch {
      body = {};
    }
  }

  const normalizedPath = normalizePath(req.method === 'POST' ? body.path : req.query?.path);
  const key = pathKey(normalizedPath);
  const ua = String(req.headers['user-agent'] || '');
  const isBot = BOT_UA_RE.test(ua);
  const shouldHit = req.method === 'POST' && !isBot && body.hit !== false;

  try {
    const db = getDatabase();
    const totalsRef = db.ref('site_stats/totals');
    const pageRef = db.ref(`site_stats/pages/${key}`);

    const [totalsSnap, pageSnap] = await Promise.all([
      totalsRef.once('value'),
      pageRef.once('value'),
    ]);

    let totals = totalsSnap.val();
    let page = pageSnap.val();
    let busuanziSeed = null;

    // One-time lazy seed from Busuanzi if totals or this specific page has no record yet
    if (!totals || !Number.isFinite(Number(totals.site_pv)) || !page || !Number.isFinite(Number(page.pv))) {
      busuanziSeed = await fetchBusuanziSeed(normalizedPath);
    }

    if (!totals || !Number.isFinite(Number(totals.site_pv))) {
      totals = {
        site_pv: busuanziSeed?.site_pv ?? 0,
        site_uv: busuanziSeed?.site_uv ?? 0,
        seededFrom: busuanziSeed?.site_pv != null ? 'busuanzi' : 'fresh',
        seededAt: Date.now(),
        updatedAt: Date.now(),
      };
      await totalsRef.set(totals);
    }

    if (!page || !Number.isFinite(Number(page.pv))) {
      page = {
        path: normalizedPath,
        pv: busuanziSeed?.page_pv ?? 0,
        seededFrom: busuanziSeed?.page_pv != null ? 'busuanzi' : 'fresh',
        seededAt: Date.now(),
        updatedAt: Date.now(),
      };
      await pageRef.set(page);
    }

    let isNewUvToday = false;
    if (shouldHit) {
      const now = Date.now();
      totals.site_pv = (Number(totals.site_pv) || 0) + 1;
      page.pv = (Number(page.pv) || 0) + 1;
      totals.updatedAt = now;
      page.updatedAt = now;

      const vHash = visitorHash(req, body.vid);
      if (vHash) {
        const uvRef = db.ref(`site_stats/uv_seen/${dayKey()}/${vHash}`);
        const uvSnap = await uvRef.once('value');
        if (!uvSnap.val()) {
          isNewUvToday = true;
          totals.site_uv = (Number(totals.site_uv) || 0) + 1;
          await uvRef.set(now);
        }
      }

      await Promise.all([
        totalsRef.set(totals),
        pageRef.set(page),
      ]);
    }

    return res.status(200).json({
      ok: true,
      source: 'server',
      path: normalizedPath,
      site_pv: Number(totals.site_pv) || 0,
      site_uv: Number(totals.site_uv) || 0,
      page_pv: Number(page.pv) || 0,
      seededFrom: totals.seededFrom || 'server',
      hit: shouldHit,
      newUv: isNewUvToday,
    });
  } catch (error) {
    console.error('[api/stats] error:', error);
    return res.status(500).json({ ok: false, error: 'Stats unavailable' });
  }
}
