'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const os = require('os');
const path = require('path');
const fs = require('fs/promises');

const { fetchJson, HttpError } = require('../server/sources/http');
const { createAflApi } = require('../server/sports/afl/api');
const { createFantasyDirectory } = require('../server/sources/fantasyDirectory');
const { createJsonStore } = require('../server/store/jsonStore');
const { silentLogger } = require('./helpers');

const jsonResponse = (body, status = 200) => ({ ok: status < 400, status, json: async () => body });

test('fetchJson retries 5xx and network errors, but not 4xx', async () => {
    let calls = 0;
    const flaky = async () => (++calls < 3 ? jsonResponse({}, 503) : jsonResponse({ ok: true }));
    assert.deepEqual(await fetchJson('u', { fetchImpl: flaky, retryDelayMs: 1 }), { ok: true });
    assert.equal(calls, 3);

    calls = 0;
    const notFound = async () => { calls++; return jsonResponse({}, 404); };
    await assert.rejects(fetchJson('u', { fetchImpl: notFound, retryDelayMs: 1 }), e => e instanceof HttpError && e.status === 404);
    assert.equal(calls, 1);

    calls = 0;
    const down = async () => { calls++; throw new TypeError('fetch failed'); };
    await assert.rejects(fetchJson('u', { fetchImpl: down, retries: 1, retryDelayMs: 1 }), /fetch failed/);
    assert.equal(calls, 2);
});

function fakeFetchJson(routes) {
    const log = [];
    const fn = async (url, opts = {}) => {
        log.push({ url, opts });
        for (const [pattern, handler] of routes) {
            if (url.includes(pattern)) return handler(url, opts);
        }
        throw new Error(`unexpected ${url}`);
    };
    fn.log = log;
    return fn;
}

test('aflApi reuses its token and refreshes it after a 401', async () => {
    let tokenCount = 0;
    let rejectNext = false;
    const fetchJsonFake = fakeFetchJson([
        ['/WMCTok', () => ({ token: `t${++tokenCount}` })],
        ['/matchItem/', (url, opts) => {
            if (rejectNext) { rejectNext = false; throw new HttpError(401, url); }
            return { token: opts.headers['x-media-mis-token'] };
        }],
    ]);
    const api = createAflApi({ fetchJson: fetchJsonFake });

    const [a, b] = await Promise.all([api.getMatchItem('CD_M1'), api.getMatchItem('CD_M2')]);
    assert.equal(a.token, 't1');
    assert.equal(b.token, 't1');
    assert.equal(tokenCount, 1, 'concurrent callers share one token request');

    rejectNext = true;
    assert.equal((await api.getMatchItem('CD_M1')).token, 't2');
});

test('aflApi rejects malformed match ids before any request', async () => {
    const fetchJsonFake = fakeFetchJson([]);
    const api = createAflApi({ fetchJson: fetchJsonFake });
    assert.throws(() => api.getPlayerStats('../../etc/passwd'), /Invalid match id/);
    assert.equal(fetchJsonFake.log.length, 0);
});

test('aflApi lists premiership seasons newest first and follows match pagination', async () => {
    const api = createAflApi({
        fetchJson: fakeFetchJson([
            ['/compseasons', () => ({ compSeasons: [
                { id: 85, providerId: 'CD_S2026014', name: '2026 Toyota AFL Premiership' },
                { id: 86, providerId: 'CD_S2026264', name: '2026 AFLW' },
                { id: 102, providerId: 'CD_S2027014', name: '2027 Toyota AFL Premiership' },
            ] })],
            ['/matches', url => ({
                matches: [{ providerId: `CD_M${url.match(/page=(\d)/)[1]}` }],
                meta: { pagination: { numPages: 2 } },
            })],
        ]),
    });
    assert.deepEqual((await api.listPremiershipSeasons()).map(s => s.year), [2027, 2026]);
    assert.deepEqual((await api.listSeasonMatches(102)).map(m => m.providerId), ['CD_M0', 'CD_M1']);
});

test('fantasy directory keeps the last good copy and backs off after a failure', async () => {
    let t = 0;
    let fail = false;
    let calls = 0;
    const dir = createFantasyDirectory({
        url: 'https://example.test/players.json',
        positions: { 1: 'DEF', 2: 'MID', 3: 'RUC', 4: 'FWD' },
        ttlMs: 1000,
        now: () => t,
        logger: silentLogger,
        fetchJson: async () => {
            calls++;
            if (fail) throw new Error('down');
            return [{ id: 1, cost: 500000, positions: [2, 4], stats: { avg_points: 88.5 } }];
        },
    });
    t = 5000;
    assert.deepEqual((await dir.get()).get('1'), { id: '1', price: 500000, avg: 88.5, positions: 'MID/FWD' });

    fail = true;
    t += 2000;
    assert.equal((await dir.get()).size, 1, 'stale copy still served');
    const callsAfterFailure = calls;
    t += 1000;
    await dir.get();
    assert.equal(calls, callsAfterFailure, 'no immediate retry after a failure');
});

test('jsonStore writes atomically and rejects unsafe keys', async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'footylive-store-'));
    const store = createJsonStore(dir);
    assert.equal(await store.read('missing'), null);
    await Promise.all([store.write('a', { n: 1 }), store.write('a', { n: 2 }), store.write('a', { n: 3 })]);
    assert.deepEqual(await store.read('a'), { n: 3 });
    await assert.rejects(store.read('../escape'), /Invalid store key/);
    assert.throws(() => store.write('a/b', {}), /Invalid store key/);
    await fs.rm(dir, { recursive: true });
});

test('pgStore round-trips JSON, upserts, and namespaces keys', async () => {
    const { newDb } = require('pg-mem');
    const { createPgStore } = require('../server/store/pgStore');
    const { Pool } = newDb().adapters.createPg();
    const pool = new Pool();
    const matches = createPgStore(pool, 'matches');
    const chat = createPgStore(pool, 'chat');

    assert.equal(await matches.read('match-CD_M1'), null);
    await matches.write('match-CD_M1', { players: [{ name: "O'Brien" }], n: 1 });
    await matches.write('match-CD_M1', { players: [], n: 2 });
    await matches.write('timeline-CD_M1', [{ stat: 'k' }]);
    await chat.write('identities', { tok: 'PiesFan' });

    assert.deepEqual(await matches.read('match-CD_M1'), { players: [], n: 2 });
    assert.deepEqual(await chat.read('identities'), { tok: 'PiesFan' });
    assert.equal(await chat.read('match-CD_M1'), null, 'namespaces are isolated');
    assert.deepEqual(await matches.read('timeline-CD_M1'), [{ stat: 'k' }]);
    await assert.rejects(matches.write('../x', {}), /Invalid store key/);
    await pool.end();
});
