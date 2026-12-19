'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const os = require('os');
const path = require('path');
const fs = require('fs/promises');

const { createApp } = require('../server/app');
const { createSeasonService } = require('../server/core/seasonService');
const { createMatchService } = require('../server/core/matchService');
const { createChatService } = require('../server/chat/chatService');
const { createJsonStore } = require('../server/store/jsonStore');
const { createAflSport } = require('../server/sports/afl');
const { createNrlSport } = require('../server/sports/nrl');
const { realMatch, realNrlMatch, MATCH_ID, NRL_MATCH_ID, silentLogger, fixture } = require('./helpers');

async function startServer(options = {}) {
    const real = realMatch();
    const nrl = realNrlMatch();
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'footylive-app-'));

    const aflApi = {
        calls: 0,
        async listPremiershipSeasons() { return [{ id: 85, year: 2026, providerId: 'CD_S2026014', name: '2026 Toyota AFL Premiership' }]; },
        async listSeasonMatches() { return [real.match]; },
        async getMatchItem() { this.calls++; return real.matchItem; },
        async getPlayerStats() { return real.playerStats; },
    };
    const nrlApi = {
        async listSeasons() { return [{ id: 2026, year: 2026, name: '2026 Telstra Premiership' }]; },
        async listSeasonFixtures() {
            return nrl.draw.fixtures.map(fixtureRaw => ({ round: { number: 27, name: 'Round 27' }, fixture: fixtureRaw }));
        },
        async getMatch(url) {
            assert.equal(url, nrl.fixture.raw.matchCentreUrl);
            return nrl.match;
        },
    };

    const adapters = [
        createAflSport({ api: aflApi, fantasy: { get: async () => real.fantasyPlayers } }),
        createNrlSport({ api: nrlApi, fantasy: { get: async () => nrl.fantasyPlayers } }),
    ];
    const config = { preseasonLeadDays: 30, roundSwitchDays: 4, seasonYear: null };
    const sports = new Map();
    for (const sport of adapters) {
        const seasonService = createSeasonService({ sport, config, logger: silentLogger });
        if (options.loadSeason !== false) await seasonService.refresh();
        const matchService = createMatchService({ sport, store: createJsonStore(path.join(dir, sport.id)), seasonService, logger: silentLogger });
        sports.set(sport.id, { sport, seasonService, matchService });
    }
    const chatService = createChatService({ store: createJsonStore(dir), logger: silentLogger });
    const notifications = [];
    const app = createApp({ sports, chatService, notify: n => notifications.push(n) });
    const server = await new Promise(resolve => { const s = app.listen(0, () => resolve(s)); });
    const base = `http://127.0.0.1:${server.address().port}`;
    return {
        base, aflApi, notifications,
        get: p => fetch(base + p, { redirect: 'manual' }),
        post: (p, body) => fetch(base + p, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }),
        async close() { await new Promise(r => server.close(r)); await fs.rm(dir, { recursive: true }); },
    };
}

test('pages and static files are served, server code is not', async t => {
    const s = await startServer();
    t.after(() => s.close());
    const home = await s.get('/');
    assert.equal(home.status, 302);
    assert.equal(home.headers.get('location'), '/afl');
    assert.equal((await s.get('/afl')).status, 200);
    assert.equal((await s.get('/nrl')).status, 200);
    assert.equal((await s.get(`/afl/match/${MATCH_ID}`)).status, 200);
    assert.equal((await s.get(`/nrl/match/${NRL_MATCH_ID}`)).status, 200);
    assert.equal((await s.get('/afl/match/not-a-match')).status, 302);
    assert.equal((await s.get('/cricket')).status, 404);
    // Links from the original site still work.
    assert.equal((await s.get('/fixture')).headers.get('location'), '/afl');
    assert.equal((await s.get(`/fixture/${MATCH_ID}`)).headers.get('location'), `/afl/match/${MATCH_ID}`);
    assert.equal((await s.get('/js/common.js')).status, 200);
    for (const p of ['/server/app.js', '/package.json', '/.env', '/data/identities.json', '/legacy/fetch-method/server.js', '/%2e%2e/package.json']) {
        assert.equal((await s.get(p)).status, 404, p);
    }
});

test('AFL season, round and match endpoints', async t => {
    const s = await startServer();
    t.after(() => s.close());
    assert.deepEqual(await (await s.get('/api/sports')).json(), [{ id: 'afl', name: 'AFL' }, { id: 'nrl', name: 'NRL' }]);

    const season = await (await s.get('/api/afl/season')).json();
    assert.equal(season.season.year, 2026);
    assert.equal(season.currentRound, 8);
    assert.deepEqual(season.rounds, [{ number: 8, name: 'Round 8', abbreviation: '8' }]);

    const round = await (await s.get('/api/afl/rounds/8')).json();
    assert.equal(round.games[0].link, MATCH_ID);
    assert.equal(round.games[0].team0logo, '/svg/Collingwood.svg');
    assert.equal((await s.get('/api/afl/rounds/99')).status, 404);
    assert.equal((await s.get('/api/afl/rounds/abc')).status, 404);

    const match = await (await s.get(`/api/afl/matches/${MATCH_ID}`)).json();
    assert.equal(match.players.length, 46);
    assert.equal(match.game.team0, 'Collingwood');

    // A finished match is fetched once, then served from the cache.
    await s.get(`/api/afl/matches/${MATCH_ID}`);
    assert.equal(s.aflApi.calls, 1);

    assert.equal((await s.get('/api/afl/matches/..%2F..%2Fpackage')).status, 400);
    assert.equal((await s.get('/api/afl/matches/CD_M99999')).status, 404);
    // An NRL id is not a valid AFL id.
    assert.equal((await s.get(`/api/afl/matches/${NRL_MATCH_ID}`)).status, 400);
    assert.equal((await s.get('/api/cricket/season')).status, 404);
    assert.deepEqual(await (await s.get(`/api/afl/matches/${MATCH_ID}/timeline/A.Anderson-41`)).json(), []);
});

