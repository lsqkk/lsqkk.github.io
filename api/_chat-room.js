import { createCipheriv, createDecipheriv, createHash, createHmac, randomBytes, scrypt, timingSafeEqual } from 'node:crypto';
import { promisify } from 'node:util';
import { SITE_ORIGINS } from './_cors.js';
import { reserveDailyQuota } from './_daily-quota.js';
import { getDatabase } from './_firebase-admin.js';
import { quotaAccount } from './_quota-session.js';
import { getAuthUser } from './auth.js';
import { notifyKey, waitForKey } from './_waiter-bus.js';

const ROOT = 'quark_managed_chat_v1';
const HOUR = 3_600_000;
const PRESENCE_TTL = 35_000;
const TYPING_TTL = 4_500;
const MAX_BATCH_CHARS = 3_200_000;
const roomPattern = /^QC-[A-Z0-9_-]{12}$/;
const keyPattern = /^[-\w]{20}$/;
const memberPattern = /^[a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12}$/i;
const guestRetentionHours = [1, 24, 168];
const accountRetentionHours = [1, 24, 168, 720];
const derivePassword = promisify(scrypt);

// In-memory live state for persistent Node server (presence details, typing, rate limits)
const liveMembers = new Map(); // code -> Map<memberId, { member, nickname, avatarUrl, color, verified, login, role, seenAt }>
const liveTyping = new Map(); // code -> Map<memberId, { nickname, at }>
const sendWindows = new Map(); // rateKey -> number[]

class ChatError extends Error {
    constructor(status, message, extra = null) {
        super(message);
        this.status = status;
        this.extra = extra;
    }
}

function secret() {
    const value = process.env.CHAT_ROOM_SECRET || process.env.FIREBASE_SERVICE_ACCOUNT || process.env.FIREBASE_SERVICE_ACCOUNT_JSON;
    if (!value) throw new Error('Missing managed chat secret');
    return value;
}

function mac(...parts) {
    return createHmac('sha256', secret()).update(JSON.stringify(parts)).digest();
}

function matches(expected, value) {
    if (typeof value !== 'string' || !/^[a-f\d]{64}$/.test(value)) return false;
    return timingSafeEqual(expected, Buffer.from(value, 'hex'));
}

function seal(code, key, value) {
    const nonce = randomBytes(12);
    const cipher = createCipheriv('aes-256-gcm', mac('chat-encryption', code), nonce);
    cipher.setAAD(Buffer.from(key));
    const ciphertext = Buffer.concat([cipher.update(JSON.stringify(value), 'utf8'), cipher.final()]);
    return Buffer.concat([nonce, cipher.getAuthTag(), ciphertext]).toString('base64');
}

function unseal(code, key, value) {
    try {
        const envelope = Buffer.from(value, 'base64');
        const cipher = createDecipheriv('aes-256-gcm', mac('chat-encryption', code), envelope.subarray(0, 12));
        cipher.setAAD(Buffer.from(key));
        cipher.setAuthTag(envelope.subarray(12, 28));
        return JSON.parse(Buffer.concat([cipher.update(envelope.subarray(28)), cipher.final()]).toString('utf8'));
    } catch {
        return null;
    }
}

function metadataSignature(code, room) {
    return mac('chat-metadata', code, room.title, room.expiresAt, room.salt, room.passwordHash);
}

function membership(code, room, member) {
    return mac('chat-membership', code, room.signature, member);
}

function roomFingerprint(code, room) {
    const hex = createHash('sha256').update(`qc-fp:${code}:${room.signature}`).digest('hex').toUpperCase();
    return `${hex.slice(0, 4)}-${hex.slice(4, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}`;
}

function resolveAccount(req) {
    const quota = quotaAccount(req);
    if (quota?.subject) {
        return {
            verified: true,
            accountKey: quota.subject.slice(0, 32),
            login: quota.login || '',
            source: 'quota'
        };
    }
    const local = getAuthUser(req);
    if (local?.username) {
        const accountKey = createHash('sha256').update(`local:${local.username}`).digest('hex').slice(0, 32);
        return {
            verified: true,
            accountKey,
            login: local.username,
            source: 'local'
        };
    }
    return null;
}

function isOwner(room, member, account) {
    if (account && room.ownerAccount && room.ownerAccount === account.accountKey) return true;
    if (room.ownerMember && room.ownerMember === member) return true;
    return false;
}

