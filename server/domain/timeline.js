'use strict';

const { STAT_POINTS, STAT_LABELS, SCORING_STATS } = require('./fantasy');

const playerKey = p => p.aflId || p.playerID;

/**
 * Compare two snapshots of a match and emit one scoring event per changed stat.
 * Events are only produced for players present in both snapshots, so the first snapshot
 * after a restart (or a player's first appearance) never produces a burst of fake events.
 *
 * @returns {{ playerId: string, quarter: number, time: string, stat: string,
 *             difference: number, fantasy: number }[]}
 */
function diffSnapshots(previousPlayers, nextPlayers) {
    if (!Array.isArray(previousPlayers) || previousPlayers.length === 0) return [];
    const previous = new Map(previousPlayers.map(p => [playerKey(p), p]));
    const events = [];

    for (const player of nextPlayers || []) {
        if (!player.live) continue;
        const before = previous.get(playerKey(player));
        if (!before) continue;
        const time = (player.time || '').split(' ')[1] || '';
        for (const stat of SCORING_STATS) {
            const difference = (player[stat] || 0) - (before[stat] || 0);
            if (!Number.isInteger(difference) || difference === 0) continue;
            events.push({
                playerId: player.playerID,
                quarter: player.quarter,
                time,
                stat: STAT_LABELS[stat],
                difference,
                fantasy: difference * STAT_POINTS[stat],
            });
        }
    }
    return events;
}

module.exports = { diffSnapshots };
