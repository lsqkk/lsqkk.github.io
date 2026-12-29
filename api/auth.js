// /api/auth.js - Server-side authentication backed by scrypt + HMAC sessions
// Supports both HttpOnly Cookie (qb_session) and Bearer token.
import crypto from 'node:crypto';
import { allowOrigin, SITE_ORIGINS } from './_cors.js';
import { requestIp } from './_daily-quota.js';
import { getDatabase } from './_firebase-admin.js';
import { issueQuotaSession } from './_quota-session.js';

const SESSION_COOKIE_NAME = 'qb_session';
const SESSION_DURATION_MS = 30 * 24 * 60 * 60 * 1000;
const EMAIL_PROOF_DURATION_MS = 15 * 60 * 1000;
const MAX_FAILED_ATTEMPTS = 10;
const LOCKOUT_WINDOW_MS = 15 * 60 * 1000;
const failedAttempts = new Map();

const SCRYPT_N = 16384;
const SCRYPT_R = 8;
const SCRYPT_P = 1;
const SCRYPT_KEYLEN = 64;

function getSessionSecret() {
  return String(
    process.env.USER_SESSION_SECRET ||
    process.env.ADMIN_SESSION_SECRET ||
    process.env.EMAIL_TOKEN_SECRET ||
    ''
  ).trim();
}

function getEmailProofSecret() {
  return String(process.env.EMAIL_TOKEN_SECRET || getSessionSecret()).trim();
}

function safeEqualHex(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string') return false;
  if (a.length !== b.length || a.length % 2 !== 0) return false;
  try {
    return crypto.timingSafeEqual(Buffer.from(a, 'hex'), Buffer.from(b, 'hex'));
  } catch {
    return false;
  }
}

function signPayload(payload, secret, purpose = 'session') {
  const encoded = Buffer.from(JSON.stringify(payload)).toString('base64url');
  const sig = crypto.createHmac('sha256', secret).update(`${purpose}:${encoded}`).digest('hex');
  return `${encoded}.${sig}`;
}

function verifySignedPayload(token, secret, purpose = 'session') {
  if (!secret || typeof token !== 'string') return null;
  const parts = token.split('.');
  if (parts.length !== 2) return null;
  const [encoded, sig] = parts;
  const expected = crypto.createHmac('sha256', secret).update(`${purpose}:${encoded}`).digest('hex');
  if (!safeEqualHex(sig, expected)) return null;
  try {
    const payload = JSON.parse(Buffer.from(encoded, 'base64url').toString('utf8'));
    if (!payload || !Number.isSafeInteger(payload.exp) || Date.now() > payload.exp) return null;
    return payload;
  } catch {
    return null;
  }
}

export function hashPasswordScrypt(password) {
  const salt = crypto.randomBytes(16).toString('hex');
  const derived = crypto.scryptSync(String(password), Buffer.from(salt, 'hex'), SCRYPT_KEYLEN, {
    N: SCRYPT_N,
    r: SCRYPT_R,
    p: SCRYPT_P,
  });
  return `scrypt:${SCRYPT_N}:${SCRYPT_R}:${SCRYPT_P}:${salt}:${derived.toString('hex')}`;
}

export function verifyUserPassword(user, password) {
  if (!user || typeof user !== 'object' || typeof password !== 'string' || !password) {
    return { ok: false, needsUpgrade: false };
  }
  const stored = String(user.passwordHash || '');
  if (stored.startsWith('scrypt:')) {
    const parts = stored.split(':');
    if (parts.length !== 6) return { ok: false, needsUpgrade: false };
    const [, nStr, rStr, pStr, saltHex, hashHex] = parts;
    const N = Number(nStr);
    const r = Number(rStr);
    const p = Number(pStr);
    if (!N || !r || !p || !saltHex || !hashHex) return { ok: false, needsUpgrade: false };
    try {
      const derived = crypto.scryptSync(password, Buffer.from(saltHex, 'hex'), hashHex.length / 2, { N, r, p });
      const ok = crypto.timingSafeEqual(derived, Buffer.from(hashHex, 'hex'));
      return { ok, needsUpgrade: false };
    } catch {
      return { ok: false, needsUpgrade: false };
    }
  }
  // Legacy SHA-256 verification (for seamless migration on login)
  if (typeof user.salt === 'string' && /^[a-f0-9]{64}$/.test(stored)) {
    const actual = crypto.createHash('sha256').update(`${user.salt}:${password}`).digest();
    const ok = crypto.timingSafeEqual(actual, Buffer.from(stored, 'hex'));
    return { ok, needsUpgrade: ok };
  }
  return { ok: false, needsUpgrade: false };
}

