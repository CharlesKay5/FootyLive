'use strict';

const { pickSeason, pickCurrentRound, groupByRound } = require('../domain/season');

const SEASON_LIST_TTL_MS = 6 * 60 * 60 * 1000;
// How many of the newest premiership seasons to consider (e.g. next year + this year).
const CANDIDATE_SEASONS = 2;

/**
 * Knows which season and round are current, and holds that season's fixture.
 * Nothing is hard-coded to a year: the season list comes from the AFL, so a new season
 * is picked up as soon as the AFL publishes its fixture.
 */
function createSeasonService({ api, config, now = Date.now, logger = console }) {
    let seasons = [];
    let seasonsFetchedAt = 0;
    let state = null; // { season, matches, rounds, byId, currentRound, refreshedAt }

    async function getSeasons() {
        if (seasons.length === 0 || now() - seasonsFetchedAt > SEASON_LIST_TTL_MS) {
            seasons = await api.listPremiershipSeasons();
            seasonsFetchedAt = now();
        }
        return seasons;
    }

    async function chooseSeason() {
        const all = await getSeasons();
        if (config.seasonYear) {
            const forced = all.find(s => s.year === config.seasonYear);
            if (!forced) throw new Error(`AFL_SEASON=${config.seasonYear} is not in the AFL season list`);
            return { ...forced, matches: await api.listSeasonMatches(forced.id) };
        }
        const candidates = [];
        for (const season of all.slice(0, CANDIDATE_SEASONS)) {
            candidates.push({ ...season, matches: await api.listSeasonMatches(season.id) });
        }
        const chosen = pickSeason(candidates, now(), { leadDays: config.preseasonLeadDays });
        if (!chosen) throw new Error('No AFL season with a published fixture');
        return chosen;
    }

    async function refresh() {
        const { matches, ...season } = await chooseSeason();
        const previousYear = state?.season.year;
        state = {
            season,
            matches,
            rounds: groupByRound(matches).map(({ number, name, abbreviation }) => ({ number, name, abbreviation })),
            byId: new Map(matches.map(m => [m.providerId, m])),
            currentRound: pickCurrentRound(matches, now(), { switchDays: config.roundSwitchDays }),
            refreshedAt: now(),
        };
        if (previousYear !== season.year) {
            logger.log(`[season] showing ${season.name} (${matches.length} matches), current round ${state.currentRound}`);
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
        matches: () => requireState().matches,
        matchById: id => state?.byId.get(id) || null,
        matchesInRound: number => requireState().matches.filter(m => m.round?.roundNumber === number),
    };
}

module.exports = { createSeasonService };
