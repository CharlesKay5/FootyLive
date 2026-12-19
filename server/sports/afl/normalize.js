'use strict';

/**
 * Maps raw AFL API payloads onto the shapes the frontend consumes. Everything that knows
 * about the AFL's field names lives here (and in sources/), so a change upstream is a
 * change in one place.
 */

const { fantasyPoints, toCount } = require('./fantasy');
const { resolveTeam } = require('./teams');
const { matchPhase, toIsoUtc } = require('./matchStatus');

// Rough length of a quarter including stoppage time, used only for the game-progress estimate.
const EST_PERIOD_SECONDS = 30 * 60;
const BREAK_LABELS = { 1: 'Quarter Time', 2: 'Half Time', 3: 'Three Quarter Time' };

const logoUrl = team => `/svg/${encodeURIComponent(team.icon)}.svg`;

function formatClock(totalSeconds) {
    const s = Math.max(0, Math.floor(toCount(totalSeconds)));
    return `${String(Math.floor(s / 60)).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}`;
}

/**
 * Derive the game clock from a matchItem payload.
 * @returns {{ phase: string, quarter: number, label: string, percent: number }}
 */
function clockState(status, matchItem) {
    const phase = matchPhase(status);
    if (phase === 'upcoming') return { phase, quarter: 0, label: '', percent: 0 };
    if (phase === 'finished') return { phase, quarter: 4, label: 'Full Time', percent: 100 };

    const periods = (matchItem?.score?.matchClock?.periods || [])
        .filter(p => Number.isInteger(p.periodNumber))
        .sort((a, b) => a.periodNumber - b.periodNumber);
    const started = periods.filter(p => p.periodCompleted || toCount(p.periodSeconds) > 0);
    if (started.length === 0) return { phase, quarter: 1, label: 'Q1 00:00', percent: 0 };

    const current = started[started.length - 1];
    const n = current.periodNumber;
    const quarter = Math.min(n, 4);
    if (current.periodCompleted) {
        // Between quarters (or waiting on the final siren status to flip).
        return { phase, quarter, label: BREAK_LABELS[n] || 'Full Time', percent: Math.min(n, 4) * 25 };
    }
    const fraction = Math.min(toCount(current.periodSeconds) / EST_PERIOD_SECONDS, 0.99);
    const percent = n > 4 ? 99 : Math.round((n - 1) * 25 + fraction * 25);
    return { phase, quarter, label: `Q${n} ${formatClock(current.periodSeconds)}`, percent };
}

function scoreLine(score) {
    const goals = toCount(score?.goals);
    const behinds = toCount(score?.behinds);
    const total = score?.totalScore != null ? toCount(score.totalScore) : goals * 6 + behinds;
    return { goals, behinds, total };
}

/** Scores for both teams, preferring live matchItem data over the fixture list. */
function matchScores(match, matchItem) {
    const live = matchItem?.score;
    return {
        home: scoreLine(live?.homeTeamScore?.matchScore || match.home?.score),
        away: scoreLine(live?.awayTeamScore?.matchScore || match.away?.score),
    };
}

/** One fixture-list entry. `matchItem` is optional (only fetched for live/finished games). */
function toFixtureGame(match, matchItem) {
    const home = resolveTeam(match.home?.team);
    const away = resolveTeam(match.away?.team);
    const status = matchItem?.score?.status || match.status;
    const clock = clockState(status, matchItem);
    const scores = matchScores(match, matchItem);
    return {
        link: match.providerId,
        date: toIsoUtc(match.utcStartTime),
        round: match.round?.roundNumber ?? null,
        roundName: match.round?.name || '',
        status,
        live: clock.phase === 'live' ? 1 : 0,
        finished: clock.phase === 'finished' ? 1 : 0,
        time: clock.label,
        location: match.venue?.name || '',
        team0: home.name,
        team1: away.name,
        team0logo: logoUrl(home),
        team1logo: logoUrl(away),
        team0score: scores.home.total,
        team1score: scores.away.total,
    };
}

