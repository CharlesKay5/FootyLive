'use strict';

const { diffSnapshots } = require('./timeline');

// A match marked "upcoming" is still polled for this long after its scheduled start, in
// case the feed is slow to flip its status to live.
const LATE_START_WINDOW_MS = 5 * 60 * 60 * 1000;

/**
 * Fetches, caches and persists per-match data (player rows + scoreboard) for one sport,
 * and records the scoring timeline by diffing successive snapshots of live matches.
 *
 * @param {object} sport  adapter with fetchMatch(fixture), toGame(fixture), timelineScoring
 */
function createMatchService({ sport, store, seasonService, now = Date.now, logger = console }) {
    const cache = new Map(); // id -> { game, players, updatedAt }
    const timelines = new Map(); // id -> events[]
    const inFlight = new Map(); // id -> Promise
    const polled = new Set(); // ids the live poller is refreshing

    async function loadTimeline(id) {
        if (!timelines.has(id)) timelines.set(id, (await store.read(`timeline-${id}`)) || []);
        return timelines.get(id);
    }

    async function loadCached(id) {
        if (cache.has(id)) return cache.get(id);
        const saved = await store.read(`match-${id}`);
        if (saved) cache.set(id, saved);
        return saved;
    }

    async function fetchMatch(id) {
        const fixture = seasonService.fixtureById(id);
        if (!fixture) throw new Error(`Match ${id} is not in the current ${sport.name} season`);

        const { game, players } = await sport.fetchMatch(fixture);
        const entry = { game, players, updatedAt: now() };

        const previous = await loadCached(id);
        const events = diffSnapshots(previous?.players, entry.players, sport.timelineScoring);
        if (events.length > 0) {
            const timeline = await loadTimeline(id);
            timeline.push(...events);
            await store.write(`timeline-${id}`, timeline);
        }

        cache.set(id, entry);
        await store.write(`match-${id}`, entry);
        return entry;
    }

    /** Fetch fresh data for a match, sharing one request between concurrent callers. */
    function refreshMatch(id) {
        if (!inFlight.has(id)) {
            inFlight.set(id, fetchMatch(id).finally(() => inFlight.delete(id)));
        }
        return inFlight.get(id);
    }

    const hasStarted = f => f.phase !== 'upcoming' || (Number.isFinite(f.startMs) && f.startMs <= now());
    const isPolled = id => polled.has(id) && cache.has(id);

    /**
     * Player rows + scoreboard for a match, or null if there is nothing to show yet.
     * Finished matches are fetched once and then served from the store.
     */
    async function getMatch(id) {
        const cached = await loadCached(id);
        const fixture = seasonService.fixtureById(id);
        if (!fixture) return cached; // an old match we stored earlier, or unknown

        const needsFetch = hasStarted(fixture) && (!cached || !cached.game.finished) && !isPolled(id);
        if (!needsFetch) return cached;
        try {
            return await refreshMatch(id);
        } catch (err) {
            logger.error(`[${sport.id}] fetch failed for ${id}:`, err.message);
            return cached;
        }
    }

    /** Matches the live poller should refresh right now. */
    function activeMatches() {
        if (!seasonService.isReady()) return [];
        return seasonService.fixtures().filter(f => {
            if (f.phase === 'live') return true;
            if (cache.get(f.id)?.game.live) return true; // our data is fresher than the fixture
            if (f.phase !== 'upcoming') return false;
            return Number.isFinite(f.startMs) && f.startMs <= now() && now() - f.startMs < LATE_START_WINDOW_MS;
        });
    }

    /** Refresh every active match. Returns the ids that were updated. */
    async function pollActive() {
        const active = activeMatches();
        polled.clear();
        active.forEach(f => polled.add(f.id));
        const results = await Promise.allSettled(active.map(f => refreshMatch(f.id)));
        const updated = [];
        results.forEach((r, i) => {
            const id = active[i].id;
            if (r.status === 'fulfilled') updated.push(id);
            else logger.error(`[${sport.id}] poll of ${id} failed:`, r.reason?.message || r.reason);
        });
        return updated;
    }

    /** Fixture-list entries for a round, using live scoreboard data where we have it. */
    function gamesForRound(number) {
        return seasonService.fixturesInRound(number)
            .map(f => cache.get(f.id)?.game || sport.toGame(f))
            .sort((a, b) => String(a.date).localeCompare(String(b.date)));
    }

    async function timelineFor(id, playerId) {
        const timeline = await loadTimeline(id);
        return timeline.filter(e => e.playerId === playerId);
    }

    return { getMatch, refreshMatch, pollActive, activeMatches, gamesForRound, timelineFor };
}

module.exports = { createMatchService };
