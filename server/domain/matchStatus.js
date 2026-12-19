'use strict';

/**
 * The AFL feed reports match status as a string. Known pre-game and post-game values are
 * listed; anything else (e.g. "LIVE") is treated as in progress.
 */
const UPCOMING = new Set(['SCHEDULED', 'UNCONFIRMED_TEAMS', 'CONFIRMED_TEAMS']);
const FINISHED = new Set(['CONCLUDED', 'POSTPONED', 'CANCELLED']);

/** @returns {'upcoming' | 'live' | 'finished'} */
function matchPhase(status) {
    if (!status || UPCOMING.has(status)) return 'upcoming';
    if (FINISHED.has(status)) return 'finished';
    return 'live';
}

/** Parse AFL timestamps such as "2026-04-30T09:30:00.000+0000" into epoch ms (NaN if invalid). */
function parseAflTime(value) {
    if (typeof value !== 'string') return NaN;
    // Normalise "+0000" to "+00:00" so every JS engine accepts it.
    return Date.parse(value.replace(/([+-]\d{2})(\d{2})$/, '$1:$2'));
}

/** ISO-8601 UTC string, or null for an unparseable time. */
function toIsoUtc(value) {
    const ms = parseAflTime(value);
    return Number.isNaN(ms) ? null : new Date(ms).toISOString();
}

module.exports = { matchPhase, parseAflTime, toIsoUtc };
