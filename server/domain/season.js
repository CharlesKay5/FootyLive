'use strict';

const { matchPhase, parseAflTime } = require('./matchStatus');

const DAY_MS = 24 * 60 * 60 * 1000;
// A match still marked upcoming this long after its scheduled start is treated as stale
// (e.g. postponed without a status change) so it can't pin the current round forever.
const STALE_UPCOMING_MS = 2 * DAY_MS;

/** Earliest scheduled start (epoch ms) among matches, or NaN. */
function firstStart(matches) {
    let min = NaN;
    for (const m of matches) {
        const t = parseAflTime(m.utcStartTime);
        if (!Number.isNaN(t) && (Number.isNaN(min) || t < min)) min = t;
    }
    return min;
}

/** Group matches by round, ordered by round number. */
function groupByRound(matches) {
    const byNumber = new Map();
    for (const m of matches) {
        const number = m.round?.roundNumber;
        if (!Number.isInteger(number)) continue;
        if (!byNumber.has(number)) {
            byNumber.set(number, {
                number,
                name: m.round.name || `Round ${number}`,
                abbreviation: m.round.abbreviation || String(number),
                matches: [],
            });
        }
        byNumber.get(number).matches.push(m);
    }
    return [...byNumber.values()].sort((a, b) => a.number - b.number);
}

/**
 * Pick which season to show from candidate seasons (newest first), each with its fixture.
 * Prefer the newest season whose first match is within `leadDays`; otherwise the newest
 * season that has started; otherwise the newest season with a published fixture.
 *
 * @param {{ year: number, matches: object[] }[]} candidates
 */
function pickSeason(candidates, nowMs, { leadDays }) {
    const withFixture = candidates
        .filter(c => Array.isArray(c.matches) && c.matches.length > 0)
        .sort((a, b) => b.year - a.year);
    for (const c of withFixture) {
        const start = firstStart(c.matches);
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
function pickCurrentRound(matches, nowMs, { switchDays }) {
    const rounds = groupByRound(matches);
    if (rounds.length === 0) return null;

    const liveRounds = rounds.filter(r => r.matches.some(m => matchPhase(m.status) === 'live'));
    if (liveRounds.length > 0) return liveRounds[0].number;

    const isPending = m => {
        if (matchPhase(m.status) !== 'upcoming') return false;
        const t = parseAflTime(m.utcStartTime);
        return Number.isNaN(t) || nowMs - t < STALE_UPCOMING_MS;
    };
    const nextIndex = rounds.findIndex(r => r.matches.some(isPending));
    if (nextIndex === -1) return rounds[rounds.length - 1].number;
    if (nextIndex === 0) return rounds[0].number;

    const next = rounds[nextIndex];
    const start = firstStart(next.matches);
    if (Number.isNaN(start) || start - nowMs <= switchDays * DAY_MS) return next.number;
    return rounds[nextIndex - 1].number;
}

module.exports = { pickSeason, pickCurrentRound, groupByRound, firstStart, DAY_MS };
