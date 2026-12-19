'use strict';

/**
 * Adapter for nrl.com's JSON endpoints — the ones its own draw and match-centre pages
 * load. Public but undocumented, so every URL and field name is confined to this file and
 * ./normalize.js.
 *
 *   /draw/data?competition=111&season=YYYY&round=N   one round of the draw
 *   <matchCentreUrl>data                             live match centre (stats, timeline)
 */

const { fetchJson: defaultFetchJson } = require('../../sources/http');

const BASE = 'https://www.nrl.com';
const PREMIERSHIP = 111; // NRL Telstra Premiership
const MATCH_URL_RE = /^\/draw\/[a-z0-9-]+\/\d{4}\/[a-z0-9-]+\/[a-z0-9-]+\/$/;
const HOUR_MS = 60 * 60 * 1000;

function assertMatchUrl(url) {
    if (!MATCH_URL_RE.test(url || '')) throw new Error(`Invalid NRL match URL: ${url}`);
}

function createNrlApi({ fetchJson = defaultFetchJson, now = Date.now, liveTtlMs = 2 * 60 * 1000 } = {}) {
    // `${season}/${round}` -> { data, fetchedAt, final }
    const roundCache = new Map();

    function getDraw({ season, round } = {}) {
        const params = new URLSearchParams({ competition: String(PREMIERSHIP) });
        if (season) params.set('season', String(season));
        if (round) params.set('round', String(round));
        return fetchJson(`${BASE}/draw/data?${params}`);
    }

    /** How long a cached round stays fresh: forever once finished, minutes near game time. */
    function ttlFor(data) {
        const fixtures = (data.fixtures || []).filter(f => f.type === 'Match');
        if (fixtures.length > 0 && fixtures.every(f => f.matchMode === 'Post')) return Infinity;
        const soon = fixtures.some(f => {
            const t = Date.parse(f.clock?.kickOffTimeLong);
            return f.matchMode === 'Current' || (Number.isFinite(t) && Math.abs(t - now()) < 24 * HOUR_MS);
        });
        return soon ? liveTtlMs : HOUR_MS;
    }

    async function getRound(season, round) {
        const key = `${season}/${round}`;
        const cached = roundCache.get(key);
        if (cached && now() - cached.fetchedAt < cached.ttl) return cached.data;
        try {
            const data = await getDraw({ season, round });
            roundCache.set(key, { data, fetchedAt: now(), ttl: ttlFor(data) });
            return data;
        } catch (err) {
            if (cached) return cached.data; // serve stale rather than lose the round
            throw err;
        }
    }

    /** Premiership seasons, newest first: [{ id, year, name }]. */
    async function listSeasons() {
        const draw = await getDraw();
        const competition = draw.filterCompetitions?.find(c => c.value === PREMIERSHIP)?.name || 'NRL Premiership';
        return (draw.filterSeasons || [])
            .map(s => Number(s.value))
            .filter(year => Number.isInteger(year) && year >= 1998)
            .sort((a, b) => b - a)
            .map(year => ({ id: year, year, name: `${year} ${competition}` }));
    }

    /**
     * Every fixture in a season, as [{ round: { number, name }, fixture }].
     * One request per round, cached as described in ttlFor().
     */
    async function listSeasonFixtures(season) {
        const first = await getDraw({ season });
        const rounds = (first.filterRounds || [])
            .map(r => ({ number: Number(r.value), name: r.name }))
            .filter(r => Number.isInteger(r.number))
            .sort((a, b) => a.number - b.number);
        const out = [];
        for (const round of rounds) {
            const data = round.number === first.selectedRoundId ? first : await getRound(season, round.number);
            for (const fixture of data.fixtures || []) {
                if (fixture.type === 'Match') out.push({ round, fixture });
            }
        }
        return out;
    }

    /** Live match-centre data for one match. */
    function getMatch(matchCentreUrl) {
        assertMatchUrl(matchCentreUrl);
        return fetchJson(`${BASE}${matchCentreUrl}data`);
    }

    return { listSeasons, listSeasonFixtures, getMatch };
}

module.exports = { createNrlApi, MATCH_URL_RE, BASE };
