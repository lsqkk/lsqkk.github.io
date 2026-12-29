// /api/updates.js - Cached GitHub commit feed formatted to match assets/data/log.json schema
import { resolveOrigin } from './_cors.js';

const REPO = 'lsqkk/lsqkk.github.io';
const CACHE_TTL_MS = 15 * 60 * 1000;
let cache = { expiresAt: 0, sections: [] };

function classifyCommit(message) {
  const m = String(message || '').trim();
  if (/^(fix|bug|修复|修补)/i.test(m)) return '修复';
  if (/^(feat|add|新增|上线|加入|重构|优化|完善|harden|migrate)/i.test(m)) return '更新';
  if (/^(docs|readme|文档)/i.test(m)) return '文档';
  if (/^(style|ui|css|样式)/i.test(m)) return '优化';
  return '更新';
}

function groupByDate(commits) {
  const map = new Map();
  for (const item of commits) {
    const rawDate = item?.commit?.author?.date || item?.commit?.committer?.date;
    if (!rawDate) continue;
    // Convert to Asia/Shanghai YYYY-MM-DD
    const dt = new Date(Date.parse(rawDate) + 8 * 3600_000);
    const dateStr = dt.toISOString().slice(0, 10);
    const fullMsg = String(item?.commit?.message || '').split('\n')[0].trim();
    if (!fullMsg || /^merge /i.test(fullMsg)) continue;
    const sha = String(item?.sha || '').slice(0, 6);
    const entry = { type: classifyCommit(fullMsg), description: fullMsg.slice(0, 140), commit: sha };
    if (!map.has(dateStr)) map.set(dateStr, []);
    map.get(dateStr).push(entry);
  }
  return Array.from(map.entries())
    .sort((a, b) => b[0].localeCompare(a[0]))
    .map(([date, entries]) => ({ date, entries }));
}

export default async function handler(req, res) {
  const origin = resolveOrigin(req);
  res.setHeader('Vary', 'Origin');
  res.setHeader('Access-Control-Allow-Origin', origin || '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
  if (req.method === 'OPTIONS') return res.status(204).end();
  if (req.method !== 'GET') return res.status(405).json({ error: 'Method not allowed' });

  const now = Date.now();
  if (cache.expiresAt > now && cache.sections.length) {
    res.setHeader('Cache-Control', 'public, max-age=300');
    res.setHeader('X-Cache', 'HIT');
    return res.status(200).json({ ok: true, sections: cache.sections });
  }

  try {
    const headers = {
      Accept: 'application/vnd.github+json',
      'User-Agent': 'Quark-Blog-API',
    };
    const token = String(process.env.GITHUB_API_KEY || '').trim();
    if (token) headers.Authorization = `Bearer ${token}`;
    const resp = await fetch(`https://api.github.com/repos/${REPO}/commits?per_page=30`, {
      headers,
      signal: AbortSignal.timeout(10000),
    });
    if (!resp.ok) {
      return res.status(502).json({ ok: false, error: `GitHub HTTP ${resp.status}`, sections: cache.sections });
    }
    const commits = await resp.json();
    const sections = Array.isArray(commits) ? groupByDate(commits) : [];
    cache = { expiresAt: now + CACHE_TTL_MS, sections };
    res.setHeader('Cache-Control', 'public, max-age=300');
    res.setHeader('X-Cache', 'MISS');
    return res.status(200).json({ ok: true, sections });
  } catch (error) {
    return res.status(502).json({ ok: false, error: 'GitHub unreachable', sections: cache.sections });
  }
}
