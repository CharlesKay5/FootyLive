'use strict';

/**
 * Player prices, averages and positions from an official fantasy game's public player
 * list. AFL Fantasy and NRL Fantasy run on the same platform and publish the same format.
 * Refreshed periodically; on failure the last good copy keeps being served.
 */

const { fetchJson: defaultFetchJson } = require('./http');

const RETRY_AFTER_FAILURE_MS = 5 * 60 * 1000;

function toFantasyPlayer(p, positions) {
    return {
        id: String(p.id),
        price: Number.isFinite(p.cost) ? p.cost : null,
        avg: Number.isFinite(p.stats?.avg_points) ? p.stats.avg_points : null,
        positions: (p.positions || []).map(n => positions[n]).filter(Boolean).join('/'),
    };
}

/**
 * @param {string} url                          players.json URL
 * @param {Record<number, string>} positions    numeric position code -> label
 */
function createFantasyDirectory({ url, positions, fetchJson = defaultFetchJson, ttlMs, now = Date.now, logger = console }) {
    let players = new Map();
    let fetchedAt = 0;
    let inFlight = null;

    async function refresh() {
        if (!inFlight) {
            inFlight = fetchJson(url, { timeoutMs: 20_000 })
                .then(list => {
                    if (!Array.isArray(list)) throw new Error('Unexpected fantasy players payload');
                    players = new Map(list.map(p => [String(p.id), toFantasyPlayer(p, positions)]));
                    fetchedAt = now();
                })
                .catch(err => {
                    // Back off so a dead endpoint doesn't stall every poll with a slow retry.
                    fetchedAt = now() - ttlMs + RETRY_AFTER_FAILURE_MS;
                    logger.warn(`[fantasy] refresh of ${url} failed, keeping ${players.size} cached players:`, err.message);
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