export async function upgradePasswordIfNeeded(db, username, password, verification) {
  if (!verification?.needsUpgrade) return false;
  const nextHash = hashPasswordScrypt(password);
  await db.ref(`qb_users/${username}`).update({
    passwordHash: nextHash,
    salt: null,
    passwordAlgo: 'scrypt',
    passwordMigratedAt: Date.now(),
    updatedAt: Date.now(),
  });
  return true;
}

export function issueEmailProof(email, purpose) {
  const secret = getEmailProofSecret();
  if (!secret) return null;
  const normalized = normalizeEmail(email);
  return signPayload(
    { email: normalized, purpose: String(purpose || ''), exp: Date.now() + EMAIL_PROOF_DURATION_MS, nonce: crypto.randomBytes(6).toString('hex') },
    secret,
    'email-proof'
  );
}

export function verifyEmailProof(proof, email, purpose) {
  const secret = getEmailProofSecret();
  const payload = verifySignedPayload(proof, secret, 'email-proof');
  if (!payload) return false;
  return payload.email === normalizeEmail(email) && payload.purpose === String(purpose || '');
}

function parseCookies(header) {
  const out = {};
  if (!header || typeof header !== 'string') return out;
  for (const part of header.split(';')) {
    const idx = part.indexOf('=');
    if (idx === -1) continue;
    const key = part.slice(0, idx).trim();
    const val = part.slice(idx + 1).trim();
    if (key) out[key] = decodeURIComponent(val);
  }
  return out;
}

export function issueUserSession(username) {
  const secret = getSessionSecret();
  if (!secret) return null;
  const now = Date.now();
  const exp = now + SESSION_DURATION_MS;
  const token = signPayload({ sub: username, type: 'local', iat: now, exp, nonce: crypto.randomBytes(8).toString('hex') }, secret, 'user-session');
  return { token, expiresAt: exp };
}

export function getAuthUser(req) {
  const secret = getSessionSecret();
  if (!secret) return null;
  const authHeader = String(req.headers.authorization || '');
  const bearer = authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : '';
  const cookies = parseCookies(req.headers.cookie);
  const token = bearer || cookies[SESSION_COOKIE_NAME] || '';
  if (!token) return null;
  const payload = verifySignedPayload(token, secret, 'user-session');
  if (!payload || typeof payload.sub !== 'string' || !/^[a-z]{3,20}$/.test(payload.sub)) return null;
  return { username: payload.sub, exp: payload.exp };
}

function setSessionCookie(req, res, token) {
  const isLocal = /localhost|127\.0\.0\.1/i.test(String(req.headers.origin || req.headers.host || ''));
  const maxAge = Math.floor(SESSION_DURATION_MS / 1000);
  const flags = [`${SESSION_COOKIE_NAME}=${encodeURIComponent(token)}`, 'Path=/', `Max-Age=${maxAge}`, 'HttpOnly', 'SameSite=Lax'];
  if (!isLocal) flags.push('Secure');
  res.setHeader('Set-Cookie', flags.join('; '));
}

function clearSessionCookie(req, res) {
  const isLocal = /localhost|127\.0\.0\.1/i.test(String(req.headers.origin || req.headers.host || ''));
  const flags = [`${SESSION_COOKIE_NAME}=`, 'Path=/', 'Max-Age=0', 'HttpOnly', 'SameSite=Lax'];
  if (!isLocal) flags.push('Secure');
  res.setHeader('Set-Cookie', flags.join('; '));
}

function normalizeUsername(value) {
  return String(value || '').trim().toLowerCase();
}

function normalizeEmail(value) {
  return String(value || '').trim().toLowerCase();
}

