'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const { fantasyPoints } = require('../server/sports/afl/fantasy');
const { toPlayers, toFixtureGame, clockState } = require('../server/sports/afl/normalize');
const { diffSnapshots } = require('../server/core/timeline');
const { matchPhase, toIsoUtc } = require('../server/sports/afl/matchStatus');
const { resolveTeam } = require('../server/sports/afl/teams');
const { createAflSport } = require('../server/sports/afl');

const AFL_SCORING = createAflSport({ api: {}, fantasy: {} }).timelineScoring;
const { realMatch } = require('./helpers');

test('fantasyPoints applies AFL Fantasy scoring', () => {
    assert.equal(fantasyPoints({ kicks: 10, handballs: 5, marks: 4, tackles: 3, hitouts: 2, goals: 1, behinds: 1, freesfor: 1, freesagainst: 1 }),
        30 + 10 + 12 + 12 + 2 + 6 + 1 + 1 - 3);
    assert.equal(fantasyPoints({}), 0);
    assert.equal(fantasyPoints({ kicks: '4', marks: null }), 12);
});

test('computed fantasy points match the AFL official figure for every player in a real match', () => {
    const { match, matchItem, playerStats, fantasyPlayers } = realMatch();
    const players = toPlayers(match, matchItem, playerStats, fantasyPlayers);
    assert.equal(players.length, 46);
    for (const p of players) {
        assert.equal(p.fantasy, p.officialFantasy, `${p.name}: ${p.fantasy} vs official ${p.officialFantasy}`);
    }
});

test('toPlayers produces the shape the frontend expects', () => {
    const { match, matchItem, playerStats, fantasyPlayers } = realMatch();
    const players = toPlayers(match, matchItem, playerStats, fantasyPlayers);
    const home = players.filter(p => p.team === 0);
    const away = players.filter(p => p.team === 1);
    assert.equal(home.length, 23);
    assert.equal(away.length, 23);
    assert.equal(home[0].teamName, 'Collingwood');
    assert.equal(away[0].teamName, 'Hawthorn');
    assert.equal(home[0].teamScore, '15.3');
    assert.equal(away[0].teamScoreTotal, 93);
    assert.equal(home[0].time, 'Full Time');
    assert.equal(home[0].gamePercentage, 100);
    assert.equal(home[0].round, '8');
    assert.match(home[0].playerID, /^[A-Z]\..+-\d+$/);
    assert.ok(!players.some(p => p.photo && p.photo.includes(' ')), 'photo URLs must not contain raw spaces');
    // Most players should be matched to the AFL Fantasy directory.
    assert.ok(players.filter(p => p.price).length >= 40);
    // Jumper numbers are unique within a team, so playerIDs are unique within a match.
    assert.equal(new Set(players.map(p => p.playerID)).size, players.length);
});

test('toFixtureGame normalises teams, scores and times', () => {
    const { match } = realMatch();
    const game = toFixtureGame(match);
    assert.equal(game.link, 'CD_M20260140801');
    assert.equal(game.date, '2026-04-30T09:30:00.000Z');
    assert.equal(game.team0, 'Collingwood');
    assert.equal(game.team0score, 93);
    assert.equal(game.finished, 1);
    assert.equal(game.live, 0);
});

test('toIsoUtc accepts the AFL "+0000" offset format', () => {
    assert.equal(toIsoUtc('2027-03-17T08:30:00.000+0000'), '2027-03-17T08:30:00.000Z');
    assert.equal(toIsoUtc('nonsense'), null);
});

test('matchPhase', () => {
    assert.equal(matchPhase('SCHEDULED'), 'upcoming');
    assert.equal(matchPhase('CONFIRMED_TEAMS'), 'upcoming');
    assert.equal(matchPhase('LIVE'), 'live');
    assert.equal(matchPhase('CONCLUDED'), 'finished');
    assert.equal(matchPhase(undefined), 'upcoming');
});

test('clockState during play, at breaks and before the first bounce', () => {
    const item = periods => ({ score: { matchClock: { periods } } });
    assert.deepEqual(clockState('LIVE', item([
        { periodNumber: 1, periodSeconds: 1850, periodCompleted: true },
        { periodNumber: 2, periodSeconds: 754, periodCompleted: false },
        { periodNumber: 3, periodSeconds: 0, periodCompleted: false },
    ])), { phase: 'live', quarter: 2, label: 'Q2 12:34', percent: 35 });

    assert.equal(clockState('LIVE', item([
        { periodNumber: 1, periodSeconds: 1850, periodCompleted: true },
        { periodNumber: 2, periodSeconds: 1790, periodCompleted: true },
    ])).label, 'Half Time');

    assert.equal(clockState('LIVE', item([])).label, 'Q1 00:00');
    assert.equal(clockState('SCHEDULED', null).label, '');
    assert.equal(clockState('CONCLUDED', null).percent, 100);
});

test('resolveTeam uses stable ids even when the feed renames a team', () => {
    assert.equal(resolveTeam({ providerId: 'CD_T90', name: 'Narrm' }).name, 'Melbourne');
    assert.equal(resolveTeam({ providerId: 'CD_T1010', name: 'GWS GIANTS' }).icon, 'GWSGIANTS');
    assert.equal(resolveTeam({ providerId: 'CD_T999', name: 'Tasmania Devils' }).icon, 'TasmaniaDevils');
});

test('diffSnapshots emits one event per changed stat for live players', () => {
    const before = [{ sourceId: 'A', playerID: 'J.Smith-1', live: 1, kicks: 3, goals: 0, freesagainst: 0 }];
    const after = [{ sourceId: 'A', playerID: 'J.Smith-1', live: 1, quarter: 2, time: 'Q2 05:10', kicks: 5, goals: 1, freesagainst: 1 }];
    const events = diffSnapshots(before, after, AFL_SCORING);
    assert.deepEqual(events.map(e => [e.stat, e.difference, e.fantasy, e.quarter, e.time]), [
        ['k', 2, 6, 2, '05:10'],
        ['g', 1, 6, 2, '05:10'],
        ['fa', 1, -3, 2, '05:10'],
    ]);
});

test('diffSnapshots is silent on the first snapshot and for finished games', () => {
    const p = { sourceId: 'A', playerID: 'x-1', live: 1, kicks: 5 };
    assert.deepEqual(diffSnapshots(undefined, [p], AFL_SCORING), []);
    assert.deepEqual(diffSnapshots([], [p], AFL_SCORING), []);
    assert.deepEqual(diffSnapshots([{ ...p, kicks: 1 }], [{ ...p, live: 0 }], AFL_SCORING), []);
    // New player appearing mid-game produces nothing.
    assert.deepEqual(diffSnapshots([p], [p, { sourceId: 'B', playerID: 'y-2', live: 1, kicks: 9 }], AFL_SCORING), []);
});
