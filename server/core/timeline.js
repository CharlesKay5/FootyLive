'use strict';

const playerKey = p => p.sourceId || p.playerID;

/**
 * Compare two snapshots of a match and emit one scoring event per changed stat.
 * Events are only produced for players present in both snapshots, so the first snapshot
 * after a restart (or a player's first appearance) never produces a burst of fake events.
 *
 * @param {Record<string, { points: number, label: string }>} scoring  stat -> points/label
 * @returns {{ playerId: string, quarter: number, time: string, stat: string,
 *             difference: number, fantasy: number }[]}
 */
function diffSnapshots(previousPlayers, nextPlayers, scoring) {
    if (!Array.isArray(previousPlayers) || previousPlayers.length === 0) return [];
    const previous = new Map(previousPlayers.map(p => [playerKey(p), p]));
    const events = [];

    for (const player of nextPlayers || []) {
        if (!player.live) continue;
        const before = previous.get(playerKey(player));
        if (!before) continue;
        const time = (player.time || '').split(' ').pop() || '';
        for (const [stat, { points, label }] of Object.entries(scoring)) {
            const difference = (player[stat] || 0) - (before[stat] || 0);
            if (!Number.isInteger(difference) || difference === 0) continue;
            events.push({
                playerId: player.playerID,
                quarter: player.quarter,
                time,
                stat: label,
                difference,
                fantasy: difference * points,
            });
        }
    }
    return events;
}

module.exports = { diffSnapshots };