function shortName(givenName, surname) {
    const initial = (givenName || '').trim().charAt(0);
    const last = (surname || '').trim();
    return initial ? `${initial}.${last}` : last;
}

function formatPrice(cost) {
    const n = Number(cost);
    return Number.isFinite(n) && n > 0 ? n.toLocaleString('en-AU') : null;
}

/**
 * Player rows for one match.
 * @param {object} match         entry from the season fixture
 * @param {object} matchItem     /matchItem payload (scores, clock)
 * @param {object} playerStats   /playerStats/match payload
 * @param {Map<string, object>} fantasyPlayers  AFL Fantasy directory keyed by numeric id
 */
function toPlayers(match, matchItem, playerStats, fantasyPlayers = new Map()) {
    const status = matchItem?.score?.status || match.status;
    const clock = clockState(status, matchItem);
    const scores = matchScores(match, matchItem);
    const sides = [
        { side: 0, team: resolveTeam(match.home?.team), score: scores.home, rows: playerStats?.homeTeamPlayerStats },
        { side: 1, team: resolveTeam(match.away?.team), score: scores.away, rows: playerStats?.awayTeamPlayerStats },
    ];

    const players = [];
    for (const { side, team, score, rows } of sides) {
        for (const row of rows || []) {
            const info = row.player?.player?.player || row.playerStats?.player || {};
            const stats = row.playerStats?.stats || {};
            const number = toCount(row.player?.jumperNumber ?? info.playerJumperNumber);
            const name = shortName(info.playerName?.givenName, info.playerName?.surname);
            const aflId = info.playerId || null;
            const fantasyId = aflId ? aflId.replace(/^CD_I/, '') : null;
            const fp = fantasyId ? fantasyPlayers.get(fantasyId) : undefined;
            const fieldPosition = row.player?.player?.position || '';

            const counts = {
                goals: toCount(stats.goals),
                behinds: toCount(stats.behinds),
                kicks: toCount(stats.kicks),
                handballs: toCount(stats.handballs),
                marks: toCount(stats.marks),
                tackles: toCount(stats.tackles),
                hitouts: toCount(stats.hitouts),
                freesfor: toCount(stats.freesFor),
                freesagainst: toCount(stats.freesAgainst),
            };

            players.push({
                playerID: `${name}-${number}`,
                sourceId: aflId,
                number,
                name,
                fullName: [info.playerName?.givenName, info.playerName?.surname].filter(Boolean).join(' '),
                ...counts,
                fantasy: fantasyPoints(counts),
                officialFantasy: Number.isFinite(stats.dreamTeamPoints) ? stats.dreamTeamPoints : null,
                tog: toCount(row.playerStats?.timeOnGroundPercentage),
                fantasyAvg: fp?.avg ?? null,
                price: formatPrice(fp?.price),
                // The AFL does not publish breakevens in any open feed.
                breakeven: null,
                position: fp?.positions || '',
                fieldPosition,
                team: side,
                teamName: team.name,
                teamLogo: logoUrl(team),
                teamScore: `${score.goals}.${score.behinds}`,
                teamScoreTotal: score.total,
                time: clock.label,
                quarter: clock.quarter,
                live: clock.phase === 'live' ? 1 : 0,
                gamePercentage: clock.percent,
                sub: fieldPosition === 'SUB' ? 1 : 0,
                // Not available from the AFL feed; kept so the frontend contract is stable.
                benched: 0,
                injured: 0,
                subbedout: 0,
                tagged: 0,
                tagger: 0,
                round: String(match.round?.roundNumber ?? ''),
                roundName: match.round?.name || '',
                date: toIsoUtc(match.utcStartTime),
                trimmedLink: match.providerId,
                // photoURL contains raw spaces ("AFL Tenant"); encode only those so an
                // already-encoded URL isn't double-encoded.
                photo: typeof row.player?.photoURL === 'string' ? row.player.photoURL.replace(/ /g, '%20') : null,
            });
        }
    }
    return players;
}

module.exports = { toFixtureGame, toPlayers, clockState, formatClock, shortName };
