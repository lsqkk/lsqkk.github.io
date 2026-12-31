import test from 'node:test';
import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';
import fs from 'node:fs';
import crypto from 'node:crypto';

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'qc-test-'));
process.env.QUARK_DB_BACKEND = 'sqlite';
process.env.QUARK_API_SERVER = '1';
process.env.QUARK_SQLITE_PATH = path.join(tmpDir, 'rtdb.sqlite');
process.env.CHAT_ROOM_SECRET = 'test-chat-secret-32-chars-minimum-ok';
process.env.FIREBASE_SERVICE_ACCOUNT = 'test-quota-secret-32-chars-minimum';
process.env.USER_SESSION_SECRET = 'test-user-session-secret-minimum-32';

const { default: handler } = await import('../api/_chat-room.js');
const { issueQuotaSession } = await import('../api/_quota-session.js');

function invoke(body, { headers = {} } = {}) {
    const normalized = Object.fromEntries(Object.entries(headers).map(([k, v]) => [k.toLowerCase(), v]));
    return new Promise((resolve) => {
        const req = {
            method: 'POST',
            headers: {
                origin: 'https://lsqkk.github.io',
                'content-type': 'application/json',
                'x-real-ip': '127.0.0.1',
                ...normalized
            },
            body
        };
        const outHeaders = {};
        const res = {
            statusCode: 200,
            setHeader(k, v) { outHeaders[k.toLowerCase()] = v; },
            status(code) { this.statusCode = code; return this; },
            json(data) { resolve({ status: this.statusCode, data, headers: outHeaders }); return this; },
            end() { resolve({ status: this.statusCode, data: null, headers: outHeaders }); return this; }
        };
        void handler(req, res);
    });
}