function passwordInput(value) {
    if (typeof value !== 'string' || value.length > 80) throw new ChatError(400, '房间口令格式无效。');
    return value;
}

async function checkQuota(req, scope, guestLimit, accountLimit, siteLimit) {
    const hasQuotaAuth = Boolean(quotaAccount(req));
    const quotaReq = hasQuotaAuth ? req : { ...req, headers: { ...req.headers, authorization: '' } };
    const quota = await reserveDailyQuota(quotaReq, ROOT + '_' + scope, { guestLimit, accountLimit, siteLimit });
    if (quota) throw new ChatError(429, quota.error);
}

function checkSendRate(rateKey, now) {
    const windowMs = 10_000;
    const maxCount = 12;
    const list = (sendWindows.get(rateKey) || []).filter((ts) => now - ts < windowMs);
    if (list.length >= maxCount) {
        throw new ChatError(429, '发送过于频繁，请稍候片刻再试。');
    }
    list.push(now);
    sendWindows.set(rateKey, list);
    if (sendWindows.size > 2000) {
        for (const [k, v] of sendWindows) {
            if (!v.length || now - v[v.length - 1] > windowMs) sendWindows.delete(k);
        }
    }
}

function safeAvatar(value) {
    try {
        if (typeof value !== 'string' || value.length > 500) return '';
        const url = new URL(value);
        return url.protocol === 'https:' && !url.username && !url.password ? url.href : '';
    } catch {
        return '';
    }
}

function safeImageUrl(value) {
    if (typeof value !== 'string') return '';
    if (value.length <= 140000 && /^data:image\/(?:webp|jpeg|png);base64,[a-z\d+/]+=*$/i.test(value)) {
        return value;
    }
    // Allow R2 / HTTPS image URLs for verified high-res uploads
    try {
        if (value.length <= 500 && value.startsWith('https://')) {
            const url = new URL(value);
            const publicBase = String(process.env.R2_PUBLIC_BASE_URL || '').trim().replace(/\/+$/, '');
            if (publicBase && url.href.startsWith(publicBase + '/')) return url.href;
            if (/\.(?:png|jpe?g|webp|gif|avif)(?:\?.*)?$/i.test(url.pathname) && !url.username && !url.password) {
                return url.href;
            }
        }
    } catch {
        return '';
    }
    return '';
}

function cleanRoomMeta(raw, room) {
    const meta = raw && typeof raw === 'object' ? raw : {};
    return {
        title: typeof meta.title === 'string' && meta.title.trim() ? meta.title.trim().slice(0, 40) : room.title,
        announcement: typeof meta.announcement === 'string' ? meta.announcement.trim().slice(0, 300) : '',
        pinnedKey: keyPattern.test(meta.pinnedKey || '') ? meta.pinnedKey : '',
        pinnedText: typeof meta.pinnedText === 'string' ? meta.pinnedText.slice(0, 120) : '',
        pinnedBy: typeof meta.pinnedBy === 'string' ? meta.pinnedBy.slice(0, 32) : '',
        loginOnly: typeof meta.loginOnly === 'boolean' ? meta.loginOnly : Boolean(room.loginOnly),
        version: typeof meta.version === 'string' ? meta.version : ''
    };
}

function touchLiveMember(code, member, profile, account, role, now) {
    let map = liveMembers.get(code);
    if (!map) {
        map = new Map();
        liveMembers.set(code, map);
    }
    const existing = map.get(member);
    const nickname = typeof profile?.nickname === 'string' && profile.nickname.trim()
        ? profile.nickname.trim().slice(0, 32)
        : (existing?.nickname || '访客');
    const color = /^#[a-f\d]{6}$/i.test(profile?.color || '') ? profile.color : (existing?.color || '#5874dd');
    const avatarUrl = safeAvatar(profile?.avatarUrl) || existing?.avatarUrl || '';
    map.set(member, {
        id: member.slice(0, 8),
        member,
        nickname,
        color,
        avatarUrl,
        verified: Boolean(account),
        login: account?.login || '',
        role,
        seenAt: now
    });
    const active = [];
    for (const [id, info] of map) {
        if (now - info.seenAt > PRESENCE_TTL) map.delete(id);
        else {
            active.push({
                id: info.id,
                nickname: info.nickname,
                color: info.color,
                avatarUrl: info.avatarUrl,
                verified: info.verified,
                login: info.login,
                role: info.role
            });
        }
    }
    return active;
}

