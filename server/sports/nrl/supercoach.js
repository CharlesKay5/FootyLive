'use strict';

/**
 * NRL SuperCoach score ESTIMATE from nrl.com's stats.
 *
 * Point values: the long-standing SuperCoach NRL table (nrlsupercoachstats.com FAQ and
 * Wikipedia agree), whose attacking values the 2026 CODE Sports SuperCoach dictionary
 * repeats (try 17, try assist 12, line break 10, line break assist 8, goal 4, 40/20 10).
 * Since 2026 SuperCoach uses the NRL's own (Stats Perform) stats — the same feed nrl.com
 * serves — so the counting stats themselves should match.
 *
 * Why it's an estimate and not exact:
 *  - Hit-ups score 2 if 8m or more, 1 if shorter. nrl.com gives only total runs and run
 *    metres, so the 8m+ share is estimated (see estimateLongRuns).
 *  - Offloads score 4 if effective, 2 if not. nrl.com doesn't split them; all are scored
 *    as effective, so this can over-count.
 *  - Not published by nrl.com, so not counted: try contributions (+4), held up in goal
 *    (+3), kick-and-regather breaks (+8), missed field goals (-1).
 *  - Send-off is -16 on Wikipedia but -10 on the nrlsupercoachstats FAQ; -16 is used.
 *
 * Edit POINTS below if the official table turns out to differ.
 */

const POINTS = Object.freeze({
    tries: 17,
    tryAssists: 12,
    goals: 4,
    missedGoals: -2,
    fieldGoals: 5,
    twoPointFieldGoals: 10,
    tackles: 1,
    missedTackles: -1,
    tackleBreaks: 2,
    forcedDropOuts: 6,
    offloads: 4,
    lineBreaks: 10,
    lineBreakAssists: 8,
    kicks4020: 10,
    intercepts: 5,
    kicksDead: -3,
    penalties: -2,
    errors: -2,
    sinBins: -8,
    sendOffs: -16,
});

// Every run scores at least 1; runs of 8m+ score 1 more.
const RUN_POINTS = 1;
const LONG_RUN_BONUS = 1;
const LONG_RUN_METRES = 8;

/** Standard normal CDF (Abramowitz & Stegun 7.1.26 via erf). */
function normalCdf(z) {
    const t = 1 / (1 + 0.3275911 * Math.abs(z) / Math.SQRT2);
    const erf = 1 - (((((1.061405429 * t - 1.453152027) * t) + 1.421413741) * t - 0.284496736) * t + 0.254829592) * t
        * Math.exp(-(z * z) / 2);
    return z >= 0 ? (1 + erf) / 2 : (1 - erf) / 2;
}

/**
 * Estimated number of runs of 8m or more, from total runs and metres. Assumes run lengths
 * are roughly normal around the player's average with a spread of 60% of that average.
 * This is a heuristic, not a measured distribution.
 */
function estimateLongRuns(runs, metres) {
    if (!(runs > 0) || !(metres > 0)) return 0;
    const mean = metres / runs;
    const sd = Math.max(mean * 0.6, 1);
    return runs * normalCdf((mean - LONG_RUN_METRES) / sd);
}

const n = v => (Number.isFinite(Number(v)) ? Number(v) : 0);

/**
 * @param {object} s  normalised player stats (see ./normalize.js)
 * @returns {{ total: number, breakdown: Record<string, number> }}
 */
function estimateSuperCoach(s) {
    const breakdown = {};
    for (const [stat, points] of Object.entries(POINTS)) {
        const value = n(s[stat]) * points;
        if (value !== 0) breakdown[stat] = value;
    }
    const runs = n(s.runs);
    if (runs > 0) {
        breakdown.runs = runs * RUN_POINTS;
        const longRuns = estimateLongRuns(runs, n(s.runMetres));
        if (longRuns > 0) breakdown.longRunsEstimate = Math.round(longRuns * LONG_RUN_BONUS * 10) / 10;
    }
    const total = Math.round(Object.values(breakdown).reduce((a, b) => a + b, 0));
    return { total, breakdown };
}

/** Stats the live timeline tracks, with their SuperCoach value (runs at the base 1 point). */
const TIMELINE_SCORING = Object.freeze({
    tries: { points: POINTS.tries, label: 'T' },
    tryAssists: { points: POINTS.tryAssists, label: 'TA' },
    lineBreaks: { points: POINTS.lineBreaks, label: 'LB' },
    lineBreakAssists: { points: POINTS.lineBreakAssists, label: 'LBA' },
    tackleBreaks: { points: POINTS.tackleBreaks, label: 'TB' },
    offloads: { points: POINTS.offloads, label: 'OL' },
    runs: { points: RUN_POINTS, label: 'run' },
    tackles: { points: POINTS.tackles, label: 'tkl' },
    missedTackles: { points: POINTS.missedTackles, label: 'MT' },
    goals: { points: POINTS.goals, label: 'G' },
    missedGoals: { points: POINTS.missedGoals, label: 'MG' },
    fieldGoals: { points: POINTS.fieldGoals, label: 'FG' },
    twoPointFieldGoals: { points: POINTS.twoPointFieldGoals, label: '2FG' },
    forcedDropOuts: { points: POINTS.forcedDropOuts, label: 'FDO' },
    kicks4020: { points: POINTS.kicks4020, label: '40/20' },
    intercepts: { points: POINTS.intercepts, label: 'INT' },
    kicksDead: { points: POINTS.kicksDead, label: 'KD' },
    errors: { points: POINTS.errors, label: 'ER' },
    penalties: { points: POINTS.penalties, label: 'PC' },
    sinBins: { points: POINTS.sinBins, label: 'SB' },
    sendOffs: { points: POINTS.sendOffs, label: 'SO' },
});

module.exports = { POINTS, estimateSuperCoach, estimateLongRuns, TIMELINE_SCORING };