test('Managed chat room full lifecycle: create, auth, send, react, vote, pin, burn, recall, destroy', async () => {
    const ownerMember = crypto.randomUUID();
    const guestMember = crypto.randomUUID();
    const session = issueQuotaSession('github:lsqkk', { label: 'lsqkk' });
    const authHeader = { Authorization: `Bearer ${session.token}` };

    // 1. Guest cannot create 30-day room or loginOnly room
    const guest30d = await invoke({ action: 'create', member: guestMember, title: 'Guest30d', hours: 720 });
    assert.equal(guest30d.status, 400);

    const guestLoginOnly = await invoke({ action: 'create', member: guestMember, title: 'GuestOnly', hours: 24, loginOnly: true });
    assert.equal(guestLoginOnly.status, 401);

    // 2. Logged-in user creates 30-day room with announcement & password
    const created = await invoke({
        action: 'create',
        member: ownerMember,
        title: '核心研发室',
        password: 'secret-password',
        hours: 720,
        announcement: '欢迎来到夸克研发室'
    }, { headers: authHeader });
    assert.equal(created.status, 200);
    assert.match(created.data.code, /^QC-[A-Z0-9_-]{12}$/);
    assert.equal(created.data.role, 'owner');
    assert.equal(created.data.verified, true);
    assert.equal(created.data.private, true);
    assert.equal(created.data.announcement, '欢迎来到夸克研发室');
    assert.ok(created.data.fingerprint);

    const { code, token: ownerToken } = created.data;

    // 3. Cloud room list sync for logged-in user
    const myRooms = await invoke({ action: 'my-rooms', member: ownerMember }, { headers: authHeader });
    assert.equal(myRooms.status, 200);
    assert.equal(myRooms.data.rooms.length, 1);
    assert.equal(myRooms.data.rooms[0].code, code);

    // 4. Guest joins with wrong password -> 403, correct password -> 200
    const badJoin = await invoke({ action: 'join', member: guestMember, code, password: 'wrong-password' });
    assert.equal(badJoin.status, 403);

    const okJoin = await invoke({ action: 'join', member: guestMember, code, password: 'secret-password' });
    assert.equal(okJoin.status, 200);
    assert.equal(okJoin.data.role, 'member');
    assert.equal(okJoin.data.verified, false);
    const guestToken = okJoin.data.token;

    // 5. Owner sends a message with poll and verified badge
    const sentPoll = await invoke({
        action: 'send',
        member: ownerMember,
        code,
        token: ownerToken,
        message: {
            nickname: 'Quark',
            text: '投票测试',
            poll: { question: '喝什么？', options: ['咖啡', '乌龙茶'], multi: false }
        }
    }, { headers: authHeader });
    assert.equal(sentPoll.status, 200);
    const [pollKey, pollMsg] = sentPoll.data.item;
    assert.equal(pollMsg.verified, true);
    assert.equal(pollMsg.accountLogin, 'lsqkk');
    assert.equal(pollMsg.role, 'owner');

    // 6. Guest votes on poll and reacts
    const voted = await invoke({ action: 'vote', member: guestMember, code, token: guestToken, key: pollKey, optionIndex: 1 });
    assert.equal(voted.status, 200);
    assert.equal(Object.keys(voted.data.item[1].poll.votes).length, 1);

    const reacted = await invoke({ action: 'react', member: guestMember, code, token: guestToken, key: pollKey, emoji: '👍' });
    assert.equal(reacted.status, 200);
    assert.equal(reacted.data.item[1].reactions['👍'].length, 1);

    // 7. Owner pins message; guest cannot pin
    const guestPin = await invoke({ action: 'pin', member: guestMember, code, token: guestToken, key: pollKey });
    assert.equal(guestPin.status, 403);

    const ownerPin = await invoke({ action: 'pin', member: ownerMember, code, token: ownerToken, key: pollKey, nickname: 'Quark' }, { headers: authHeader });
    assert.equal(ownerPin.status, 200);
    assert.equal(ownerPin.data.roomMeta.pinnedKey, pollKey);

    // 8. Burn-after-reading message
    const burnSent = await invoke({
        action: 'send',
        member: guestMember,
        code,
        token: guestToken,
        message: { nickname: '访客A', text: '一次性口令1234', burn: { seconds: 10 } }
    });
    assert.equal(burnSent.status, 200);
    const [burnKey] = burnSent.data.item;
    const burned = await invoke({ action: 'burn', member: ownerMember, code, token: ownerToken, key: burnKey }, { headers: authHeader });
    assert.equal(burned.status, 200);
    assert.equal(burned.data.item[1].burn.burned, true);
    assert.equal(burned.data.item[1].text, '');

    // 9. Recall message
    const recalled = await invoke({ action: 'recall', member: ownerMember, code, token: ownerToken, key: pollKey, nickname: 'Quark' }, { headers: authHeader });
    assert.equal(recalled.status, 200);
    assert.equal(recalled.data.item[1].recalled, true);

    // 10. Typing & Poll returns live members
    const typ = await invoke({ action: 'typing', member: guestMember, code, token: guestToken, active: true, nickname: '访客A' });
    assert.equal(typ.status, 200);

    const polled = await invoke({
        action: 'poll',
        member: ownerMember,
        code,
        token: ownerToken,
        revision: '',
        profile: { nickname: 'Quark', color: '#3b82f6' }
    }, { headers: authHeader });
    assert.equal(polled.status, 200);
    assert.ok(polled.data.members.some((m) => m.nickname === 'Quark' && m.verified));
    assert.ok(polled.data.typing.includes('访客A'));

    // 11. Destroy room (guest denied, owner succeeds)
    const guestDestroy = await invoke({ action: 'destroy', member: guestMember, code, token: guestToken });
    assert.equal(guestDestroy.status, 403);

    const ownerDestroy = await invoke({ action: 'destroy', member: ownerMember, code, token: ownerToken }, { headers: authHeader });
    assert.equal(ownerDestroy.status, 200);
    assert.equal(ownerDestroy.data.destroyed, true);

    const afterDestroy = await invoke({ action: 'join', member: ownerMember, code, token: ownerToken }, { headers: authHeader });
    assert.equal(afterDestroy.status, 404);

    try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch {}
});
