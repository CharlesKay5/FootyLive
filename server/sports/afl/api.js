'use strict';

/**
 * Adapter for the AFL's own data APIs — the same ones afl.com.au and the AFL app use.
 * They are public but undocumented, so every endpoint and field name is confined to this
 * file and domain/normalize.js.
 *
 *   aflapi.afl.com.au/afl/v2  — seasons and fixtures (no auth)
 *   api.afl.com.au/cfs/afl    — live scores, clock, player stats (anonymous token)
 */

const { fetchJson: defaultFetchJson, HttpError } = require('../../sources/http');

const FIXTURE_BASE = 'https://aflapi.afl.com.au/afl/v2';
const STATS_BASE = 'https://api.afl.com.au/cfs/afl';
const TOKEN_TTL_MS = 20 * 60 * 1000;
// Men's premiership seasons have providerIds of the form CD_S<year>014.
const PREMIERSHIP_RE = /^CD_S(\d{4})014$/;
const MATCH_ID_RE = /^CD_M\d+$/;

function assertMatchId(matchId) {
    if (!MATCH_ID_RE.test(matchId)) throw new Error(`Invalid match id: ${matchId}`);
}

function createAflApi({ fetchJson = defaultFetchJson, now = Date.now } = {}) {
    let token = null;
    let tokenExpiresAt = 0;
    let tokenRequest = null;

    async function getToken({ force = false } = {}) {
        if (!force && token && now() < tokenExpiresAt) return token;
        // Share one in-flight request between concurrent callers.
        if (!tokenRequest) {
            tokenRequest = fetchJson(`${STATS_BASE}/WMCTok`, { method: 'POST', body: '' })
                .then(data => {
                    if (!data || typeof data.token !== 'string') throw new Error('AFL token response had no token');
                    token = data.token;
                    tokenExpiresAt = now() + TOKEN_TTL_MS;
                    return token;
                })
                .finally(() => { tokenRequest = null; });
        }
        return tokenRequest;
    }

    async function statsRequest(path) {
        const url = `${STATS_BASE}${path}`;
        const request = t => fetchJson(url, { headers: { 'x-media-mis-token': t } });
        try {
            return await request(await getToken());
        } catch (err) {
            if (err instanceof HttpError && (err.status === 401 || err.status === 403)) {
                return request(await getToken({ force: true }));
            }
            throw err;
        }
    }

    /** All men's premiership seasons, newest first: [{ id, year, providerId, name }]. */
    async function listPremiershipSeasons() {
        const data = await fetchJson(`${FIXTURE_BASE}/compseasons?pageSize=500`);
        return (data.compSeasons || [])
            .map(s => {
                const m = PREMIERSHIP_RE.exec(s.providerId || '');
                return m ? { id: s.id, year: Number(m[1]), providerId: s.providerId, name: s.name } : null;
            })
            .filter(Boolean)
            .sort((a, b) => b.year - a.year);
    }

    /** Every match in a season (follows pagination). */
    async function listSeasonMatches(compSeasonId) {
        if (!Number.isInteger(compSeasonId)) throw new Error(`Invalid season id: ${compSeasonId}`);
        const matches = [];
        for (let page = 0; ; page++) {
            const data = await fetchJson(
                `${FIXTURE_BASE}/matches?compSeasonId=${compSeasonId}&pageSize=300&page=${page}`,
            );
            matches.push(...(data.matches || []));
            const numPages = data.meta?.pagination?.numPages ?? 1;
            if (page + 1 >= numPages) break;
        }
        return matches;
    }

    /** Live score, clock and status for one match. */
    function getMatchItem(matchId) {
        assertMatchId(matchId);
        return statsRequest(`/matchItem/${matchId}`);
    }

    /** Per-player stats for one match. */
    function getPlayerStats(matchId) {
        assertMatchId(matchId);
        return statsRequest(`/playerStats/match/${matchId}`);
    }

    return { listPremiershipSeasons, listSeasonMatches, getMatchItem, getPlayerStats };
}

module.exports = { createAflApi, MATCH_ID_RE };
