import { createHmac } from 'node:crypto';
import { isIP } from 'node:net';
import { getDatabase } from './_firebase-admin.js';
import { quotaAccount } from './_quota-session.js';

export function requestIp(req) {
  const vercelIp = req.headers['x-vercel-forwarded-for'];
  if (typeof vercelIp === 'string' && !vercelIp.includes('%') && isIP(vercelIp)) return vercelIp;
  if (process.env.QUARK_API_SERVER === '1') {
    const realIp = req.headers['x-real-ip'];
    if (typeof realIp === 'string' && !realIp.includes('%') && isIP(realIp.trim())) return realIp.trim();
    const forwarded = String(req.headers['x-forwarded-for'] || '').split(',')[0].trim();
    if (forwarded && !forwarded.includes('%') && isIP(forwarded)) return forwarded;
  }
  return '';
}

function guestIdentity(ip) {
  if (isIP(ip) !== 6) return ip;
  const canonical = new URL(`http://[${ip}]/`).hostname.slice(1, -1);
  const mapped = /^::ffff:([a-f0-9]+):([a-f0-9]+)$/.exec(canonical);
  if (mapped) return mapped.slice(1).flatMap((part) => [parseInt(part, 16) >> 8, parseInt(part, 16) & 255]).join('.');
  const [start, end] = canonical.split('::');
  const first = start ? start.split(':') : [];
  const last = end ? end.split(':') : [];
  const groups = end === undefined ? first : [...first, ...Array(8 - first.length - last.length).fill('0'), ...last];
  return `${groups.slice(0, 4).join(':')}::/64`;
}

export async function reserveDailyQuota(req, root, { guestLimit, accountLimit, siteLimit = Infinity, overrideLimit = null }) {
  const ip = requestIp(req);
  if (!ip) throw new Error('Missing trusted client IP');
  const account = quotaAccount(req);
  if (req.headers.authorization && !account) {
    return { code: 'QUOTA_SESSION_REQUIRED', error: '账号额度凭证已失效，请重新验证当前登录。' };
  }
  const identity = account ? `account:${account.subject}` : guestIdentity(ip);
  const limit = overrideLimit !== null && Number.isFinite(Number(overrideLimit))
    ? Math.max(0, Math.floor(Number(overrideLimit)))
    : (account ? accountLimit : guestLimit);
  if (limit === 0) {
    return { code: 'LIMIT_BLOCKED', error: '你的免费 AI 额度当前已被管理员设为 0。' };
  }
  const day = new Date(Date.now() + 8 * 3600000).toISOString().slice(0, 10);
  const secret = process.env.FIREBASE_SERVICE_ACCOUNT || process.env.FIREBASE_SERVICE_ACCOUNT_JSON;
  const hash = (value) => createHmac('sha256', secret).update(`${day}:${value}`).digest('hex');
  const key = hash(identity);
  // Legacy password accounts share an additional network ceiling because their records are client-managed.
  const networkKey = account?.networkLimited && overrideLimit === null ? hash(`password-network:${guestIdentity(ip)}`) : '';
  const result = await getDatabase().ref(root).transaction((current) => {
    if (current?.day > day) return;
    const quota = current?.day === day ? current : { day, total: 0, clients: {} };
    const count = quota.clients?.[key] || 0;
    const networkCount = networkKey ? quota.clients?.[networkKey] || 0 : 0;
    if (quota.total >= siteLimit || count >= limit || networkCount >= accountLimit) return;
    const clients = { ...quota.clients, [key]: count + 1 };
    if (networkKey) clients[networkKey] = networkCount + 1;
    return { day, total: quota.total + 1, clients };
  }, undefined, false);
  if (result.committed) return null;
  if (result.snapshot.val()?.total >= siteLimit) {
    return { code: 'SITE_QUOTA', error: '全站今天的免费额度已用完，北京时间零点刷新。' };
  }
  if (networkKey && result.snapshot.val()?.clients?.[networkKey] >= accountLimit) {
    return { code: 'ACCOUNT_QUOTA', error: '此网络今天的密码登录额度已用完，北京时间零点刷新。' };
  }
  return account
    ? { code: 'ACCOUNT_QUOTA', error: `你的账号今天已用完 ${limit} 次额度，北京时间零点刷新。` }
    : { code: 'GUEST_QUOTA', error: `此网络今天已用完 ${limit} 次访客额度。请登录获取更多次数，或等北京时间零点刷新。` };
}
