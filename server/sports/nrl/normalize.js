'use strict';

/**
 * Maps nrl.com draw and match-centre payloads onto the shapes the frontend consumes.
 */

const { BASE } = require('./api');
const { estimateSuperCoach } = require('./supercoach');

const GAME_SECONDS = 80 * 60;
const THEME_KEY_RE = /^[a-z0-9-]+$/;

/** @returns {'upcoming' | 'live' | 'finished'} */
function nrlPhase(matchMode, matchState) {
    if (matchMode === 'Pre') return 'upcoming';
    if (matchMode === 'Post' || matchState === 'FullTime') return 'finished';
    if (matchMode === 'Current') return 'live';
    return matchState && matchState !== 'Upcoming' ? 'live' : 'upcoming';
}

/** "2026-r27-bulldogs-v-broncos" from "/draw/nrl-premiership/2026/round-27/bulldogs-v-broncos/". */
function matchIdFromUrl(url) {
    const m = /^\/draw\/[a-z0-9-]+\/(\d{4})\/([a-z0-9-]+)\/([a-z0-9-]+)\/$/.exec(url || '');
    if (!m) return null;
    const round = m[2].replace(/^round-/, 'r');
    return `${m[1]}-${round}-${m[3]}`;
}

/** "27" for Round 27; "FW1"…"GF" for finals. */
function roundLabel(name, number) {
    if (/^Round \d+$/.test(name || '')) return String(number);
    if (/grand final/i.test(name || '')) return 'GF';
    const week = /finals week (\d)/i.exec(name || '');
    if (week) return `FW${week[1]}`;
    return String(number);
}

function logoUrl(team) {
    const key = team?.theme?.key;
    if (!THEME_KEY_RE.test(key || '')) return null;
    const version = team.theme.logos?.['badge.svg'];
    return `${BASE}/.theme/${key}/badge.svg${version ? `?bust=${encodeURIComponent(version)}` : ''}`;
}

function absoluteImage(path) {
    if (typeof path !== 'string' || !path.startsWith('/remote.axd?')) return null;
    return BASE + path.replace(/ /g, '%20');
}

const n = v => (Number.isFinite(Number(v)) ? Number(v) : 0);

function formatClock(seconds) {
    const s = Math.max(0, Math.floor(n(seconds)));
    return `${String(Math.floor(s / 60)).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}`;
}

/** Clock state from either match-centre data (gameSeconds) or the draw ("52:13"). */
function clockState(phase, matchState, gameSeconds) {
    if (phase === 'upcoming') return { phase, quarter: 0, label: '', percent: 0 };
    if (phase === 'finished') return { phase, quarter: 2, label: 'Full Time', percent: 100 };
    const secs = n(gameSeconds);
    const half = secs >= GAME_SECONDS / 2 || matchState === 'SecondHalf' || matchState === 'ExtraTime' ? 2 : 1;
    if (matchState === 'HalfTime') return { phase, quarter: 1, label: 'Half Time', percent: 50 };
    const percent = Math.round(Math.min(secs / GAME_SECONDS, 0.99) * 100);
    return { phase, quarter: half, label: `${half === 1 ? '1st' : '2nd'} Half ${formatClock(secs)}`, percent };
}

function parseGameTime(text) {
    const m = /^(\d+):(\d{2})$/.exec(text || '');
    return m ? Number(m[1]) * 60 + Number(m[2]) : 0;
}

/** Normalised fixture from one draw entry. */
function toFixture(round, fixture) {
    const startMs = Date.parse(fixture.clock?.kickOffTimeLong);
    return {
        id: matchIdFromUrl(fixture.matchCentreUrl),
        round: round.number,
        roundName: round.name,
        roundAbbr: roundLabel(round.name, round.number),
        phase: nrlPhase(fixture.matchMode, fixture.matchState),
        startMs: Number.isFinite(startMs) ? startMs : NaN,
        raw: fixture,
    };
}

/** Fixture-list entry; `match` (match-centre data) is optional and fresher. */
function toGame(fixture, match) {
    const raw = fixture.raw;
    const phase = match ? nrlPhase(match.matchMode, match.matchState) : fixture.phase;
    const state = match?.matchState ?? raw.matchState;
    const secs = match ? match.gameSeconds : parseGameTime(raw.clock?.gameTime);
    const clock = clockState(phase, state, secs);
    const home = match?.homeTeam || raw.homeTeam || {};
    const away = match?.awayTeam || raw.awayTeam || {};
    return {
        link: fixture.id,
        date: Number.isFinite(fixture.startMs) ? new Date(fixture.startMs).toISOString() : null,
        round: fixture.round,
        roundName: fixture.roundName,
        status: state || '',
        live: clock.phase === 'live' ? 1 : 0,
        finished: clock.phase === 'finished' ? 1 : 0,
        time: clock.label,
        location: [raw.venue, raw.venueCity].filter(Boolean).join(', '),
        team0: home.nickName || home.name || 'TBA',
        team1: away.nickName || away.name || 'TBA',
        team0logo: logoUrl(raw.homeTeam),
        team1logo: logoUrl(raw.awayTeam),
        team0score: n(home.score),
        team1score: n(away.score),
    };
}

