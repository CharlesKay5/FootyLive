'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const { toPlayers, toGame, nrlPhase, matchIdFromUrl, clockState, roundLabel } = require('../server/sports/nrl/normalize');
const { estimateSuperCoach, estimateLongRuns, POINTS } = require('../server/sports/nrl/supercoach');
const { createNrlApi } = require('../server/sports/nrl/api');
const { createNrlSport, MATCH_ID_RE } = require('../server/sports/nrl');
const { createMatchService } = require('../server/core/matchService');
const { realNrlMatch, NRL_MATCH_ID, silentLogger } = require('./helpers');

test('match ids come from nrl.com match-centre URLs and are route-safe', () => {
    assert.equal(matchIdFromUrl('/draw/nrl-premiership/2026/round-27/bulldogs-v-broncos/'), '2026-r27-bulldogs-v-broncos');
    assert.equal(matchIdFromUrl('/draw/nrl-premiership/2026/grand-final/game-1/'), '2026-grand-final-game-1');
    assert.equal(matchIdFromUrl('/draw/nrl-premiership/2026/round-1/../x/'), null);
    assert.equal(matchIdFromUrl('https://evil.example/draw/a/2026/b/c/'), null);
    assert.ok(MATCH_ID_RE.test('2026-r27-bulldogs-v-broncos'));
    assert.ok(!MATCH_ID_RE.test('CD_M20260140801'));
});

test('round labels', () => {
    assert.equal(roundLabel('Round 27', 27), '27');
    assert.equal(roundLabel('Finals Week 2', 29), 'FW2');
    assert.equal(roundLabel('Grand Final', 31), 'GF');
});

test('nrlPhase and the match clock', () => {
    assert.equal(nrlPhase('Pre', 'Upcoming'), 'upcoming');
    assert.equal(nrlPhase('Current', 'FirstHalf'), 'live');
    assert.equal(nrlPhase('Post', 'FullTime'), 'finished');
    assert.deepEqual(clockState('live', 'FirstHalf', 754), { phase: 'live', quarter: 1, label: '1st Half 12:34', percent: 16 });
    assert.equal(clockState('live', 'SecondHalf', 3130).label, '2nd Half 52:10');
    assert.equal(clockState('live', 'HalfTime', 2400).label, 'Half Time');
    assert.equal(clockState('finished', 'FullTime', 4800).percent, 100);
});

test('SuperCoach estimate applies the scoring table', () => {
    const { total, breakdown } = estimateSuperCoach({
        tries: 1, tryAssists: 1, lineBreaks: 1, tackles: 20, missedTackles: 2, errors: 1, penalties: 1, runs: 0,
    });
    assert.deepEqual(breakdown, { tries: 17, tryAssists: 12, lineBreaks: 10, tackles: 20, missedTackles: -2, errors: -2, penalties: -2 });
    assert.equal(total, 53);
    assert.equal(estimateSuperCoach({}).total, 0);
    assert.equal(POINTS.sendOffs, -16);
});

test('long-run estimate behaves sensibly', () => {
    assert.equal(estimateLongRuns(0, 0), 0);
    // Short average carries -> few 8m+ runs; long average -> most of them.
    assert.ok(estimateLongRuns(10, 50) < 2);
    assert.ok(estimateLongRuns(10, 150) > 7);
    // Never more than the number of runs.
    assert.ok(estimateLongRuns(20, 2000) <= 20);
    const mid = estimateLongRuns(15, 120); // exactly 8m average -> about half
    assert.ok(mid > 7 && mid < 8);
});

test('toPlayers maps a real nrl.com match', () => {
    const { fixture, match, fantasyPlayers } = realNrlMatch();
    const players = toPlayers(fixture, match, fantasyPlayers);
    assert.equal(players.length, 33);
    assert.equal(new Set(players.map(p => p.playerID)).size, players.length);

    const tracey = players.find(p => p.fullName === 'Connor Tracey');
    assert.equal(tracey.team, 0);
    assert.equal(tracey.teamName, 'Bulldogs');
    assert.equal(tracey.fieldPosition, 'Fullback');
    assert.equal(tracey.fantasy, 17, 'NRL Fantasy points are the official figure from nrl.com');
    assert.equal(tracey.runMetres, 111);
    assert.equal(tracey.tackles, 3);
    assert.equal(tracey.time, 'Full Time');
    assert.match(tracey.photo, /^https:\/\/www\.nrl\.com\/remote\.axd\?/);
    assert.ok(!tracey.photo.includes(' '));

    // Every player is matched to NRL Fantasy by id, so prices and positions are present.
    assert.ok(players.every(p => p.price && p.position));
    assert.ok(players.every(p => /^(HOK|MID|EDG|HLF|CTR|WFB)(\/(HOK|MID|EDG|HLF|CTR|WFB))*$/.test(p.position)));

    // Team scores agree with the sum of player points (tries 4, goals 2, field goals 1/2).
    for (const side of [0, 1]) {
        const team = players.filter(p => p.team === side);
        const sum = team.reduce((a, p) => a + p.tries * 4 + p.goals * 2 + p.fieldGoals + p.twoPointFieldGoals * 2, 0);
        assert.equal(sum, team[0].teamScoreTotal, `side ${side}`);
    }
});