function removeLiveMember(code, member) {
    liveMembers.get(code)?.delete(member);
    liveTyping.get(code)?.delete(member);
}

function activeTypingList(code, excludeMember, now) {
    const map = liveTyping.get(code);
    if (!map) return [];
    const list = [];
    for (const [id, info] of map) {
        if (now - info.at > TYPING_TTL) map.delete(id);
        else if (id !== excludeMember) list.push(info.nickname);
    }
    return list.slice(0, 5);
}

async function recordUserRoom(db, account, code, title, expiresAt, isPrivate, role, now) {
    if (!account?.accountKey) return;
    try {
        await db.ref(`${ROOT}/user_rooms/${account.accountKey}/${code}`).set({
            code,
            title: String(title || '').slice(0, 40),
            expiresAt,
            private: Boolean(isPrivate),
            role,
            lastVisited: now
        });
    } catch {
        // non-fatal
    }
}

async function createRoom(db, req, body, account, now) {
    const title = typeof body.title === 'string' ? body.title.trim() : '';
    const password = passwordInput(body.password ?? '');
    const announcement = typeof body.announcement === 'string' ? body.announcement.trim().slice(0, 300) : '';
    const loginOnly = Boolean(body.loginOnly);
    const allowedHours = account ? accountRetentionHours : guestRetentionHours;

    if (!title || title.length > 40 || !allowedHours.includes(body.hours)) {
        throw new ChatError(400, account
            ? '请填写 1–40 字的房间名称并选择有效的保存时间。'
            : '请填写 1–40 字的房间名称并选择保存时间（30 天长效房间需登录博客账号）。');
    }
    if (loginOnly && !account) {
        throw new ChatError(401, '仅已登录博客账号可创建“仅限登录用户”房间。');
    }
    if (password && password.length < 6) throw new ChatError(400, '房间口令至少需要 6 个字符。');
    await checkQuota(req, 'create', 20, 60, 800);

    const salt = randomBytes(16).toString('hex');
    const passwordHash = password ? (await derivePassword(password, salt, 32)).toString('hex') : '';
    const expiresAt = now + body.hours * HOUR;

    for (let attempt = 0; attempt < 3; attempt++) {
        const code = 'QC-' + randomBytes(9).toString('base64url').toUpperCase();
        const room = {
            title,
            expiresAt,
            salt,
            passwordHash,
            ownerMember: body.member,
            ownerAccount: account?.accountKey || '',
            ownerLogin: account?.login || '',
            loginOnly,
            createdAt: now
        };
        room.signature = metadataSignature(code, room).toString('hex');
        const result = await db.ref(ROOT + '/rooms/' + code).transaction(current => current ? undefined : room, undefined, false);
        if (result.committed) {
            const metaVersion = randomBytes(8).toString('hex');
            if (announcement || loginOnly) {
                await db.ref(`${ROOT}/content/${code}/meta`).set({
                    title,
                    announcement,
                    loginOnly,
                    pinnedKey: '',
                    pinnedText: '',
                    pinnedBy: '',
                    version: metaVersion
                });
            }
            await recordUserRoom(db, account, code, title, expiresAt, Boolean(passwordHash), 'owner', now);
            return {
                code,
                title,
                expiresAt,
                private: Boolean(passwordHash),
                loginOnly,
                announcement,
                pinnedKey: '',
                pinnedText: '',
                pinnedBy: '',
                metaVersion,
                role: 'owner',
                verified: Boolean(account),
                fingerprint: roomFingerprint(code, room),
                token: membership(code, room, body.member).toString('hex')
            };
        }
    }
    throw new ChatError(503, '暂时无法分配房间号，请重试。');
}

async function cleanup(db, now) {
    const snapshot = await db.ref(ROOT + '/rooms').orderByChild('expiresAt').endAt(now).limitToFirst(250).once('value');
    const removals = {};
    snapshot.forEach(room => {
        removals['rooms/' + room.key] = null;
        removals['content/' + room.key] = null;
        removals['presence/' + room.key] = null;
        liveMembers.delete(room.key);
        liveTyping.delete(room.key);
    });
    if (Object.keys(removals).length) await db.ref(ROOT).update(removals);
    return { removed: snapshot.numChildren() };
}

