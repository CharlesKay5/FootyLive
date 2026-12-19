'use strict';

/**
 * AFL Fantasy scoring. Points per stat, keyed by the stat names the frontend uses.
 * https://fantasy.afl.com.au (Help > Scoring)
 */
const STAT_POINTS = Object.freeze({
    kicks: 3,
    handballs: 2,
    marks: 3,
    tackles: 4,
    hitouts: 1,
    goals: 6,
    behinds: 1,
    freesfor: 1,
    freesagainst: -3,
});

/** Short labels used in the scoring timeline. */
const STAT_LABELS = Object.freeze({
    kicks: 'k',
    handballs: 'h',
    marks: 'm',
    tackles: 't',
    hitouts: 'ho',
    goals: 'g',
    behinds: 'b',
    freesfor: 'ff',
    freesagainst: 'fa',
});

const SCORING_STATS = Object.freeze(Object.keys(STAT_POINTS));

function toCount(value) {
    const n = Number(value);
    return Number.isFinite(n) ? n : 0;
}

/** Fantasy points for a set of counting stats (missing stats count as 0). */
function fantasyPoints(stats) {
    let total = 0;
    for (const stat of SCORING_STATS) {
        total += toCount(stats[stat]) * STAT_POINTS[stat];
    }
    return total;
}

module.exports = { STAT_POINTS, STAT_LABELS, SCORING_STATS, fantasyPoints, toCount };
