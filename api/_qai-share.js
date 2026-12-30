import crypto from 'node:crypto';
import { getDatabase } from './_firebase-admin.js';
import { ShareError } from './_share-error.js';
import { reserveDailyQuota } from './_daily-quota.js';
import { quotaAccount } from './_quota-session.js';
import { getAuthUser } from './auth.js';

const MAX_GUEST_BYTES = 64 * 1024;
const MAX_ACCOUNT_BYTES = 256 * 1024;
const MAX_SYNC_BYTES = 128 * 1024;

function hashSecret(value) {
  return crypto.createHash('sha256').update(String(value || '')).digest('hex');
}

function makeShareId() {
  return crypto.randomBytes(6).toString('base64url').replace(/[_-]/g, 'x').slice(0, 10);
}

function sanitizeMessages(messages) {
  if (!Array.isArray(messages) || !messages.length || messages.length > 120) {
    throw new ShareError(400, '对话消息为空或超出数量上限。');
  }
  const clean = [];
  for (const m of messages) {
    if (!m || !['user', 'assistant'].includes(m.role)) continue;
    const content = typeof m.content === 'string' ? m.content : '';
    if (!content.trim() && !m.reasoning) continue;
    const entry = {
      role: m.role,
      content: content.slice(0, 40000),
    };
    if (m.role === 'assistant' && typeof m.reasoning === 'string' && m.reasoning.trim()) {
      entry.reasoning = m.reasoning.slice(0, 16000);
    }
    if (Array.isArray(m.sources) && m.sources.length) {
      entry.sources = m.sources.slice(0, 8).map((s) => ({
        title: String(s?.title || '').slice(0, 140),
        url: String(s?.url || '').slice(0, 500),
      })).filter((s) => /^https?:\/\//i.test(s.url));
    }
    clean.push(entry);
  }
  if (!clean.length) throw new ShareError(400, '没有可分享的有效消息。');
  return clean;
}

function stripSecrets(obj) {
  if (!obj || typeof obj !== 'object') return obj;
  if (Array.isArray(obj)) return obj.map(stripSecrets);
  const out = {};
  for (const [k, v] of Object.entries(obj)) {
    if (/apikey|api_key|token|secret|password/i.test(k)) continue;
    out[k] = stripSecrets(v);
  }
  return out;
}

export async function handleQaiAction(req, body) {
  const action = String(body.action || '');
  const qAccount = quotaAccount(req);
  const localAuth = qAccount ? null : getAuthUser(req);
  const accountKey = qAccount ? qAccount.subject : (localAuth ? `local_${localAuth.username}` : '');
  const accountLabel = qAccount?.login || localAuth?.username || '';
  const isLoggedIn = Boolean(accountKey);
  const db = getDatabase();

  if (action === 'qai-share-create') {
    if (body.consent !== true) {
      throw new ShareError(400, '请先勾选同意将所选对话内容保存至服务器。');
    }
    const messages = sanitizeMessages(body.messages);
    const title = String(body.title || '分享的对话').trim().slice(0, 80) || '分享的对话';
    const author = String(body.author || accountLabel || '匿名访客').trim().slice(0, 40);
    const ownerUid = String(accountKey || body.ownerUid || '').trim().slice(0, 80);
    const ownerToken = String(body.ownerToken || '').trim().slice(0, 128);
    if (!ownerToken) throw new ShareError(400, '缺少分享管理凭据。');

    const payloadBytes = Buffer.byteLength(JSON.stringify({ title, messages }), 'utf8');
    const maxBytes = isLoggedIn ? MAX_ACCOUNT_BYTES : MAX_GUEST_BYTES;
    if (payloadBytes > maxBytes) {
      throw new ShareError(413, isLoggedIn
        ? '分享内容超过 256 KB 上限，请勾选部分轮次分享。'
        : '未登录访客单次分享上限为 64 KB，登录后可提升至 256 KB。');
    }

    const quotaErr = await reserveDailyQuota(req, 'qai_share_create_quota', {
      guestLimit: 5,
      accountLimit: 30,
      siteLimit: 500,
    });
    if (quotaErr) {
      throw new ShareError(429, quotaErr.error || '今日分享链接创建次数已达上限，请登录或明日再试。');
    }

    const id = makeShareId();
    const record = {
      id,
      title,
      author,
      messages,
      messageCount: messages.length,
      ownerUid: ownerUid || null,
      ownerTokenHash: hashSecret(ownerToken),
      isGuest: !isLoggedIn,
      createdAt: new Date().toISOString(),
    };
    await db.ref(`qai_shares/${id}`).set(record);
    return {
      ok: true,
      id,
      title,
      messageCount: record.messageCount,
      createdAt: record.createdAt,
      isGuest: record.isGuest,
    };
  }

  if (action === 'qai-share-get') {
    const id = String(body.id || '').trim();
    if (!/^[a-zA-Z0-9]{6,20}$/.test(id)) throw new ShareError(400, '分享链接编号无效。');
    const snap = await db.ref(`qai_shares/${id}`).once('value');
    const data = snap.val();
    if (!data) throw new ShareError(404, '该分享链接不存在或已被作者删除。');
    return {
      ok: true,
      id: data.id,
      title: data.title,
      author: data.author || 'Q-AI 用户',
      messages: data.messages || [],
      messageCount: data.messageCount || (data.messages || []).length,
      createdAt: data.createdAt,
    };
  }

  if (action === 'qai-share-list') {
    const ownerToken = String(body.ownerToken || '').trim();
    const ownerHash = ownerToken ? hashSecret(ownerToken) : '';
    if (!isLoggedIn && !ownerHash) return { ok: true, items: [] };
    const snap = await db.ref('qai_shares').once('value');
    const all = snap.val() || {};
    const items = Object.values(all)
      .filter((item) => item && ((isLoggedIn && item.ownerUid === accountKey) || (ownerHash && item.ownerTokenHash === ownerHash)))
      .map(({ id, title, messageCount, createdAt, isGuest }) => ({ id, title, messageCount, createdAt, isGuest }))
      .sort((a, b) => String(b.createdAt || '').localeCompare(String(a.createdAt || '')));
    return { ok: true, items };
  }

  if (action === 'qai-share-delete') {
    const id = String(body.id || '').trim();
    const ownerToken = String(body.ownerToken || '').trim();
    const ownerHash = ownerToken ? hashSecret(ownerToken) : '';
    if (!/^[a-zA-Z0-9]{6,20}$/.test(id)) throw new ShareError(400, '分享链接编号无效。');
    const ref = db.ref(`qai_shares/${id}`);
    const snap = await ref.once('value');
    const data = snap.val();
    if (!data) throw new ShareError(404, '分享链接不存在。');
    const allowed = (isLoggedIn && data.ownerUid === accountKey) || (ownerHash && data.ownerTokenHash === ownerHash);
    if (!allowed) throw new ShareError(403, '无权删除该分享链接。');
    await ref.remove();
    return { ok: true, id };
  }

  if (action === 'qai-sync-save') {
    if (!isLoggedIn) throw new ShareError(401, '请先登录博客账号后再启用云端设置同步。');
    const clean = stripSecrets(body.settings || {});
    const raw = JSON.stringify(clean);
    if (Buffer.byteLength(raw, 'utf8') > MAX_SYNC_BYTES) {
      throw new ShareError(413, '同步配置体积超出 128 KB 上限。');
    }
    const safeKey = accountKey.replace(/[^a-zA-Z0-9_-]/g, '_');
    const record = { settings: clean, updatedAt: new Date().toISOString() };
    await db.ref(`qai_user_settings/${safeKey}`).set(record);
    return { ok: true, updatedAt: record.updatedAt };
  }

  if (action === 'qai-sync-load') {
    if (!isLoggedIn) throw new ShareError(401, '请先登录博客账号。');
    const safeKey = accountKey.replace(/[^a-zA-Z0-9_-]/g, '_');
    const snap = await db.ref(`qai_user_settings/${safeKey}`).once('value');
    const data = snap.val();
    return { ok: true, settings: data?.settings || null, updatedAt: data?.updatedAt || null };
  }

  throw new ShareError(400, '不支持的 Q-AI 操作。');
}
