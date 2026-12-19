'use strict';

const { createNrlApi } = require('./api');
const { toFixture, toGame, toPlayers } = require('./normalize');
const { TIMELINE_SCORING } = require('./supercoach');
const { createFantasyDirectory } = require('../../sources/fantasyDirectory');

const FANTASY_PLAYERS_URL = 'https://fantasy.nrl.com/data/nrl/players.json';
const FANTASY_POSITIONS = { 1: 'HOK', 2: 'MID', 3: 'EDG', 4: 'HLF', 5: 'CTR', 6: 'WFB' };
const MATCH_ID_RE = /^\d{4}-[a-z0-9-]{3,80}$/;

/**
 * NRL adapter: draw and live match-centre stats from nrl.com, prices and averages from
 * NRL Fantasy. NRL Fantasy points are the official figure from nrl.com; SuperCoach points
 * are estimated from the same stats (see ./supercoach.js for why they can't be exact).
 */
function createNrlSport({ api = createNrlApi(), fantasy, fantasyTtlMs = 3 * 60 * 60 * 1000 } = {}) {
    const directory = fantasy || createFantasyDirectory({
        url: FANTASY_PLAYERS_URL,
        positions: FANTASY_POSITIONS,
        ttlMs: fantasyTtlMs,
    });

    return {
        id: 'nrl',
        name: 'NRL',
        matchIdPattern: MATCH_ID_RE,
        timelineScoring: TIMELINE_SCORING,

        listSeasons: () => api.listSeasons(),

        async loadFixtures(season) {
            const entries = await api.listSeasonFixtures(season.year);
            return entries.map(({ round, fixture }) => toFixture(round, fixture)).filter(f => f.id);
        },

        async fetchMatch(fixture) {
            const [match, fantasyPlayers] = await Promise.all([
                api.getMatch(fixture.raw.matchCentreUrl),
                directory.get(),
            ]);
            return { game: toGame(fixture, match), players: toPlayers(fixture, match, fantasyPlayers) };
        },

        toGame: fixture => toGame(fixture),
    };
}

module.exports = { createNrlSport, FANTASY_POSITIONS, MATCH_ID_RE };