test('toGame from the draw alone, before match-centre data is fetched', () => {
    const { fixture } = realNrlMatch();
    const game = toGame(fixture);
    assert.equal(game.link, NRL_MATCH_ID);
    assert.equal(game.team0, 'Bulldogs');
    assert.equal(game.team0score, 20);
    assert.equal(game.team1score, 34);
    assert.equal(game.finished, 1);
    assert.equal(game.location, 'Accor Stadium, Sydney');
});

test('nrl api caches finished rounds and refuses unexpected match URLs', async () => {
    let calls = 0;
    const { draw } = realNrlMatch();
    const api = createNrlApi({
        fetchJson: async url => {
            calls++;
            if (url.includes('/draw/data')) {
                const round = Number(new URL(url).searchParams.get('round')) || 27;
                return { ...draw, selectedRoundId: 27, filterRounds: [{ value: 26, name: 'Round 26' }, { value: 27, name: 'Round 27' }], fixtures: round === 27 ? draw.fixtures : draw.fixtures.slice(0, 1) };
            }
            throw new Error(`unexpected ${url}`);
        },
    });
    const first = await api.listSeasonFixtures(2026);
    assert.equal(first.length, draw.fixtures.length + 1);
    const callsAfterFirst = calls;
    await api.listSeasonFixtures(2026);
    // Only the season's default page is re-read; the finished round 26 comes from the cache.
    assert.equal(calls - callsAfterFirst, 1);
    assert.throws(() => api.getMatch('https://evil.example/x'), /Invalid NRL match URL/);
    assert.throws(() => api.getMatch('/draw/../../etc/'), /Invalid NRL match URL/);
});

test('a live NRL match updates SuperCoach live and records the timeline in halves', async () => {
    const real = realNrlMatch();
    let t = Date.parse('2026-09-03T10:00:00Z');
    const live = structuredClone(real.match);
    live.matchMode = 'Current';
    live.matchState = 'FirstHalf';
    live.gameSeconds = 600;
    const target = live.stats.players.homeTeam.find(s => s.playerId === 502015);
    target.tries = 0;

    const fixture = { ...real.fixture, phase: 'live' };
    const seasonService = {
        isReady: () => true,
        fixtures: () => [fixture],
        fixtureById: id => (id === NRL_MATCH_ID ? fixture : null),
        fixturesInRound: () => [fixture],
    };
    const api = { getMatch: async () => structuredClone(live) };
    const sport = createNrlSport({ api, fantasy: { get: async () => real.fantasyPlayers } });
    const data = new Map();
    const store = { async read(k) { return data.get(k) ?? null; }, async write(k, v) { data.set(k, structuredClone(v)); } };
    const svc = createMatchService({ sport, store, seasonService, now: () => t, logger: silentLogger });

    await svc.pollActive();
    const before = (await svc.getMatch(NRL_MATCH_ID)).players.find(p => p.sourceId === '502015');
    assert.equal(before.live, 1);
    assert.equal(before.time, '1st Half 10:00');

    // He scores a try ten minutes later.
    target.tries = 1;
    live.gameSeconds = 1200;
    t += 30_000;
    await svc.pollActive();
    const after = (await svc.getMatch(NRL_MATCH_ID)).players.find(p => p.sourceId === '502015');
    assert.equal(after.supercoach - before.supercoach, 17, 'the SC estimate moves live');

    const events = await svc.timelineFor(NRL_MATCH_ID, after.playerID);
    assert.deepEqual(events, [{ playerId: after.playerID, quarter: 1, time: '20:00', stat: 'T', difference: 1, fantasy: 17 }]);
});
