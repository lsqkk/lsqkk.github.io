#!/usr/bin/env node
/**
 * ECS Qzone sync & optional GitHub static push helper.
 * Usage:
 *   node --no-warnings --env-file-if-exists=.env scripts/ecs-sync-qzone.mjs [--push-static]
 */
import fs from 'node:fs';
import { getSqliteDatabase } from '../api/_sqlite-rtdb.js';

const COOKIE_PATH = process.env.QZONE_COOKIE_PATH || '/srv/services/quark-api-proxy/data/qzone-cookie.json';
const PUSH_STATIC = process.argv.includes('--push-static');
const REPO = 'lsqkk/lsqkk.github.io';

function calcGtk(skey) {
  let hash = 5381;
  for (let i = 0; i < skey.length; i += 1) {
    hash += (hash << 5) + skey.charCodeAt(i);
  }
  return hash & 0x7fffffff;
}

function parseJsonOrJsonp(rawText) {
  const text = String(rawText || '').trim();
  if (!text) return {};
  if (text.startsWith('{') || text.startsWith('[')) return JSON.parse(text);
  const start = text.indexOf('(');
  const end = text.lastIndexOf(')');
  if (start !== -1 && end > start) {
    return JSON.parse(text.slice(start + 1, end));
  }
  throw new Error(`无法解析 Qzone 响应: ${text.slice(0, 80)}`);
}

function toShanghaiDate(tsMs) {
  return new Date(tsMs + 8 * 3600_000).toISOString().slice(0, 10);
}

function extractTitle(content, dateStr) {
  const firstLine = String(content || '')
    .split(/\r?\n/)[0]
    .replace(/@\{uin:\d+,nick:([^,}]+)(?:,who:\d+)?\}/g, '@$1')
    .replace(/\[em\]e\d+\[\/em\]/g, '')
    .trim();
  if (!firstLine) return `动态 ${dateStr}`;
  return firstLine.length > 28 ? `${firstLine.slice(0, 28)}…` : firstLine;
}

async function fetchRecentMoments(cookieObj) {
  const uin = String(cookieObj.uin || '').replace(/^o0*/, '');
  const pSkey = String(cookieObj.p_skey || cookieObj.skey || '');
  if (!uin || !pSkey) {
    throw new Error('Cookie 缺少 uin 或 p_skey，请重新扫码登录');
  }
  const gtk = calcGtk(pSkey);
  const cookieHeader = Object.entries(cookieObj).map(([k, v]) => `${k}=${v}`).join('; ');
  const url = `https://user.qzone.qq.com/proxy/domain/taotao.qq.com/cgi-bin/emotion_cgi_msglist_v6?uin=${encodeURIComponent(uin)}&ftype=0&sort=0&pos=0&num=20&replynum=0&g_tk=${gtk}&format=jsonp`;
  const resp = await fetch(url, {
    headers: { Cookie: cookieHeader, 'User-Agent': 'Mozilla/5.0' },
    signal: AbortSignal.timeout(15000),
  });
  // Persist refreshed Set-Cookie values back to cookie file to extend session lifetime
  const setCookies = typeof resp.headers.getSetCookie === 'function' ? resp.headers.getSetCookie() : [];
  if (setCookies.length) {
    let changed = false;
    for (const raw of setCookies) {
      const pair = String(raw || '').split(';')[0];
      const idx = pair.indexOf('=');
      if (idx > 0) {
        const k = pair.slice(0, idx).trim();
        const v = pair.slice(idx + 1).trim();
        if (k && v && cookieObj[k] !== v) {
          cookieObj[k] = v;
          changed = true;
        }
      }
    }
    if (changed) {
      fs.writeFileSync(COOKIE_PATH, JSON.stringify(cookieObj, null, 2) + '\n', { mode: 0o600 });
      console.log('[qzone-sync] 已自动更新并持久化续期 Cookie');
    }
  }
  if (!resp.ok) throw new Error(`Qzone HTTP ${resp.status}`);
  const text = await resp.text();
  const data = parseJsonOrJsonp(text);
  if (data.code && data.code !== 0) {
    throw new Error(`Qzone 返回异常 code=${data.code} (${data.message || '登录态可能已过期'})`);
  }
  return Array.isArray(data.msglist) ? data.msglist : [];
}

function normalizeDynamicText(item) {
  const t = String(item?.title || '').trim();
  const c = String(item?.content || '').trim();
  const isGeneric = !t || t === '今日更新' || /^动态\s+\d{4}-\d{2}-\d{2}$/.test(t);
  let full = '';
  if (isGeneric) full = c;
  else if (!c) full = t;
  else if (c.startsWith(t.replace(/[…\.]+$/, ''))) full = c;
  else full = `${t}\n${c}`;
  return full.replace(/\s+/g, ' ').trim();
}

function firstImageKey(item) {
  if (!Array.isArray(item?.images) || !item.images.length) return '';
  return String(item.images[0] || '').split('&phash=')[0].trim();
}

