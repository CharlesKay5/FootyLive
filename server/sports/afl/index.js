'use strict';

const { createAflApi, MATCH_ID_RE } = require('./api');
const { toFixtureGame, toPlayers } = require('./normalize');
const { matchPhase, parseAflTime } = require('./matchStatus');
const { STAT_POINTS, STAT_LABELS } = require('./fantasy');
const { createFantasyDirectory } = require('../../sources/fantasyDirectory');

const FANTASY_PLAYERS_URL = 'https://fantasy.afl.com.au/data/afl/players.json';
const FANTASY_POSITIONS = { 1: 'DEF', 2: 'MID', 3: 'RUC', 4: 'FWD' };

/** Short label for the round bar: "7" for Round 7, otherwise the AFL's abbreviation ("GF"). */
function roundLabel(round) {
    if (/^Round \d+$/.test(round?.name || '')) return String(round.roundNumber);
    return round?.abbreviation || String(round?.roundNumber ?? '');
}

function toFixture(match) {
    return {
        id: match.providerId,
        round: match.round?.roundNumber,
        roundName: match.round?.name,
        roundAbbr: roundLabel(match.round),
        phase: matchPhase(match.status),
        startMs: parseAflTime(match.utcStartTime),
        raw: match,
    };
}

/**
 * AFL adapter: fixtures and live stats from the AFL's own APIs, prices and averages from
 * AFL Fantasy. Fantasy points are calculated from the raw stats (see ./fantasy.js).
 */
function createAflSport({ api = createAflApi(), fantasy, fantasyTtlMs = 3 * 60 * 60 * 1000 } = {}) {
    const directory = fantasy || createFantasyDirectory({
        url: FANTASY_PLAYERS_URL,
        positions: FANTASY_POSITIONS,
        ttlMs: fantasyTtlMs,
    });

    return {
        id: 'afl',
        name: 'AFL',
        matchIdPattern: MATCH_ID_RE,
        timelineScoring: Object.fromEntries(
            Object.entries(STAT_POINTS).map(([stat, points]) => [stat, { points, label: STAT_LABELS[stat] }]),
        ),

        async listSeasons() {
            return api.listPremiershipSeasons();
        },

        async loadFixtures(season) {
            return (await api.listSeasonMatches(season.id)).map(toFixture);
        },

        async fetchMatch(fixture) {
            const [matchItem, playerStats, fantasyPlayers] = await Promise.all([
                api.getMatchItem(fixture.id),
                api.getPlayerStats(fixture.id),
                directory.get(),
            ]);
            return {
                game: toFixtureGame(fixture.raw, matchItem),
                players: toPlayers(fixture.raw, matchItem, playerStats, fantasyPlayers),
            };
        },

        toGame(fixture) {
            return toFixtureGame(fixture.raw);
        },
    };
}

module.exports = { createAflSport, toFixture, FANTASY_POSITIONS };