function messageValue(value, member, account, role, now) {
    if (!value || typeof value !== 'object') throw new ChatError(400, '消息格式无效。');
    const text = typeof value.text === 'string' ? value.text.trim().slice(0, 3200) : '';
    const nickname = typeof value.nickname === 'string' ? value.nickname.trim().slice(0, 32) : '';
    const taskTitle = typeof value.task?.title === 'string' ? value.task.title.trim().slice(0, 160) : '';
    const image = safeImageUrl(value.image);

    // Optional Poll
    let poll = null;
    if (value.poll && typeof value.poll === 'object') {
        const question = typeof value.poll.question === 'string' ? value.poll.question.trim().slice(0, 120) : '';
        const rawOptions = Array.isArray(value.poll.options) ? value.poll.options : [];
        const options = rawOptions
            .map((opt) => String(opt || '').trim().slice(0, 60))
            .filter(Boolean)
            .slice(0, 6);
        if (question && options.length >= 2) {
            poll = { question, options, multi: Boolean(value.poll.multi), votes: {} };
        }
    }

    if (!nickname || (!text && !taskTitle && !image && !poll)) {
        throw new ChatError(400, '请填写昵称与消息内容。');
    }

    const color = /^#[a-f\d]{6}$/i.test(value.color) ? value.color : '#5874dd';
    const message = {
        text,
        nickname,
        color,
        avatarUrl: safeAvatar(value.avatarUrl),
        sender: member,
        timestamp: now,
        verified: Boolean(account),
        accountLogin: account?.login || '',
        accountKey: account?.accountKey || '',
        role
    };

    if (taskTitle) message.task = { title: taskTitle, done: false };
    if (poll) message.poll = poll;
    if (image) {
        message.image = image;
        message.imageWidth = Math.min(2400, Math.max(1, Number(value.imageWidth) || 1));
        message.imageHeight = Math.min(2400, Math.max(1, Number(value.imageHeight) || 1));
    }
    if (value.burn === true || (value.burn && typeof value.burn === 'object')) {
        const seconds = Math.min(60, Math.max(5, Number(value.burn?.seconds) || 15));
        message.burn = { seconds, burned: false };
    }
    if (keyPattern.test(value.reply?.id || '')) {
        message.reply = {
            id: value.reply.id,
            name: String(value.reply.name || '').slice(0, 32),
            text: String(value.reply.text || '').slice(0, 120)
        };
    }
    if (Array.isArray(value.mentions) && value.mentions.length) {
        message.mentions = value.mentions
            .map((m) => String(m || '').trim().slice(0, 32))
            .filter(Boolean)
            .slice(0, 10);
    }
    return message;
}

function sanitizeOutgoingMessage(value) {
    if (!value || typeof value !== 'object') return value;
    const { accountKey, ...rest } = value;
    return rest;
}

async function history(content, code, before) {
    const root = content.child('messages').orderByKey();
    const query = before ? root.endBefore(before) : root;
    const snapshot = await query.limitToLast(50).once('value');
    const items = [];
    const encrypted = [];
    snapshot.forEach(child => { encrypted.push([child.key, child.val()]); });
    let batchSize = 0;
    for (const [key, data] of encrypted.reverse()) {
        if (typeof data !== 'string') continue;
        batchSize += data.length;
        if (batchSize > MAX_BATCH_CHARS) break;
        const value = unseal(code, key, data);
        if (value) items.push([key, sanitizeOutgoingMessage(value)]);
    }
    return { items: items.reverse(), hasMore: snapshot.numChildren() === 50 };
}

async function onlineCount(presence, member, now) {
    const expired = now - PRESENCE_TTL;
    const active = await presence.transaction(current => {
        const members = Object.fromEntries(Object.entries(current || {}).filter(([, seen]) => Number.isSafeInteger(seen) && seen > expired));
        members[member] = now;
        return members;
    }, undefined, false);
    return active.snapshot.numChildren();
}

