'use strict';

/**
 * Player prices, averages and positions from the AFL Fantasy game's public player list.
 * Refreshed periodically; on failure the last good copy keeps being served.
 */

const { fetchJson: defaultFetchJson } = require('./http');

const PLAYERS_URL = 'https://fantasy.afl.com.au/data/afl/players.json';
const POSITIONS = { 1: 'DEF', 2: 'MID', 3: 'RUC', 4: 'FWD' };
const RETRY_AFTER_FAILURE_MS = 5 * 60 * 1000;

function toFantasyPlayer(p) {
    return {
        id: String(p.id),
        price: Number.isFinite(p.cost) ? p.cost : null,
        avg: Number.isFinite(p.stats?.avg_points) ? p.stats.avg_points : null,
        positions: (p.positions || []).map(n => POSITIONS[n]).filter(Boolean).join('/'),
    };
}

function createFantasyDirectory({ fetchJson = defaultFetchJson, ttlMs, now = Date.now, logger = console } = {}) {
    let players = new Map();
    let fetchedAt = 0;
    let inFlight = null;

    async function refresh() {
        if (!inFlight) {
            inFlight = fetchJson(PLAYERS_URL, { timeoutMs: 20_000 })
                .then(list => {
                    if (!Array.isArray(list)) throw new Error('Unexpected AFL Fantasy players payload');
                    players = new Map(list.map(p => [String(p.id), toFantasyPlayer(p)]));
                    fetchedAt = now();
                })
                .catch(err => {
                    // Back off so a dead endpoint doesn't stall every poll with a slow retry.
                    fetchedAt = now() - ttlMs + RETRY_AFTER_FAILURE_MS;
                    logger.warn(`[fantasy] refresh failed, keeping ${players.size} cached players:`, err.message);
                })
                .finally(() => { inFlight = null; });
        }
        return inFlight;
    }

    /** Current directory; refreshes first if stale. Never throws. */
    async function get() {
        if (now() - fetchedAt > ttlMs) await refresh();
        return players;
    }

    return { get, refresh };
}

module.exports = { createFantasyDirectory, toFantasyPlayer };
