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

module.exports = { fixture, realMatch, makeMatch, MATCH_ID, silentLogger };
