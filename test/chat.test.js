'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const { containsProfanity, maskProfanity } = require('../server/chat/profanity');
const { createChatService } = require('../server/chat/chatService');
const { silentLogger } = require('./helpers');

test('profanity filter does not flag everyday footy chat', () => {
    for (const ok of ['two goals in a minute', 'what a cracker', 'Jewell kicked it', 'Collingwood v Hawthorn', 'cocooned', 'raccoon']) {
        assert.equal(containsProfanity(ok), false, ok);
        assert.equal(maskProfanity(ok), ok);
    }
});

test('profanity filter catches slurs, substitutions and spacing', () => {
    assert.equal(containsProfanity('you w0g'), true);
    assert.equal(containsProfanity('F4G'), true);
    assert.equal(containsProfanity('f a g'), true);
    assert.equal(containsProfanity('half caste'), true);
    assert.equal(maskProfanity('you w0g mate'), 'you *** mate');
    assert.equal(maskProfanity('f a g'), '*****');
});

function memoryStore() {
    const data = new Map();
    return { async read(k) { return data.get(k) ?? null; }, async write(k, v) { data.set(k, structuredClone(v)); }, data };
}

test('chat identities are issued by the server and persisted', async () => {
    const store = memoryStore();
    const chat = createChatService({ store, logger: silentLogger });
    await chat.load();
    const a = await chat.identify();
    assert.ok(a.token.length >= 24);
    assert.deepEqual(await chat.identify(a.token), a);
    assert.equal((await chat.identify('forged-token')).token === 'forged-token', false);

    const reloaded = createChatService({ store, logger: silentLogger });
    await reloaded.load();
    assert.deepEqual(await reloaded.identify(a.token), a);
});

test('renaming validates format, profanity and uniqueness', async () => {
    const chat = createChatService({ store: memoryStore(), logger: silentLogger });
    const a = await chat.identify();
    const b = await chat.identify();
    await chat.rename(a.token, 'PiesFan', 'CD_M1');
    await assert.rejects(chat.rename(b.token, 'piesfan'), { status: 409 });
    await assert.rejects(chat.rename(b.token, '<script>'), { status: 400 });
    await assert.rejects(chat.rename(b.token, 'ab'), { status: 400 });
    await assert.rejects(chat.rename(b.token, 'w0g'), { status: 400 });
    await assert.rejects(chat.rename('nope', 'Someone'), { status: 401 });
    // The old name is released.
    await chat.rename(a.token, 'HawksFan');
    await chat.rename(b.token, 'PiesFan');
    assert.equal(chat.messages('CD_M1')[0].system, true);
});

test('posting attributes messages server-side, masks and rate-limits', async () => {
    let t = 0;
    const chat = createChatService({ store: memoryStore(), now: () => t, logger: silentLogger });
    const { token, username } = await chat.identify();
    chat.post(token, 'CD_M1', '  hello  ');
    const [msg] = chat.messages('CD_M1');
    assert.equal(msg.user, username);
    assert.equal(msg.text, 'hello');

    assert.throws(() => chat.post(token, 'CD_M1', ''), { status: 400 });
    assert.throws(() => chat.post(token, 'CD_M1', 'x'.repeat(101)), { status: 400 });
    assert.throws(() => chat.post('forged', 'CD_M1', 'hi'), { status: 401 });

    for (let i = 0; i < 4; i++) chat.post(token, 'CD_M1', `msg ${i}`);
    assert.throws(() => chat.post(token, 'CD_M1', 'spam'), { status: 429 });
    t += 10_001;
    chat.post(token, 'CD_M1', 'later');

    for (let i = 0; i < 120; i++) { t += 3_000; chat.post(token, 'CD_M2', `m${i}`); }
    assert.equal(chat.messages('CD_M2').length, 100);
    assert.equal(chat.messages('CD_M2').at(-1).text, 'm119');
});