/** Missed goal attempts per player, from the match timeline. */
function missedGoalsByPlayer(timeline) {
    const counts = new Map();
    for (const event of timeline || []) {
        if (event.type === 'GoalMissed' && event.playerId != null) {
            counts.set(event.playerId, (counts.get(event.playerId) || 0) + 1);
        }
    }
    return counts;
}

/**
 * Player rows for one match.
 * @param {Map<string, object>} fantasyPlayers  NRL Fantasy directory keyed by player id
 */
function toPlayers(fixture, match, fantasyPlayers = new Map()) {
    const game = toGame(fixture, match);
    const phase = nrlPhase(match.matchMode, match.matchState);
    const clock = clockState(phase, match.matchState, match.gameSeconds);
    const missedGoals = missedGoalsByPlayer(match.timeline);
    const sides = [
        { side: 0, team: match.homeTeam, stats: match.stats?.players?.homeTeam, name: game.team0, score: game.team0score },
        { side: 1, team: match.awayTeam, stats: match.stats?.players?.awayTeam, name: game.team1, score: game.team1score },
    ];

    const players = [];
    for (const { side, team, stats, name: teamName, score } of sides) {
        const statsById = new Map((stats || []).map(s => [s.playerId, s]));
        for (const info of team?.players || []) {
            const s = statsById.get(info.playerId) || {};
            const minutes = n(s.minutesPlayed);
            // Named reserves who never took the field are dropped once the game has started.
            if (info.position === 'Reserve' && minutes === 0 && phase !== 'upcoming') continue;

            const counts = {
                tries: n(s.tries),
                tryAssists: n(s.tryAssists),
                lineBreaks: n(s.lineBreaks),
                lineBreakAssists: n(s.lineBreakAssists),
                tackleBreaks: n(s.tackleBreaks),
                offloads: n(s.offloads),
                runs: n(s.allRuns),
                runMetres: n(s.allRunMetres),
                tackles: n(s.tacklesMade),
                missedTackles: n(s.missedTackles),
                goals: n(s.conversions) + n(s.penaltyGoals),
                missedGoals: missedGoals.get(info.playerId) || 0,
                fieldGoals: n(s.onePointFieldGoals),
                twoPointFieldGoals: n(s.twoPointFieldGoals),
                forcedDropOuts: n(s.forcedDropOutKicks),
                kicks4020: n(s.fortyTwentyKicks) + n(s.twentyFortyKicks),
                intercepts: n(s.intercepts),
                kicksDead: n(s.kicksDead),
                errors: n(s.errors),
                penalties: n(s.penalties),
                sinBins: n(s.sinBins),
                sendOffs: n(s.sendOffs),
            };
            const supercoach = estimateSuperCoach(counts);
            const fp = fantasyPlayers.get(String(info.playerId));
            const playerName = `${(info.firstName || '').charAt(0)}.${info.lastName || ''}`;
            const number = n(info.number);

            players.push({
                playerID: `${playerName}-${number}`,
                sourceId: String(info.playerId),
                number,
                name: playerName,
                fullName: [info.firstName, info.lastName].filter(Boolean).join(' '),
                fieldPosition: info.position || '',
                ...counts,
                minutes,
                fantasy: n(s.fantasyPointsTotal),
                supercoach: supercoach.total,
                supercoachBreakdown: supercoach.breakdown,
                fantasyAvg: fp?.avg ?? null,
                price: fp?.price ? fp.price.toLocaleString('en-AU') : null,
                position: fp?.positions || '',
                team: side,
                teamName,
                teamLogo: side === 0 ? game.team0logo : game.team1logo,
                teamScore: String(score),
                teamScoreTotal: score,
                time: clock.label,
                quarter: clock.quarter,
                live: clock.phase === 'live' ? 1 : 0,
                gamePercentage: clock.percent,
                onField: info.isOnField ? 1 : 0,
                benched: phase === 'live' && !info.isOnField ? 1 : 0,
                round: String(fixture.round),
                roundName: fixture.roundName,
                date: game.date,
                trimmedLink: fixture.id,
                photo: absoluteImage(info.headImage),
            });
        }
    }
    return players;
}

module.exports = { toFixture, toGame, toPlayers, nrlPhase, matchIdFromUrl, clockState, roundLabel };