async function pushDtJsonToGitHub(entries) {
  const token = String(process.env.GITHUB_API_KEY || '').trim();
  if (!token) throw new Error('缺少 GITHUB_API_KEY，无法自动推送');
  const filePath = 'assets/data/dt.json';
  const apiUrl = `https://api.github.com/repos/${REPO}/contents/${filePath}`;
  const headers = {
    Authorization: `Bearer ${token}`,
    Accept: 'application/vnd.github+json',
    'User-Agent': 'quark-ecs-qzone-sync',
    'Content-Type': 'application/json',
  };
  const getResp = await fetch(apiUrl, { headers, signal: AbortSignal.timeout(10000) });
  if (!getResp.ok) throw new Error(`获取 dt.json 失败: HTTP ${getResp.status}`);
  const meta = await getResp.json();
  const current = JSON.parse(Buffer.from(meta.content, 'base64').toString('utf8'));
  const list = Array.isArray(current) ? [...current] : [];
  const existingIds = new Set(list.map((x) => String(x?.id || '')));
  const existingTextKeys = new Set(
    list
      .map((x) => {
        const d = String(x?.date || '').slice(0, 10);
        const norm = normalizeDynamicText(x);
        return d && norm ? `${d}|${norm}` : '';
      })
      .filter(Boolean)
  );
  const existingImgKeys = new Set(
    list
      .map((x) => {
        const d = String(x?.date || '').slice(0, 10);
        const img = firstImageKey(x);
        return d && img ? `${d}|${img}` : '';
      })
      .filter(Boolean)
  );
  let added = 0;
  for (const item of entries) {
    const id = String(item?.id || '');
    const d = String(item?.date || '').slice(0, 10);
    const textKey = d && normalizeDynamicText(item) ? `${d}|${normalizeDynamicText(item)}` : '';
    const imgKey = d && firstImageKey(item) ? `${d}|${firstImageKey(item)}` : '';
    if (existingIds.has(id) || (textKey && existingTextKeys.has(textKey)) || (imgKey && existingImgKeys.has(imgKey))) continue;
    list.unshift({
      id: item.id,
      title: item.title,
      date: item.date,
      content: item.content,
      images: item.images || [],
    });
    existingIds.add(id);
    if (textKey) existingTextKeys.add(textKey);
    if (imgKey) existingImgKeys.add(imgKey);
    added += 1;
  }
  if (!added) {
    console.log('[qzone-sync] dt.json 已是最新，无需提交');
    return 0;
  }
  list.sort((a, b) => String(b.date || '').localeCompare(String(a.date || '')));
  const putResp = await fetch(apiUrl, {
    method: 'PUT',
    headers,
    body: JSON.stringify({
      message: `chore: auto-sync ${added} qzone moments from ECS`,
      content: Buffer.from(JSON.stringify(list, null, 2) + '\n').toString('base64'),
      sha: meta.sha,
    }),
    signal: AbortSignal.timeout(15000),
  });
  if (!putResp.ok) throw new Error(`推送 dt.json 失败: HTTP ${putResp.status}`);
  console.log(`[qzone-sync] 已自动提交并推送 ${added} 条动态至 GitHub`);
  return added;
}

async function main() {
  if (!fs.existsSync(COOKIE_PATH)) {
    console.error(`[qzone-sync] 未找到 Cookie 文件: ${COOKIE_PATH}`);
    process.exit(1);
  }
  const cookieObj = JSON.parse(fs.readFileSync(COOKIE_PATH, 'utf8'));
  const msglist = await fetchRecentMoments(cookieObj);
  const db = getSqliteDatabase();
  const ref = db.ref('cms_dynamics');
  const existing = (await ref.once('value')).val() || {};
  const addedEntries = [];
  for (const m of msglist) {
    const tid = String(m.tid || '');
    if (!tid) continue;
    const id = `qq_${tid}`;
    const ts = Number(m.created_time || 0) * 1000 || Date.now();
    const date = toShanghaiDate(ts);
    const content = String(m.content || '').trim();
    const images = Array.isArray(m.pic)
      ? m.pic.map((p) => p.url2 || p.url1 || p.smallurl).filter(Boolean).slice(0, 9)
      : [];
    const entry = {
      id,
      title: extractTitle(content, date),
      date,
      content,
      images,
      source: 'qzone',
      ts,
      updatedAt: Date.now(),
    };
    if (!existing[id]) {
      await ref.child(id).set(entry);
      addedEntries.push(entry);
    }
  }
  console.log(`[qzone-sync] 拉取 ${msglist.length} 条，新增入库 ${addedEntries.length} 条`);
  if (PUSH_STATIC && addedEntries.length) {
    await pushDtJsonToGitHub(addedEntries);
  }
  db.close();
}

main().catch((err) => {
  console.error('[qzone-sync] 失败:', err.message);
  process.exit(1);
});
