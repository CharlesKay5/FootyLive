'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const { createMatchService } = require('../server/core/matchService');
const { createAflSport, toFixture } = require('../server/sports/afl');
const { realMatch, MATCH_ID, silentLogger } = require('./helpers');

function memoryStore() {
    const data = new Map();
    return { async read(k) { return data.has(k) ? structuredClone(data.get(k)) : null; }, async write(k, v) { data.set(k, structuredClone(v)); }, data };
}

/**
 * Simulates a match going SCHEDULED -> LIVE (two polls) -> CONCLUDED against a fake AFL
 * API built from real payloads, to exercise polling, the timeline and the final fetch.
 */
test('a live match is polled, records a timeline, and stops polling after full time', async () => {
    const real = realMatch();
    let t = Date.parse('2026-04-30T09:00:00Z');
    const match = { ...real.match, status: 'SCHEDULED' };

    const homeRows = real.playerStats.homeTeamPlayerStats;
    const target = homeRows[0];
    const targetId = target.player.player.player.playerId;
    let kicks = 1;
    let clock = { status: 'LIVE', periods: [{ periodNumber: 1, periodSeconds: 300, periodCompleted: false }] };

    const api = {
        fetches: 0,
        async getMatchItem() {
            this.fetches++;
            return { ...real.matchItem, score: { ...real.matchItem.score, status: clock.status, matchClock: { periods: clock.periods } } };
        },
        async getPlayerStats() {
            const clone = structuredClone(real.playerStats);
            const row = clone.homeTeamPlayerStats.find(r => r.player.player.player.playerId === targetId);
            row.playerStats.stats.kicks = kicks;
            return clone;
        },
    };
    // Fixtures are rebuilt on every call so status changes below are seen, as they would
    // be after a fixture refresh.
    const seasonService = {
        isReady: () => true,
        fixtures: () => [toFixture(match)],
        fixtureById: id => (id === MATCH_ID ? toFixture(match) : null),
        fixturesInRound: () => [toFixture(match)],
    };
    const sport = createAflSport({ api, fantasy: { get: async () => real.fantasyPlayers } });
    const store = memoryStore();
    const svc = createMatchService({ sport, store, seasonService, now: () => t, logger: silentLogger });

    // Before the bounce: nothing to poll, nothing to show.
    assert.deepEqual(svc.activeMatches(), []);
    assert.equal(await svc.getMatch(MATCH_ID), null);

    // AFL is slow to flip the status, but the start time has passed: we poll anyway.
    t = Date.parse('2026-04-30T09:35:00Z');
    assert.deepEqual(await svc.pollActive(), [MATCH_ID]);
    let entry = await svc.getMatch(MATCH_ID);
    assert.equal(entry.game.live, 1);
    assert.equal(entry.game.time, 'Q1 05:00');

    // Next poll: our player has two more kicks in Q1.
    match.status = 'LIVE';
    kicks = 3;
    clock.periods[0].periodSeconds = 420;
    t += 30_000;
    await svc.pollActive();
    const playerId = (await svc.getMatch(MATCH_ID)).players.find(p => p.sourceId === targetId).playerID;
    assert.deepEqual(await svc.timelineFor(MATCH_ID, playerId), [
        { playerId, quarter: 1, time: '07:00', stat: 'k', difference: 2, fantasy: 6 },
    ]);
    // Page views during a live game are served from the poller's cache.
    const fetchesBefore = api.fetches;
    await svc.getMatch(MATCH_ID);
    assert.equal(api.fetches, fetchesBefore);

    // Full time: one more poll picks up the final state, then polling stops.
    match.status = 'CONCLUDED';
    clock = { status: 'CONCLUDED', periods: [] };
    t += 30_000;
    assert.deepEqual(await svc.pollActive(), [MATCH_ID], 'final fetch after the siren');
    entry = await svc.getMatch(MATCH_ID);
    assert.equal(entry.game.finished, 1);
    assert.equal(entry.game.time, 'Full Time');
    assert.deepEqual(svc.activeMatches(), []);

    // Everything survives a restart.
    const restarted = createMatchService({ sport, store, seasonService, now: () => t, logger: silentLogger });
    const fetches = api.fetches;
    assert.equal((await restarted.getMatch(MATCH_ID)).game.finished, 1);
    assert.equal(api.fetches, fetches, 'finished match is read from the store, not refetched');
    assert.equal((await restarted.timelineFor(MATCH_ID, playerId)).length, 1);
});
