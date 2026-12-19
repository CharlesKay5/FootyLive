'use strict';

/**
 * Sport-neutral season and round selection. Works on normalised fixtures:
 *   { id, round, roundName, roundAbbr, phase: 'upcoming'|'live'|'finished', startMs, raw }
 */

const DAY_MS = 24 * 60 * 60 * 1000;
// A match still marked upcoming this long after its scheduled start is treated as stale
// (e.g. postponed without a status change) so it can't pin the current round forever.
const STALE_UPCOMING_MS = 2 * DAY_MS;

/** Earliest scheduled start (epoch ms) among fixtures, or NaN. */
function firstStart(fixtures) {
    let min = NaN;
    for (const f of fixtures) {
        const t = f.startMs;
        if (Number.isFinite(t) && (Number.isNaN(min) || t < min)) min = t;
    }
    return min;
}

/** Group fixtures by round, ordered by round number. */
function groupByRound(fixtures) {
    const byNumber = new Map();
    for (const f of fixtures) {
        if (!Number.isInteger(f.round)) continue;
        if (!byNumber.has(f.round)) {
            byNumber.set(f.round, {
                number: f.round,
                name: f.roundName || `Round ${f.round}`,
                abbreviation: f.roundAbbr || String(f.round),
                fixtures: [],
            });
        }
        byNumber.get(f.round).fixtures.push(f);
    }
    return [...byNumber.values()].sort((a, b) => a.number - b.number);
}

/**
 * Pick which season to show from candidate seasons, each with its fixtures.
 * Prefer the newest season whose first match is within `leadDays`; otherwise the newest
 * season that has started; otherwise the newest season with a published fixture.
 *
 * @param {{ year: number, fixtures: object[] }[]} candidates
 */
function pickSeason(candidates, nowMs, { leadDays }) {
    const withFixture = candidates
        .filter(c => Array.isArray(c.fixtures) && c.fixtures.length > 0)
        .sort((a, b) => b.year - a.year);
    for (const c of withFixture) {
        const start = firstStart(c.fixtures);
        if (!Number.isNaN(start) && start - nowMs <= leadDays * DAY_MS) return c;
    }
    return withFixture[0] || null;
}

/**
 * Pick the "current" round of a season:
 *  1. any round with a live match;
 *  2. otherwise the next round with an upcoming match, once its first match is within
 *     `switchDays` (or already under way);
 *  3. otherwise the last round that has been played (or the first round pre-season).
 */
function pickCurrentRound(fixtures, nowMs, { switchDays }) {
    const rounds = groupByRound(fixtures);
    if (rounds.length === 0) return null;

    const liveRound = rounds.find(r => r.fixtures.some(f => f.phase === 'live'));
    if (liveRound) return liveRound.number;

    const isPending = f => f.phase === 'upcoming'
        && (!Number.isFinite(f.startMs) || nowMs - f.startMs < STALE_UPCOMING_MS);
    const nextIndex = rounds.findIndex(r => r.fixtures.some(isPending));
    if (nextIndex === -1) return rounds[rounds.length - 1].number;
    if (nextIndex === 0) return rounds[0].number;

    const start = firstStart(rounds[nextIndex].fixtures);
    if (Number.isNaN(start) || start - nowMs <= switchDays * DAY_MS) return rounds[nextIndex].number;
    return rounds[nextIndex - 1].number;
}

module.exports = { pickSeason, pickCurrentRound, groupByRound, firstStart, DAY_MS };
