'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const { pickSeason, pickCurrentRound } = require('../server/domain/season');
const { createSeasonService } = require('../server/services/seasonService');
const { makeMatch, silentLogger } = require('./helpers');

const at = iso => Date.parse(iso);

// Shape of the real off-season situation: 2026 finished, 2027 fixture published.
const season2026 = {
    year: 2026,
    matches: [
        makeMatch({ id: 'CD_M20260140001', round: 0, status: 'CONCLUDED', start: '2026-03-05T08:30:00.000+0000' }),
        makeMatch({ id: 'CD_M20260142901', round: 29, status: 'CONCLUDED', start: '2026-09-26T04:30:00.000+0000' }),
    ],
};
const season2027 = {
    year: 2027,
    matches: [
        makeMatch({ id: 'CD_M20270140101', round: 1, start: '2027-03-17T08:30:00.000+0000' }),
        makeMatch({ id: 'CD_M20270140201', round: 2, start: '2027-03-24T08:30:00.000+0000' }),
    ],
};

test('pickSeason stays on the finished season during the off-season', () => {
    const chosen = pickSeason([season2027, season2026], at('2026-12-19T00:00:00Z'), { leadDays: 30 });
    assert.equal(chosen.year, 2026);
});

test('pickSeason switches to the new season within the lead window', () => {
    const chosen = pickSeason([season2027, season2026], at('2027-02-20T00:00:00Z'), { leadDays: 30 });
    assert.equal(chosen.year, 2027);
});

test('pickSeason ignores seasons with no published fixture', () => {
    const chosen = pickSeason([{ year: 2028, matches: [] }, season2027], at('2027-06-01T00:00:00Z'), { leadDays: 30 });
    assert.equal(chosen.year, 2027);
});

test('pickSeason falls back to the newest fixture if nothing has started', () => {
    const chosen = pickSeason([season2027], at('2026-06-01T00:00:00Z'), { leadDays: 30 });
    assert.equal(chosen.year, 2027);
    assert.equal(pickSeason([], Date.now(), { leadDays: 30 }), null);
});

function roundFixture() {
    return [
        makeMatch({ id: 'CD_M1', round: 1, status: 'CONCLUDED', start: '2027-03-19T08:30:00.000+0000' }),
        makeMatch({ id: 'CD_M2', round: 1, status: 'CONCLUDED', start: '2027-03-21T05:00:00.000+0000' }),
        makeMatch({ id: 'CD_M3', round: 2, status: 'SCHEDULED', start: '2027-03-26T08:30:00.000+0000' }),
        makeMatch({ id: 'CD_M4', round: 2, status: 'SCHEDULED', start: '2027-03-28T05:00:00.000+0000' }),
        makeMatch({ id: 'CD_M5', round: 3, status: 'SCHEDULED', start: '2027-04-02T08:30:00.000+0000' }),
    ];
}
const opts = { switchDays: 4 };

test('pickCurrentRound keeps the completed round until the next is close', () => {
    assert.equal(pickCurrentRound(roundFixture(), at('2027-03-21T12:00:00Z'), opts), 1);
    assert.equal(pickCurrentRound(roundFixture(), at('2027-03-23T00:00:00Z'), opts), 2);
});

test('pickCurrentRound stays on a part-played round', () => {
    const matches = roundFixture();
    matches[2].status = 'CONCLUDED';
    assert.equal(pickCurrentRound(matches, at('2027-03-27T00:00:00Z'), opts), 2);
});

test('pickCurrentRound prefers a live round', () => {
    const matches = roundFixture();
    matches[2].status = 'LIVE';
    assert.equal(pickCurrentRound(matches, at('2027-03-26T09:00:00Z'), opts), 2);
});

test('pickCurrentRound ignores a stale postponed match', () => {
    const matches = roundFixture();
    matches[0].status = 'SCHEDULED'; // never flipped after a postponement
    assert.equal(pickCurrentRound(matches, at('2027-03-25T00:00:00Z'), opts), 2);
});

test('pickCurrentRound at the season edges', () => {
    assert.equal(pickCurrentRound(roundFixture(), at('2027-01-01T00:00:00Z'), opts), 1);
    const done = roundFixture().map(m => ({ ...m, status: 'CONCLUDED' }));
    assert.equal(pickCurrentRound(done, at('2027-12-01T00:00:00Z'), opts), 3);
    assert.equal(pickCurrentRound([], Date.now(), opts), null);
});

function fakeApi() {
    const calls = [];
    return {
        calls,
        async listPremiershipSeasons() {
            return [
                { id: 102, year: 2027, providerId: 'CD_S2027014', name: '2027 Toyota AFL Premiership' },
                { id: 85, year: 2026, providerId: 'CD_S2026014', name: '2026 Toyota AFL Premiership' },
                { id: 73, year: 2025, providerId: 'CD_S2025014', name: '2025 Toyota AFL Premiership' },
            ];
        },
        async listSeasonMatches(id) {
            calls.push(id);
            return id === 102 ? season2027.matches : id === 85 ? season2026.matches : [];
        },
    };
}

test('seasonService picks the season automatically, then honours AFL_SEASON', async () => {
    const base = { preseasonLeadDays: 30, roundSwitchDays: 4, seasonYear: null };

    const auto = createSeasonService({ api: fakeApi(), config: base, now: () => at('2026-12-19T00:00:00Z'), logger: silentLogger });
    await auto.refresh();
    assert.equal(auto.season().year, 2026);
    assert.equal(auto.currentRound(), 29);
    assert.ok(auto.matchById('CD_M20260142901'));

    const preseason = createSeasonService({ api: fakeApi(), config: base, now: () => at('2027-03-01T00:00:00Z'), logger: silentLogger });
    await preseason.refresh();
    assert.equal(preseason.season().year, 2027);
    assert.equal(preseason.currentRound(), 1);

    const api = fakeApi();
    const forced = createSeasonService({ api, config: { ...base, seasonYear: 2025 }, now: Date.now, logger: silentLogger });
    await forced.refresh();
    assert.equal(forced.season().year, 2025);
    assert.deepEqual(api.calls, [73]);

    const bad = createSeasonService({ api: fakeApi(), config: { ...base, seasonYear: 1999 }, logger: silentLogger });
    await assert.rejects(bad.refresh(), /AFL_SEASON=1999/);
});
