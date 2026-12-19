'use strict';

const fs = require('fs');
const path = require('path');

const FIXTURES = path.join(__dirname, 'fixtures');
const fixture = name => JSON.parse(fs.readFileSync(path.join(FIXTURES, name), 'utf8'));

const MATCH_ID = 'CD_M20260140801';

/** Real payloads from Collingwood v Hawthorn, 2026 Round 8 (a draw, 93-93). */
function realMatch() {
    const { toFantasyPlayer } = require('../server/sources/fantasyDirectory');
    const { FANTASY_POSITIONS } = require('../server/sports/afl');
    return {
        match: fixture(`match-${MATCH_ID}.json`),
        matchItem: fixture(`matchItem-${MATCH_ID}.json`),
        playerStats: fixture(`playerStats-${MATCH_ID}.json`),
        fantasyPlayers: new Map(fixture('fantasyPlayers.json').map(p => [String(p.id), toFantasyPlayer(p, FANTASY_POSITIONS)])),
    };
}

const NRL_MATCH_ID = '2026-r27-bulldogs-v-broncos';

/** Real nrl.com payloads from Bulldogs v Broncos, 2026 Round 27 (20-34). */
function realNrlMatch() {
    const { toFantasyPlayer } = require('../server/sources/fantasyDirectory');
    const { FANTASY_POSITIONS } = require('../server/sports/nrl');
    const { toFixture } = require('../server/sports/nrl/normalize');
    const draw = fixture('nrl-draw-2026-r27.json');
    const raw = draw.fixtures.find(f => f.matchCentreUrl.includes('bulldogs-v-broncos'));
    return {
        draw,
        fixture: toFixture({ number: 27, name: 'Round 27' }, raw),
        match: fixture(`nrl-match-${NRL_MATCH_ID}.json`),
        fantasyPlayers: new Map(fixture('nrl-fantasyPlayers.json').map(p => [String(p.id), toFantasyPlayer(p, FANTASY_POSITIONS)])),
    };
}

/** Minimal fixture-list match. */
function makeMatch({ id = 'CD_M20270140101', round = 1, status = 'SCHEDULED', start = '2027-03-17T08:30:00.000+0000', home = 'CD_T160', away = 'CD_T40' } = {}) {
    return {
        providerId: id,
        status,
        utcStartTime: start,
        round: { roundNumber: round, name: round === 0 ? 'Opening Round' : `Round ${round}`, abbreviation: `Rd ${round}` },
        home: { team: { providerId: home, name: home }, score: { goals: 0, behinds: 0, totalScore: 0 } },
        away: { team: { providerId: away, name: away }, score: { goals: 0, behinds: 0, totalScore: 0 } },
        venue: { name: 'SCG' },
    };
}

const silentLogger = { log() {}, warn() {}, error() {} };

module.exports = { fixture, realMatch, realNrlMatch, makeMatch, MATCH_ID, NRL_MATCH_ID, silentLogger };
