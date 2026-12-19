'use strict';

const { toPlayers, toFixtureGame } = require('../domain/normalize');
const { diffSnapshots } = require('../domain/timeline');
const { matchPhase, parseAflTime } = require('../domain/matchStatus');

// A match marked "upcoming" is still polled for this long after its scheduled start, in
// case the AFL is slow to flip its status to live.
const LATE_START_WINDOW_MS = 5 * 60 * 60 * 1000;

/**
 * Fetches, caches and persists per-match data (player rows + scoreboard), and records the
 * scoring timeline by diffing successive snapshots of live matches.
 */
function createMatchService({ api, fantasy, store, seasonService, now = Date.now, logger = console }) {
    const cache = new Map(); // link -> { game, players, updatedAt }
    const timelines = new Map(); // link -> events[]
    const inFlight = new Map(); // link -> Promise

    async function loadTimeline(link) {
        if (!timelines.has(link)) timelines.set(link, (await store.read(`timeline-${link}`)) || []);
        return timelines.get(link);
    }

    async function loadCached(link) {
        if (cache.has(link)) return cache.get(link);
        const saved = await store.read(`match-${link}`);
        if (saved) cache.set(link, saved);
        return saved;
    }

    async function fetchMatch(link) {
        const match = seasonService.matchById(link);
        if (!match) throw new Error(`Match ${link} is not in the current season`);

        const [matchItem, playerStats, fantasyPlayers] = await Promise.all([
            api.getMatchItem(link),
            api.getPlayerStats(link),
            fantasy.get(),
        ]);
        const entry = {
            game: toFixtureGame(match, matchItem),
            players: toPlayers(match, matchItem, playerStats, fantasyPlayers),
            updatedAt: now(),
        };

        const previous = await loadCached(link);
        const events = diffSnapshots(previous?.players, entry.players);
        if (events.length > 0) {
            const timeline = await loadTimeline(link);
            timeline.push(...events);
            await store.write(`timeline-${link}`, timeline);
        }

        cache.set(link, entry);
        await store.write(`match-${link}`, entry);
        return entry;
    }

    /** Fetch fresh data for a match, sharing one request between concurrent callers. */
    function refreshMatch(link) {
        if (!inFlight.has(link)) {
            inFlight.set(link, fetchMatch(link).finally(() => inFlight.delete(link)));
        }
        return inFlight.get(link);
    }

    function hasStarted(match) {
        const phase = matchPhase(match.status);
        if (phase !== 'upcoming') return true;
        const start = parseAflTime(match.utcStartTime);
        return !Number.isNaN(start) && start <= now();
    }

    /**
     * Player rows + scoreboard for a match, or null if there is nothing to show yet.
     * Finished matches are fetched once and then served from disk.
     */
    async function getMatch(link) {
        const cached = await loadCached(link);
        const match = seasonService.matchById(link);
        if (!match) return cached; // an old match we stored earlier, or unknown

        const needsFetch = hasStarted(match) && (!cached || !cached.game.finished) && !isPolled(link);
        if (!needsFetch) return cached;
        try {
            return await refreshMatch(link);
        } catch (err) {
            logger.error(`[match] fetch failed for ${link}:`, err.message);
            return cached;
        }
    }

    /** Matches the live poller should refresh right now. */
    function activeMatches() {
        if (!seasonService.isReady()) return [];
        return seasonService.matches().filter(m => {
            const phase = matchPhase(m.status);
            if (phase === 'live') return true;
            if (cache.get(m.providerId)?.game.live) return true; // our data is fresher than the fixture
            if (phase !== 'upcoming') return false;
            const start = parseAflTime(m.utcStartTime);
            return !Number.isNaN(start) && start <= now() && now() - start < LATE_START_WINDOW_MS;
        });
    }

    // Links the poller refreshes; getMatch() leaves these to the poller to avoid a
    // request per page view.
    const polled = new Set();
    const isPolled = link => polled.has(link) && cache.has(link);

    /** Refresh every active match. Returns the links that were updated. */
    async function pollActive() {
        const active = activeMatches();
        polled.clear();
        active.forEach(m => polled.add(m.providerId));
        const results = await Promise.allSettled(active.map(m => refreshMatch(m.providerId)));
        const updated = [];
        results.forEach((r, i) => {
            const link = active[i].providerId;
            if (r.status === 'fulfilled') updated.push(link);
            else logger.error(`[poll] ${link} failed:`, r.reason?.message || r.reason);
        });
        return updated;
    }

    /** Fixture-list entries for a round, using live scoreboard data where we have it. */
    function gamesForRound(number) {
        return seasonService.matchesInRound(number)
            .map(m => cache.get(m.providerId)?.game || toFixtureGame(m))
            .sort((a, b) => String(a.date).localeCompare(String(b.date)));
    }

    async function timelineFor(link, playerId) {
        const timeline = await loadTimeline(link);
        return timeline.filter(e => e.playerId === playerId);
    }

    return { getMatch, refreshMatch, pollActive, activeMatches, gamesForRound, timelineFor };
}

module.exports = { createMatchService };
