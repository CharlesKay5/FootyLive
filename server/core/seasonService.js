'use strict';

const { pickSeason, pickCurrentRound, groupByRound } = require('./season');

const SEASON_LIST_TTL_MS = 6 * 60 * 60 * 1000;
// How many of the newest seasons to consider (e.g. next year + this year).
const CANDIDATE_SEASONS = 2;

/**
 * Knows which season and round are current for one sport, and holds that season's
 * fixtures. Nothing is hard-coded to a year: seasons come from the sport's own feed, so a
 * new season is picked up as soon as its fixture is published.
 *
 * @param {object} sport   adapter with listSeasons() and loadFixtures(season)
 * @param {object} config  { seasonYear, preseasonLeadDays, roundSwitchDays }
 */
function createSeasonService({ sport, config, now = Date.now, logger = console }) {
    let seasons = [];
    let seasonsFetchedAt = 0;
    let state = null; // { season, fixtures, rounds, byId, currentRound }

    async function getSeasons() {
        if (seasons.length === 0 || now() - seasonsFetchedAt > SEASON_LIST_TTL_MS) {
            seasons = await sport.listSeasons();
            seasonsFetchedAt = now();
        }
        return seasons;
    }

    async function chooseSeason() {
        const all = await getSeasons();
        if (config.seasonYear) {
            const forced = all.find(s => s.year === config.seasonYear);
            if (!forced) throw new Error(`${sport.name} season ${config.seasonYear} is not in the season list`);
            return { ...forced, fixtures: await sport.loadFixtures(forced) };
        }
        const candidates = [];
        for (const season of all.slice(0, CANDIDATE_SEASONS)) {
            candidates.push({ ...season, fixtures: await sport.loadFixtures(season) });
        }
        const chosen = pickSeason(candidates, now(), { leadDays: config.preseasonLeadDays });
        if (!chosen) throw new Error(`No ${sport.name} season with a published fixture`);
        return chosen;
    }

    async function refresh() {
        const { fixtures, ...season } = await chooseSeason();
        const previousYear = state?.season.year;
        state = {
            season,
            fixtures,
            rounds: groupByRound(fixtures).map(({ number, name, abbreviation }) => ({ number, name, abbreviation })),
            byId: new Map(fixtures.map(f => [f.id, f])),
            currentRound: pickCurrentRound(fixtures, now(), { switchDays: config.roundSwitchDays }),
        };
        if (previousYear !== season.year) {
            logger.log(`[${sport.id}] showing ${season.name} (${fixtures.length} matches), current round ${state.currentRound}`);
        }
        return state;
    }

    function requireState() {
        if (!state) throw new Error('Season not loaded yet');
        return state;
    }

    return {
        refresh,
        isReady: () => state !== null,
        season: () => requireState().season,
        rounds: () => requireState().rounds,
        currentRound: () => requireState().currentRound,
        fixtures: () => requireState().fixtures,
        fixtureById: id => state?.byId.get(id) || null,
        fixturesInRound: number => requireState().fixtures.filter(f => f.round === number),
    };
}

module.exports = { createSeasonService };