test('NRL season, round and match endpoints', async t => {
    const s = await startServer();
    t.after(() => s.close());
    const season = await (await s.get('/api/nrl/season')).json();
    assert.equal(season.sport.name, 'NRL');
    assert.equal(season.currentRound, 27);

    const round = await (await s.get('/api/nrl/rounds/27')).json();
    const game = round.games.find(g => g.link === NRL_MATCH_ID);
    assert.equal(game.team0, 'Bulldogs');
    assert.equal(game.team1score, 34);
    assert.match(game.team0logo, /^https:\/\/www\.nrl\.com\/\.theme\/bulldogs\/badge\.svg/);

    const match = await (await s.get(`/api/nrl/matches/${NRL_MATCH_ID}`)).json();
    assert.equal(match.game.time, 'Full Time');
    // 38 named, minus 5 reserves who never took the field.
    assert.equal(match.players.length, 33);
    assert.ok(match.players.every(p => Number.isInteger(p.supercoach) && Number.isFinite(p.fantasy)));
});

test('API answers 503 until the fixture has loaded, but chat still works', async t => {
    const s = await startServer({ loadSeason: false });
    t.after(() => s.close());
    assert.equal((await s.get('/api/afl/season')).status, 503);
    assert.equal((await s.post('/api/chat/identity', {})).status, 200);
});

test('chat flow over HTTP, with separate rooms per sport', async t => {
    const s = await startServer();
    t.after(() => s.close());
    const { token, username } = await (await s.post('/api/chat/identity', {})).json();

    assert.equal((await s.post(`/api/afl/chat/${MATCH_ID}`, { token, text: '<b>hi</b>' })).status, 201);
    const messages = await (await s.get(`/api/afl/chat/${MATCH_ID}`)).json();
    assert.equal(messages[0].user, username);
    assert.equal(messages[0].text, '<b>hi</b>', 'stored as text; the client renders it with textContent');
    assert.deepEqual(s.notifications.at(-1), { type: 'chat', sport: 'afl', link: MATCH_ID });

    assert.equal((await s.post(`/api/nrl/chat/${NRL_MATCH_ID}`, { token, text: 'up the dogs' })).status, 201);
    assert.equal((await (await s.get(`/api/nrl/chat/${NRL_MATCH_ID}`)).json()).length, 1);

    assert.equal((await s.post(`/api/afl/chat/${MATCH_ID}`, { token: 'forged', text: 'x' })).status, 401);
    assert.equal((await s.post('/api/afl/chat/bad-link', { token, text: 'x' })).status, 400);
    const bad = await fetch(`${s.base}/api/afl/chat/${MATCH_ID}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{nope' });
    assert.equal(bad.status, 400);

    const renamed = await s.post('/api/chat/username', { token, username: 'PiesFan', sport: 'afl', link: MATCH_ID });
    assert.deepEqual(await renamed.json(), { username: 'PiesFan' });
    const afterRename = await (await s.get(`/api/afl/chat/${MATCH_ID}`)).json();
    assert.equal(afterRename.at(-1).system, true);
});

test('fixture files are valid JSON', () => {
    assert.ok(fixture(`match-${MATCH_ID}.json`).providerId);
});

test('security headers, health check, unknown chat rooms and identity rate limit', async t => {
    const s = await startServer();
    t.after(() => s.close());
    const page = await s.get('/afl');
    assert.match(page.headers.get('content-security-policy'), /img-src 'self' data: https:\/\/s\.afl\.com\.au https:\/\/www\.nrl\.com/);
    assert.equal(page.headers.get('x-content-type-options'), 'nosniff');
    assert.equal(page.headers.get('x-powered-by'), null);
    assert.deepEqual(await (await s.get('/healthz')).json(), { ok: true, seasonsLoaded: { afl: true, nrl: true }, ready: true });

    const { token } = await (await s.post('/api/chat/identity', {})).json();
    assert.equal((await s.post('/api/afl/chat/CD_M99999', { token, text: 'hi' })).status, 404);
    assert.equal((await s.get('/api/afl/chat/CD_M99999')).status, 404);

    const statuses = [];
    for (let i = 0; i < 21; i++) statuses.push((await s.post('/api/chat/identity', {})).status);
    assert.equal(statuses.at(-1), 429);
});
