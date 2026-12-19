'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const os = require('os');
const path = require('path');
const fs = require('fs/promises');

const { createApp } = require('../server/app');
const { createSeasonService } = require('../server/services/seasonService');
const { createMatchService } = require('../server/services/matchService');
const { createChatService } = require('../server/chat/chatService');
const { createJsonStore } = require('../server/store/jsonStore');
const { realMatch, MATCH_ID, silentLogger, fixture } = require('./helpers');

async function startServer(options = {}) {
    const real = realMatch();
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'footylive-app-'));
    const api = {
        calls: 0,
        async listPremiershipSeasons() { return [{ id: 85, year: 2026, providerId: 'CD_S2026014', name: '2026 Toyota AFL Premiership' }]; },
        async listSeasonMatches() { return [real.match]; },
        async getMatchItem() { this.calls++; return real.matchItem; },
        async getPlayerStats() { return real.playerStats; },
    };
    const config = { preseasonLeadDays: 30, roundSwitchDays: 4, seasonYear: null };
    const seasonService = createSeasonService({ api, config, logger: silentLogger });
    if (options.loadSeason !== false) await seasonService.refresh();
    const fantasy = { get: async () => real.fantasyPlayers };
    const matchService = createMatchService({ api, fantasy, store: createJsonStore(path.join(dir, 'm')), seasonService, logger: silentLogger });
    const chatService = createChatService({ store: createJsonStore(dir), logger: silentLogger });
    const notifications = [];
    const app = createApp({ seasonService, matchService, chatService, notify: n => notifications.push(n) });
    const server = await new Promise(resolve => { const s = app.listen(0, () => resolve(s)); });
    const base = `http://127.0.0.1:${server.address().port}`;
    return {
        base, api, notifications,
        get: p => fetch(base + p, { redirect: 'manual' }),
        post: (p, body) => fetch(base + p, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }),
        async close() { await new Promise(r => server.close(r)); await fs.rm(dir, { recursive: true }); },
    };
}

test('pages and static files are served, server code is not', async t => {
    const s = await startServer();
    t.after(() => s.close());
    assert.equal((await s.get('/')).status, 302);
    assert.equal((await s.get('/fixture')).status, 200);
    assert.equal((await s.get(`/fixture/${MATCH_ID}`)).status, 200);
    assert.equal((await s.get('/fixture/not-a-match')).status, 302);
    assert.equal((await s.get('/js/common.js')).status, 200);
    for (const p of ['/server/app.js', '/package.json', '/.env', '/data/identities.json', '/legacy/fetch-method/server.js', '/%2e%2e/package.json']) {
        assert.equal((await s.get(p)).status, 404, p);
    }
});

test('season, round and match endpoints', async t => {
    const s = await startServer();
    t.after(() => s.close());
    const season = await (await s.get('/api/season')).json();
    assert.equal(season.season.year, 2026);
    assert.equal(season.currentRound, 8);

    const round = await (await s.get('/api/rounds/8')).json();
    assert.equal(round.games[0].link, MATCH_ID);
    assert.equal((await s.get('/api/rounds/99')).status, 404);
    assert.equal((await s.get('/api/rounds/abc')).status, 404);

    const match = await (await s.get(`/api/matches/${MATCH_ID}`)).json();
    assert.equal(match.players.length, 46);
    assert.equal(match.game.team0, 'Collingwood');

    // A finished match is fetched once, then served from the cache.
    await s.get(`/api/matches/${MATCH_ID}`);
    assert.equal(s.api.calls, 1);

    assert.equal((await s.get('/api/matches/..%2F..%2Fpackage')).status, 400);
    assert.equal((await s.get('/api/matches/CD_M99999')).status, 404);
    assert.deepEqual(await (await s.get(`/api/matches/${MATCH_ID}/timeline/A.Anderson-41`)).json(), []);
});

test('API answers 503 until the fixture has loaded, but chat still works', async t => {
    const s = await startServer({ loadSeason: false });
    t.after(() => s.close());
    assert.equal((await s.get('/api/season')).status, 503);
    assert.equal((await s.post('/api/chat/identity', {})).status, 200);
});

test('chat flow over HTTP', async t => {
    const s = await startServer();
    t.after(() => s.close());
    const { token, username } = await (await s.post('/api/chat/identity', {})).json();

    assert.equal((await s.post(`/api/chat/${MATCH_ID}`, { token, text: '<b>hi</b>' })).status, 201);
    const messages = await (await s.get(`/api/chat/${MATCH_ID}`)).json();
    assert.equal(messages[0].user, username);
    assert.equal(messages[0].text, '<b>hi</b>', 'stored as text; the client renders it with textContent');
    assert.deepEqual(s.notifications.at(-1), { type: 'chat', link: MATCH_ID });

    assert.equal((await s.post(`/api/chat/${MATCH_ID}`, { token: 'forged', text: 'x' })).status, 401);
    assert.equal((await s.post('/api/chat/bad-link', { token, text: 'x' })).status, 400);
    const bad = await fetch(`${s.base}/api/chat/${MATCH_ID}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{nope' });
    assert.equal(bad.status, 400);

    const renamed = await s.post('/api/chat/username', { token, username: 'PiesFan', link: MATCH_ID });
    assert.deepEqual(await renamed.json(), { username: 'PiesFan' });
});

test('fixture files are valid JSON', () => {
    assert.ok(fixture(`match-${MATCH_ID}.json`).providerId);
});

test('security headers, health check, unknown chat rooms and identity rate limit', async t => {
    const s = await startServer();
    t.after(() => s.close());
    const page = await s.get('/fixture');
    assert.match(page.headers.get('content-security-policy'), /default-src 'self'/);
    assert.equal(page.headers.get('x-content-type-options'), 'nosniff');
    assert.equal(page.headers.get('x-powered-by'), null);
    assert.deepEqual(await (await s.get('/healthz')).json(), { ok: true, seasonLoaded: true });

    const { token } = await (await s.post('/api/chat/identity', {})).json();
    assert.equal((await s.post('/api/chat/CD_M99999', { token, text: 'hi' })).status, 404);
    assert.equal((await s.get('/api/chat/CD_M99999')).status, 404);

    const statuses = [];
    for (let i = 0; i < 21; i++) statuses.push((await s.post('/api/chat/identity', {})).status);
    assert.equal(statuses.at(-1), 429);
});