async function handle(db, req, body, now) {
    const { code, member, action } = body;
    const account = resolveAccount(req);

    if (!memberPattern.test(member || '')) throw new ChatError(400, '浏览器会话无效，请刷新页面。');

    if (action === 'my-rooms') {
        if (!account) return { rooms: [], verified: false };
        const snap = await db.ref(`${ROOT}/user_rooms/${account.accountKey}`).once('value');
        const raw = snap.val() || {};
        const list = Object.values(raw)
            .filter((item) => item && typeof item === 'object' && Number(item.expiresAt) > now && roomPattern.test(item.code || ''))
            .sort((a, b) => (b.lastVisited || 0) - (a.lastVisited || 0))
            .slice(0, 30);
        return { rooms: list, verified: true, login: account.login };
    }

    if (action === 'create') return createRoom(db, req, body, account, now);
    if (!roomPattern.test(code || '')) throw new ChatError(400, '请输入有效房间号。');

    const ref = db.ref(ROOT);
    const room = (await ref.child('rooms/' + code).once('value')).val();
    if (!room || !matches(metadataSignature(code, room), room.signature)) throw new ChatError(404, '房间不存在或已到期。');
    if (room.expiresAt <= now) {
        await ref.update({ ['rooms/' + code]: null, ['content/' + code]: null, ['presence/' + code]: null });
        liveMembers.delete(code);
        liveTyping.delete(code);
        throw new ChatError(410, '房间已到期，聊天记录已物理清除。');
    }

    const content = ref.child('content/' + code);
    const presence = ref.child('presence/' + code);
    const rawMeta = (await content.child('meta').once('value')).val();
    const roomMeta = cleanRoomMeta(rawMeta, room);
    const role = isOwner(room, member, account) ? 'owner' : 'member';

    if (roomMeta.loginOnly && !account) {
        throw new ChatError(401, '该房间仅限已登录博客账号进入，请先登录。', { requireLogin: true });
    }

    const expected = membership(code, room, member);
    const authorized = matches(expected, body.token);
    if (action === 'join') {
        if (!authorized && room.passwordHash) {
            const password = passwordInput(body.password ?? '');
            if (!password) throw new ChatError(401, '该房间需要口令。');
            await checkQuota(req, 'join', 80, 120, 3000);
            if (!matches(await derivePassword(password, room.salt, 32), room.passwordHash)) throw new ChatError(403, '房间口令不正确。');
        }
        await recordUserRoom(db, account, code, roomMeta.title, room.expiresAt, Boolean(room.passwordHash), role, now);
        return {
            code,
            title: roomMeta.title,
            expiresAt: room.expiresAt,
            private: Boolean(room.passwordHash),
            loginOnly: roomMeta.loginOnly,
            announcement: roomMeta.announcement,
            pinnedKey: roomMeta.pinnedKey,
            pinnedText: roomMeta.pinnedText,
            pinnedBy: roomMeta.pinnedBy,
            metaVersion: roomMeta.version,
            role,
            verified: Boolean(account),
            fingerprint: roomFingerprint(code, room),
            token: expected.toString('hex')
        };
    }

    if (!authorized) throw new ChatError(401, '请重新加入房间。');
    const chatChannel = `chat-room:${code}`;

    if (action === 'leave') {
        removeLiveMember(code, member);
        await presence.child(member).remove();
        notifyKey(chatChannel);
        return { ok: true };
    }

    if (action === 'typing') {
        const nickname = typeof body.nickname === 'string' ? body.nickname.trim().slice(0, 32) : '';
        let map = liveTyping.get(code);
        if (!map) {
            map = new Map();
            liveTyping.set(code, map);
        }
        if (body.active && nickname) {
            map.set(member, { nickname, at: now });
        } else {
            map.delete(member);
        }
        notifyKey(chatChannel);
        return { ok: true };
    }

    if (action === 'poll') {
        const members = touchLiveMember(code, member, body.profile, account, role, now);
        const [revisionSnap, dbOnline] = await Promise.all([
            content.child('revision').once('value'),
            onlineCount(presence, member, now)
        ]);
        let currentRev = revisionSnap.val() || '';
        let currentMeta = roomMeta;
        let typing = activeTypingList(code, member, now);
        const clientTypingSig = String(body.typingSig || '');
        const hasImmediateChange =
            currentRev !== (body.revision || '') ||
            currentMeta.version !== (body.metaVersion || '') ||
            typing.join(',') !== clientTypingSig;

        if (!hasImmediateChange) {
            const woke = await waitForKey(chatChannel, 12_000);
            if (woke) {
                const [nextRevSnap, nextMetaSnap] = await Promise.all([
                    content.child('revision').once('value'),
                    content.child('meta').once('value')
                ]);
                currentRev = nextRevSnap.val() || '';
                currentMeta = cleanRoomMeta(nextMetaSnap.val(), room);
                typing = activeTypingList(code, member, now);
            }
        }
        const latestMembers = touchLiveMember(code, member, body.profile, account, role, Date.now());
        const online = Math.max(dbOnline, latestMembers.length);
        return {
            online,
            members: latestMembers,
            typing,
            revision: currentRev,
            metaVersion: currentMeta.version,
            roomMeta: currentMeta.version !== (body.metaVersion || '') ? currentMeta : null,
            ...(currentRev === (body.revision || '') ? { items: null } : await history(content, code))
        };
    }

    if (action === 'history' && keyPattern.test(body.before || '')) {
        return history(content, code, body.before);
    }

    if (action === 'read' && keyPattern.test(body.key || '')) {
        const snapshot = await content.child('messages/' + body.key).once('value');
        const value = unseal(code, body.key, snapshot.val());
        if (!value) throw new ChatError(404, '原消息已不可用。');
        return { item: [body.key, sanitizeOutgoingMessage(value)] };
    }

    if (action === 'send') {
        checkSendRate(account ? `u:${account.accountKey}` : `m:${member}`, now);
        const message = messageValue(body.message, member, account, role, now);
        const key = content.child('messages').push().key;
        liveTyping.get(code)?.delete(member);
        await content.update({ ['messages/' + key]: seal(code, key, message), revision: key });
        notifyKey(chatChannel);
        return { item: [key, sanitizeOutgoingMessage(message)] };
    }

    if (action === 'recall' && keyPattern.test(body.key || '')) {
        const nickname = typeof body.nickname === 'string' ? body.nickname.trim().slice(0, 32) : '成员';
        const messageRef = content.child('messages/' + body.key);
        const snap = await messageRef.once('value');
        const existing = unseal(code, body.key, snap.val());
        if (!existing) throw new ChatError(404, '消息不存在或已删除。');
        if (existing.recalled) return { item: [body.key, sanitizeOutgoingMessage(existing)] };

        const isSelf = existing.sender === member || (account && existing.accountKey && existing.accountKey === account.accountKey);
        const maxAge = account ? 5 * 60_000 : 2 * 60_000;
        if (role !== 'owner') {
            if (!isSelf) throw new ChatError(403, '只能撤回自己发送的消息。');
            if (now - Number(existing.timestamp || 0) > maxAge) {
                throw new ChatError(403, account ? '超过 5 分钟的消息无法撤回。' : '访客仅支持撤回 2 分钟内的消息（登录可延长至 5 分钟）。');
            }
        }
        const recalledMsg = {
            recalled: true,
            recalledBy: role === 'owner' && !isSelf ? `${nickname}（房主）` : existing.nickname,
            recalledAt: now,
            nickname: existing.nickname,
            sender: existing.sender,
            timestamp: existing.timestamp
        };
        await content.update({
            ['messages/' + body.key]: seal(code, body.key, recalledMsg),
            revision: randomBytes(12).toString('hex')
        });
        notifyKey(chatChannel);
        return { item: [body.key, sanitizeOutgoingMessage(recalledMsg)] };
    }

    if (action === 'react' && keyPattern.test(body.key || '')) {
        const emoji = typeof body.emoji === 'string' ? body.emoji.trim() : '';
        if (!emoji || emoji.length > 8) throw new ChatError(400, '无效的表情回应。');
        const actor = account ? `u:${account.accountKey.slice(0, 12)}` : `m:${member.slice(0, 12)}`;
        const messageRef = content.child('messages/' + body.key);
        await messageRef.once('value');
        const result = await messageRef.transaction((current) => {
            const value = unseal(code, body.key, current);
            if (!value || value.recalled || value.burn?.burned) return;
            const reactions = value.reactions && typeof value.reactions === 'object' ? { ...value.reactions } : {};
            const list = Array.isArray(reactions[emoji]) ? [...reactions[emoji]] : [];
            const idx = list.indexOf(actor);
            if (idx >= 0) {
                list.splice(idx, 1);
                if (list.length) reactions[emoji] = list;
                else delete reactions[emoji];
            } else {
                if (!reactions[emoji] && Object.keys(reactions).length >= 12) return;
                list.push(actor);
                reactions[emoji] = list;
            }
            return seal(code, body.key, { ...value, reactions });
        }, undefined, false);
        const stored = result.committed ? result.snapshot : await messageRef.once('value');
        const value = unseal(code, body.key, stored.val());
        if (!value) throw new ChatError(404, '消息不可用。');
        if (result.committed) {
            await content.child('revision').set(randomBytes(12).toString('hex'));
            notifyKey(chatChannel);
        }
        return { item: [body.key, sanitizeOutgoingMessage(value)] };
    }

    if (action === 'vote' && keyPattern.test(body.key || '') && Number.isInteger(body.optionIndex)) {
        const actor = account ? `u:${account.accountKey.slice(0, 12)}` : `m:${member.slice(0, 12)}`;
        const messageRef = content.child('messages/' + body.key);
        await messageRef.once('value');
        const result = await messageRef.transaction((current) => {
            const value = unseal(code, body.key, current);
            if (!value?.poll || !Array.isArray(value.poll.options)) return;
            if (body.optionIndex < 0 || body.optionIndex >= value.poll.options.length) return;
            const votes = value.poll.votes && typeof value.poll.votes === 'object' ? { ...value.poll.votes } : {};
            if (value.poll.multi) {
                const prev = Array.isArray(votes[actor]) ? [...votes[actor]] : [];
                const idx = prev.indexOf(body.optionIndex);
                if (idx >= 0) prev.splice(idx, 1);
                else prev.push(body.optionIndex);
                votes[actor] = prev;
            } else {
                const prev = Array.isArray(votes[actor]) ? votes[actor] : [];
                votes[actor] = prev[0] === body.optionIndex ? [] : [body.optionIndex];
            }
            return seal(code, body.key, { ...value, poll: { ...value.poll, votes } });
        }, undefined, false);
        const stored = result.committed ? result.snapshot : await messageRef.once('value');
        const value = unseal(code, body.key, stored.val());
        if (!value?.poll) throw new ChatError(404, '投票不可用。');
        if (result.committed) {
            await content.child('revision').set(randomBytes(12).toString('hex'));
            notifyKey(chatChannel);
        }
        return { item: [body.key, sanitizeOutgoingMessage(value)] };
    }

    if (action === 'burn' && keyPattern.test(body.key || '')) {
        const messageRef = content.child('messages/' + body.key);
        await messageRef.once('value');
        const result = await messageRef.transaction((current) => {
            const value = unseal(code, body.key, current);
            if (!value?.burn || value.burn.burned) return;
            const burned = {
                nickname: value.nickname,
                color: value.color,
                avatarUrl: value.avatarUrl,
                sender: value.sender,
                timestamp: value.timestamp,
                verified: value.verified,
                accountLogin: value.accountLogin,
                role: value.role,
                text: '',
                burn: { seconds: value.burn.seconds, burned: true, burnedAt: now }
            };
            return seal(code, body.key, burned);
        }, undefined, false);
        const stored = result.committed ? result.snapshot : await messageRef.once('value');
        const value = unseal(code, body.key, stored.val());
        if (!value) throw new ChatError(404, '消息不可用。');
        if (result.committed) {
            await content.child('revision').set(randomBytes(12).toString('hex'));
            notifyKey(chatChannel);
        }
        return { item: [body.key, sanitizeOutgoingMessage(value)] };
    }

    if (action === 'task' && keyPattern.test(body.key || '') && typeof body.done === 'boolean') {
        const nickname = typeof body.nickname === 'string' ? body.nickname.trim().slice(0, 32) : '';
        if (!nickname) throw new ChatError(400, '请先设置昵称。');
        const messageRef = content.child('messages/' + body.key);
        await messageRef.once('value');
        const result = await messageRef.transaction(current => {
            const value = unseal(code, body.key, current);
            if (!value?.task || value.task.done === body.done) return;
            value.task = { ...value.task, done: body.done, by: nickname };
            return seal(code, body.key, value);
        }, undefined, false);
        const stored = result.committed ? result.snapshot : await content.child('messages/' + body.key).once('value');
        const value = unseal(code, body.key, stored.val());
        if (!value?.task) throw new ChatError(404, '待办已不可用。');
        if (result.committed) {
            await content.child('revision').set(randomBytes(12).toString('hex'));
            notifyKey(chatChannel);
        }
        return { item: [body.key, sanitizeOutgoingMessage(value)] };
    }

    if (action === 'pin') {
        const hasOwner = Boolean(room.ownerAccount || room.ownerMember);
        if (hasOwner && role !== 'owner') {
            throw new ChatError(403, '仅房主可置顶或取消置顶消息。');
        }
        const key = typeof body.key === 'string' ? body.key : '';
        let pinnedText = '';
        if (key) {
            if (!keyPattern.test(key)) throw new ChatError(400, '消息标识无效。');
            const snap = await content.child('messages/' + key).once('value');
            const target = unseal(code, key, snap.val());
            if (!target || target.recalled) throw new ChatError(404, '无法置顶该消息。');
            pinnedText = String(target.text || target.task?.title || target.poll?.question || (target.image ? '[图片]' : '')).slice(0, 120);
        }
        const nextVersion = randomBytes(8).toString('hex');
        const nextMeta = {
            ...roomMeta,
            pinnedKey: key,
            pinnedText,
            pinnedBy: key ? String(body.nickname || '房主').slice(0, 32) : '',
            version: nextVersion
        };
        await content.child('meta').set(nextMeta);
        notifyKey(chatChannel);
        return { roomMeta: nextMeta };
    }

    if (action === 'update-room') {
        if (role !== 'owner') throw new ChatError(403, '仅房主可修改房间设置。');
        const nextTitle = typeof body.title === 'string' && body.title.trim() ? body.title.trim().slice(0, 40) : roomMeta.title;
        const nextAnnouncement = typeof body.announcement === 'string' ? body.announcement.trim().slice(0, 300) : roomMeta.announcement;
        const nextLoginOnly = typeof body.loginOnly === 'boolean' ? (body.loginOnly && Boolean(account)) : roomMeta.loginOnly;
        const nextVersion = randomBytes(8).toString('hex');
        const nextMeta = {
            ...roomMeta,
            title: nextTitle,
            announcement: nextAnnouncement,
            loginOnly: nextLoginOnly,
            version: nextVersion
        };
        await content.child('meta').set(nextMeta);
        notifyKey(chatChannel);
        return { roomMeta: nextMeta };
    }

    if (action === 'destroy') {
        if (role !== 'owner') throw new ChatError(403, '仅房主可销毁房间。');
        await ref.update({
            ['rooms/' + code]: null,
            ['content/' + code]: null,
            ['presence/' + code]: null
        });
        liveMembers.delete(code);
        liveTyping.delete(code);
        notifyKey(chatChannel);
        return { destroyed: true };
    }

    throw new ChatError(400, '聊天室操作无效。');
}

