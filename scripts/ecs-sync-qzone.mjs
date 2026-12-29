#!/usr/bin/env node
/**
 * ECS Qzone sync & optional GitHub static push helper.
 * Usage:
 *   node scripts/ecs-sync-qzone.mjs [--push-static]
 *
 * Requires:
 *   - Cookie file at QZONE_COOKIE_PATH (default: /srv/services/quark-api-proxy/data/qzone-cookie.json)
 *     Exported via existing `quark/qqexport/` login flow.
 *   - Writes new moments directly into SQLite `dynamic_posts` (WAL safe).
 *   - With --push-static, uses GITHUB_API_KEY to commit updated assets/data/dt.json via GitHub API.
 */
import fs from 'node:fs';
import path from 'node:path';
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

async function fetchRecentMoments(cookieObj) {
  const uin = String(cookieObj.uin || '').replace(/^o0*/, '');
  const pSkey = String(cookieObj.p_skey || cookieObj.skey || '');
  if (!uin || !pSkey) {
    throw new Error('Cookie 缺少 uin 或 p_skey，请重新登录导出');
  }
  const gtk = calcGtk(pSkey);
  const cookieHeader = Object.entries(cookieObj).map(([k, v]) => `${k}=${v}`).join('; ');
  const url = `https://user.qzone.qq.com/proxy/domain/taotao.qq.com/cgi-bin/emotion_cgi_msglist_v6?uin=${encodeURIComponent(uin)}&ftype=0&sort=0&pos=0&num=20&replynum=0&g_tk=${gtk}&format=json`;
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
  const data = JSON.parse(text);
  if (data.code && data.code !== 0) {
    throw new Error(`Qzone 返回异常 code=${data.code} (${data.message || '登录态可能已过期'})`);
  }
  return Array.isArray(data.msglist) ? data.msglist : [];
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
  const existingIds = new Set((Array.isArray(current) ? current : []).map((x) => x.tid || x.id));
  const merged = Array.isArray(current) ? [...current] : [];
  let added = 0;
  for (const item of entries) {
    if (!existingIds.has(item.id)) {
      merged.unshift({ id: item.id, content: item.content, time: item.ts, images: item.images || [] });
      added += 1;
    }
  }
  if (!added) {
    console.log('[qzone-sync] dt.json 无需更新');
    return 0;
  }
  const putResp = await fetch(apiUrl, {
    method: 'PUT',
    headers,
    body: JSON.stringify({
      message: `chore: auto-sync ${added} qzone moments from ECS`,
      content: Buffer.from(JSON.stringify(merged, null, 2) + '\n').toString('base64'),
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
    console.error('请先运行 quark/qqexport 登录导出 cookie 并上传至此路径。');
    process.exit(1);
  }
  const cookieObj = JSON.parse(fs.readFileSync(COOKIE_PATH, 'utf8'));
  const msglist = await fetchRecentMoments(cookieObj);
  const db = getSqliteDatabase();
  const ref = db.ref('dynamic_posts');
  const existing = (await ref.once('value')).val() || {};
  const addedEntries = [];
  for (const m of msglist) {
    const tid = String(m.tid || '');
    if (!tid) continue;
    const id = `qq_${tid}`;
    if (existing[id]) continue;
    const images = Array.isArray(m.pic)
      ? m.pic.map((p) => p.url2 || p.url1 || p.smallurl).filter(Boolean).slice(0, 9)
      : [];
    const entry = {
      id,
      content: String(m.content || '').trim(),
      images,
      source: 'qzone',
      ts: Number(m.created_time || 0) * 1000 || Date.now(),
      updatedAt: Date.now(),
    };
    await ref.child(id).set(entry);
    addedEntries.push(entry);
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