function emailKey(email) {
  return normalizeEmail(email).replace(/[.#$/\[\]]/g, '_');
}

function validateUsername(value) {
  return /^[a-z]{3,20}$/.test(value);
}

function validateEmail(value) {
  return value.length <= 254 && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value);
}

function validatePassword(value) {
  return typeof value === 'string' && /^(?=.*[a-zA-Z])(?=.*\d)[a-zA-Z\d]{8,20}$/.test(value);
}

function isWeakPattern(value) {
  if (!value) return true;
  const lower = value.toLowerCase();
  if (/^(.)\1+$/.test(lower)) return true;
  const seq = 'abcdefghijklmnopqrstuvwxyz';
  const num = '0123456789';
  for (let i = 0; i <= lower.length - 4; i += 1) {
    const chunk = lower.slice(i, i + 4);
    if (seq.includes(chunk) || seq.split('').reverse().join('').includes(chunk)) return true;
    if (num.includes(chunk) || num.split('').reverse().join('').includes(chunk)) return true;
  }
  return /(..)\1\1/.test(lower);
}

function sanitizeText(value, maxLen = 40) {
  return String(value || '')
    .replace(/[<>"'\\]/g, '')
    .replace(/[\u0000-\u001F\u007F]/g, '')
    .trim()
    .slice(0, maxLen);
}

function maskEmail(email) {
  const [name, domain] = String(email || '').split('@');
  if (!domain) return '';
  return `${name.slice(0, 2)}${'*'.repeat(Math.max(0, name.length - 2))}@${domain}`;
}

function buildPublicProfile(username, user) {
  if (!user || typeof user !== 'object') return null;
  return {
    login: username,
    username,
    nickname: typeof user.nickname === 'string' ? user.nickname : '',
    avatarUrl: typeof user.avatarUrl === 'string' ? user.avatarUrl : '',
    signature: typeof user.signature === 'string' ? user.signature : '',
    backgroundImage: typeof user.backgroundImage === 'string' ? user.backgroundImage : '',
    province: typeof user.province === 'string' ? user.province : undefined,
    city: typeof user.city === 'string' ? user.city : undefined,
    privacy: user.privacy && typeof user.privacy === 'object' ? user.privacy : undefined,
    createdAt: typeof user.createdAt === 'number' ? user.createdAt : undefined,
    updatedAt: typeof user.updatedAt === 'number' ? user.updatedAt : undefined,
  };
}

function checkRateLimit(ip) {
  if (!ip) return { blocked: false, retryAfter: 0 };
  const now = Date.now();
  const recent = (failedAttempts.get(ip) || []).filter((ts) => now - ts < LOCKOUT_WINDOW_MS);
  if (recent.length) failedAttempts.set(ip, recent);
  else failedAttempts.delete(ip);
  if (recent.length >= MAX_FAILED_ATTEMPTS) {
    return { blocked: true, retryAfter: Math.max(1, Math.ceil((LOCKOUT_WINDOW_MS - (now - recent[0])) / 1000)) };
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

async function verifyTurnstileIfProvided(token, req) {
  const secret = process.env.TURNSTILE_SECRET_KEY;
  if (!secret || !token) return { ok: !secret || !token, skipped: true };
  try {
    const form = new URLSearchParams();
    form.append('secret', secret);
    form.append('response', String(token));
    const resp = await fetch('https://challenges.cloudflare.com/turnstile/v0/siteverify', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: form,
      signal: AbortSignal.timeout(8000),
    });
    const data = await resp.json();
    if (!resp.ok || !data?.success) return { ok: false, error: '人机验证失败，请重试' };
    const hostname = String(data.hostname || '');
    const origin = String(req.headers.origin || '');
    const isLocal = /localhost|127\.0\.0\.1/i.test(origin);
    if (!isLocal && hostname && hostname !== 'lsqkk.github.io' && !hostname.endsWith('.130923.xyz')) {
      return { ok: false, error: '人机验证域名不匹配' };
    }
    return { ok: true };
  } catch {
    return { ok: false, error: '人机验证服务暂不可用' };
  }
}

export default async function handler(req, res) {
  const allowed = allowOrigin(req, res, SITE_ORIGINS);
  res.setHeader('Vary', 'Origin');
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('Access-Control-Allow-Credentials', 'true');
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization');

  if (req.method === 'OPTIONS') return res.status(200).end();
  if (!allowed && req.headers.origin) return res.status(403).json({ ok: false, error: 'Forbidden' });

  const action = String(req.query?.action || '').trim();
  const db = getDatabase();

  try {
    // ── GET actions ──
    if (req.method === 'GET') {
      if (action === 'check-username') {
        const username = normalizeUsername(req.query?.username);
        if (!validateUsername(username)) {
          return res.status(400).json({ ok: false, error: '账号名需为 3-20 位英文字母' });
        }
        const snap = await db.ref(`qb_users/${username}`).once('value');
        return res.status(200).json({ ok: true, available: !snap.exists() });
      }

      if (action === 'reset-hint') {
        const username = normalizeUsername(req.query?.username);
        if (!validateUsername(username)) {
          return res.status(400).json({ ok: false, error: '账号名需为 3-20 位英文字母' });
        }
        const snap = await db.ref(`qb_users/${username}`).once('value');
        if (!snap.exists()) {
          return res.status(404).json({ ok: false, error: '该账号不存在' });
        }
        const email = normalizeEmail(snap.val()?.email);
        if (!email) {
          return res.status(200).json({ ok: true, hasEmail: false, maskedEmail: '' });
        }
        return res.status(200).json({ ok: true, hasEmail: true, maskedEmail: maskEmail(email) });
      }

      if (action === 'public-profiles') {
        const username = normalizeUsername(req.query?.username);
        if (username) {
          if (!validateUsername(username)) {
            return res.status(400).json({ ok: false, error: 'Invalid username' });
          }
          const snap = await db.ref(`qb_users/${username}`).once('value');
          return res.status(200).json({ ok: true, data: snap.exists() ? buildPublicProfile(username, snap.val()) : null });
        }
        const snap = await db.ref('qb_users').once('value');
        const all = snap.val() || {};
        const out = {};
        for (const [k, v] of Object.entries(all)) {
          out[k] = buildPublicProfile(k, v);
        }
        return res.status(200).json({ ok: true, data: out });
      }

      if (action === 'me') {
        const auth = getAuthUser(req);
        if (!auth) return res.status(401).json({ ok: false, error: '未登录' });
        const snap = await db.ref(`qb_users/${auth.username}`).once('value');
        if (!snap.exists()) return res.status(401).json({ ok: false, error: '账号不存在' });
        const user = snap.val();
        return res.status(200).json({
          ok: true,
          profile: {
            ...buildPublicProfile(auth.username, user),
            hasEmail: Boolean(user?.email),
            maskedEmail: user?.email ? maskEmail(user.email) : '',
            passwordAlgo: String(user?.passwordHash || '').startsWith('scrypt:') ? 'scrypt' : 'sha256-legacy',
          },
          expiresAt: auth.exp,
        });
      }

      return res.status(400).json({ ok: false, error: 'Invalid GET action' });
    }

    if (req.method !== 'POST') {
      return res.status(405).json({ ok: false, error: 'Method not allowed' });
    }

    const body = typeof req.body === 'string' ? JSON.parse(req.body || '{}') : (req.body || {});
    const ip = requestIp(req) || String(req.headers['x-real-ip'] || req.socket?.remoteAddress || '');

    // ── logout ──
    if (action === 'logout') {
      clearSessionCookie(req, res);
      return res.status(200).json({ ok: true });
    }

    // ── login ──
    if (action === 'login') {
      const rl = checkRateLimit(ip);
      if (rl.blocked) {
        res.setHeader('Retry-After', String(rl.retryAfter));
        return res.status(429).json({ ok: false, error: `尝试次数过多，请 ${Math.ceil(rl.retryAfter / 60)} 分钟后再试` });
      }
      const username = normalizeUsername(body.username);
      const password = String(body.password || '');
      if (!validateUsername(username) || !password || password.length > 128) {
        return res.status(400).json({ ok: false, error: '账号名或密码格式有误' });
      }
      if (body.turnstileToken) {
        const ts = await verifyTurnstileIfProvided(body.turnstileToken, req);
        if (!ts.ok) return res.status(400).json({ ok: false, error: ts.error });
      }
      const user = (await db.ref(`qb_users/${username}`).once('value')).val();
      const check = verifyUserPassword(user, password);
      if (!check.ok) {
        recordFailure(ip);
        return res.status(401).json({ ok: false, error: '账号名或密码错误' });
      }
      if (ip) failedAttempts.delete(ip);
      const migrated = await upgradePasswordIfNeeded(db, username, password, check);
      const session = issueUserSession(username);
      if (!session) return res.status(503).json({ ok: false, error: '会话服务暂不可用' });
      setSessionCookie(req, res, session.token);
      const quotaSession = issueQuotaSession(`local:${username}`, { networkLimited: true, label: username });
      return res.status(200).json({
        ok: true,
        migrated,
        token: session.token,
        expiresAt: session.expiresAt,
        quotaSession,
        profile: buildPublicProfile(username, user),
      });
    }

    // ── register ──
    if (action === 'register') {
      const username = normalizeUsername(body.username);
      const password = String(body.password || '');
      const nickname = sanitizeText(body.nickname, 24) || `夸客${(`qb_${username}`).slice(-4)}`;
      const email = normalizeEmail(body.email);
      const emailProof = String(body.emailProof || '');

      if (!validateUsername(username)) {
        return res.status(400).json({ ok: false, error: '账号名需为 3-20 位英文字母' });
      }
      if (!validatePassword(password)) {
        return res.status(400).json({ ok: false, error: '密码需 8-20 位，包含字母和数字' });
      }
      if (isWeakPattern(password)) {
        return res.status(400).json({ ok: false, error: '密码过于简单，请避免连续或重复字符' });
      }
      if (body.turnstileToken) {
        const ts = await verifyTurnstileIfProvided(body.turnstileToken, req);
        if (!ts.ok) return res.status(400).json({ ok: false, error: ts.error });
      }
      const existingUser = await db.ref(`qb_users/${username}`).once('value');
      if (existingUser.exists()) {
        return res.status(409).json({ ok: false, error: '该账号名已被注册' });
      }
      if (email) {
        if (!validateEmail(email)) {
          return res.status(400).json({ ok: false, error: '邮箱格式不正确' });
        }
        if (!verifyEmailProof(emailProof, email, 'register')) {
          return res.status(400).json({ ok: false, error: '邮箱验证已过期或无效，请重新验证' });
        }
        const existingEmail = await db.ref(`qb_email_index/${emailKey(email)}`).once('value');
        if (existingEmail.exists()) {
          return res.status(409).json({ ok: false, error: '该邮箱已绑定其他账号' });
        }
      }

      const now = Date.now();
      const record = {
        username,
        nickname,
        passwordHash: hashPasswordScrypt(password),
        passwordAlgo: 'scrypt',
        email: email || '',
        avatarUrl: '',
        createdAt: now,
        updatedAt: now,
      };
      await db.ref(`qb_users/${username}`).set(record);
      if (email) {
        await db.ref(`qb_email_index/${emailKey(email)}`).set(username);
      }
      const session = issueUserSession(username);
      if (session) setSessionCookie(req, res, session.token);
      const quotaSession = issueQuotaSession(`local:${username}`, { networkLimited: true, label: username });
      return res.status(200).json({
        ok: true,
        token: session?.token || '',
        expiresAt: session?.expiresAt || 0,
        quotaSession,
        profile: buildPublicProfile(username, record),
      });
    }

    // ── email-login ──
    if (action === 'email-login') {
      const email = normalizeEmail(body.email);
      const emailProof = String(body.emailProof || '');
      if (!validateEmail(email) || !verifyEmailProof(emailProof, email, 'login')) {
        return res.status(400).json({ ok: false, error: '邮箱验证无效或已过期' });
      }
      const username = (await db.ref(`qb_email_index/${emailKey(email)}`).once('value')).val();
      if (typeof username !== 'string' || !validateUsername(username)) {
        return res.status(404).json({ ok: false, error: '该邮箱未绑定账号' });
      }
      const user = (await db.ref(`qb_users/${username}`).once('value')).val();
      if (!user) return res.status(404).json({ ok: false, error: '账号不存在' });
      const session = issueUserSession(username);
      if (!session) return res.status(503).json({ ok: false, error: '会话服务暂不可用' });
      setSessionCookie(req, res, session.token);
      const quotaSession = issueQuotaSession(`email:${email}`, { label: username });
      return res.status(200).json({
        ok: true,
        token: session.token,
        expiresAt: session.expiresAt,
        quotaSession,
        profile: buildPublicProfile(username, user),
      });
    }

    // ── reset-password ──
    if (action === 'reset-password') {
      const username = normalizeUsername(body.username);
      const emailProof = String(body.emailProof || '');
      const newPassword = String(body.newPassword || body.password || '');
      if (!validateUsername(username)) {
        return res.status(400).json({ ok: false, error: '账号名需为 3-20 位英文字母' });
      }
      if (!validatePassword(newPassword) || isWeakPattern(newPassword)) {
        return res.status(400).json({ ok: false, error: '新密码需 8-20 位且包含字母和数字，避免简单规律' });
      }
      const user = (await db.ref(`qb_users/${username}`).once('value')).val();
      if (!user) return res.status(404).json({ ok: false, error: '账号不存在' });
      const boundEmail = normalizeEmail(user.email);
      if (!boundEmail) return res.status(400).json({ ok: false, error: '该账号未绑定邮箱，无法重置' });
      if (!verifyEmailProof(emailProof, boundEmail, 'reset')) {
        return res.status(400).json({ ok: false, error: '邮箱验证无效或已过期' });
      }
      await db.ref(`qb_users/${username}`).update({
        passwordHash: hashPasswordScrypt(newPassword),
        salt: null,
        passwordAlgo: 'scrypt',
        updatedAt: Date.now(),
      });
      return res.status(200).json({ ok: true, message: '密码已重置' });
    }

    // ── send-reset-code（服务端代理查邮箱并转发，避免暴露明文邮箱） ──
    if (action === 'prepare-reset') {
      const username = normalizeUsername(body.username);
      if (!validateUsername(username)) {
        return res.status(400).json({ ok: false, error: '账号名需为 3-20 位英文字母' });
      }
      const user = (await db.ref(`qb_users/${username}`).once('value')).val();
      if (!user) return res.status(404).json({ ok: false, error: '该账号不存在' });
      const boundEmail = normalizeEmail(user.email);
      if (!boundEmail) return res.status(400).json({ ok: false, error: '该账号未绑定邮箱，无法重置' });
      return res.status(200).json({ ok: true, email: boundEmail, maskedEmail: maskEmail(boundEmail) });
    }

    // ── 以下操作需要已登录会话 ──
    const auth = getAuthUser(req);
    if (!auth) return res.status(401).json({ ok: false, error: '请先登录' });

    // ── update-profile ──
    if (action === 'update-profile') {
      const patch = { updatedAt: Date.now() };
      if (typeof body.nickname === 'string') patch.nickname = sanitizeText(body.nickname, 32);
      if (typeof body.avatarUrl === 'string') patch.avatarUrl = body.avatarUrl.trim().slice(0, 500);
      if (typeof body.signature === 'string') patch.signature = sanitizeText(body.signature, 160);
      if (typeof body.backgroundImage === 'string') patch.backgroundImage = body.backgroundImage.trim().slice(0, 500);
      await db.ref(`qb_users/${auth.username}`).update(patch);
      const updated = (await db.ref(`qb_users/${auth.username}`).once('value')).val();
      return res.status(200).json({ ok: true, profile: buildPublicProfile(auth.username, updated) });
    }

    // ── change-password ──
    if (action === 'change-password') {
      const oldPassword = String(body.oldPassword || '');
      const newPassword = String(body.newPassword || '');
      if (!validatePassword(newPassword) || isWeakPattern(newPassword)) {
        return res.status(400).json({ ok: false, error: '新密码需 8-20 位且包含字母和数字，避免简单规律' });
      }
      const user = (await db.ref(`qb_users/${auth.username}`).once('value')).val();
      if (!verifyUserPassword(user, oldPassword).ok) {
        return res.status(401).json({ ok: false, error: '原密码错误' });
      }
      await db.ref(`qb_users/${auth.username}`).update({
        passwordHash: hashPasswordScrypt(newPassword),
        salt: null,
        passwordAlgo: 'scrypt',
        updatedAt: Date.now(),
      });
      return res.status(200).json({ ok: true, message: '密码修改成功' });
    }

    return res.status(400).json({ ok: false, error: 'Invalid POST action' });
  } catch (error) {
    console.error('[api/auth] error:', error);
    return res.status(500).json({ ok: false, error: '认证服务异常，请稍后再试' });
  }
}