export default async function handler(req, res) {
    const now = Date.now();
    const origin = req.headers.origin;
    if (SITE_ORIGINS.includes(origin)) {
        res.setHeader('Access-Control-Allow-Origin', origin);
        res.setHeader('Access-Control-Allow-Credentials', 'true');
    }
    res.setHeader('Vary', 'Origin');
    res.setHeader('Access-Control-Allow-Methods', 'POST, OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization');
    res.setHeader('Cache-Control', 'no-store');
    try {
        if (req.method === 'GET' && process.env.CRON_SECRET && req.headers.authorization === 'Bearer ' + process.env.CRON_SECRET) {
            return res.status(200).json(await cleanup(getDatabase(), now));
        }
        if (!SITE_ORIGINS.includes(origin)) throw new ChatError(403, '请求来源不受支持。');
        if (req.method === 'OPTIONS') return res.status(204).end();
        if (req.method !== 'POST') throw new ChatError(405, '请求方法不受支持。');
        const body = req.body;
        if (!body || typeof body !== 'object' || Array.isArray(body) || JSON.stringify(body).length > 260000) {
            throw new ChatError(400, '聊天室请求格式无效。');
        }
        return res.status(200).json(await handle(getDatabase(), req, body, now));
    } catch (error) {
        if (error instanceof ChatError) {
            return res.status(error.status).json({ error: error.message, ...(error.extra || {}) });
        }
        console.error('Managed chat request failed', error.name, error.code || '');
        return res.status(503).json({ error: '聊天室服务暂不可用，请稍后重试。' });
    }
}
