'use strict';

/**
 * Canonical team names keyed by the AFL's team providerId. The AFL feed renames
 * teams for themed rounds (e.g. "Narrm", "Walyalup"), so we key on the stable id.
 * `icon` must match a file in public/svg.
 */
const TEAMS = Object.freeze({
    CD_T10: { name: 'Adelaide Crows', icon: 'AdelaideCrows' },
    CD_T20: { name: 'Brisbane Lions', icon: 'BrisbaneLions' },
    CD_T30: { name: 'Carlton', icon: 'Carlton' },
    CD_T40: { name: 'Collingwood', icon: 'Collingwood' },
    CD_T50: { name: 'Essendon', icon: 'Essendon' },
    CD_T60: { name: 'Fremantle', icon: 'Fremantle' },
    CD_T70: { name: 'Geelong Cats', icon: 'GeelongCats' },
    CD_T1000: { name: 'Gold Coast SUNS', icon: 'GoldCoastSUNS' },
    CD_T1010: { name: 'GWS GIANTS', icon: 'GWSGIANTS' },
    CD_T80: { name: 'Hawthorn', icon: 'Hawthorn' },
    CD_T90: { name: 'Melbourne', icon: 'Melbourne' },
    CD_T100: { name: 'North Melbourne', icon: 'NorthMelbourne' },
    CD_T110: { name: 'Port Adelaide', icon: 'PortAdelaide' },
    CD_T120: { name: 'Richmond', icon: 'Richmond' },
    CD_T130: { name: 'St Kilda', icon: 'StKilda' },
    CD_T160: { name: 'Sydney Swans', icon: 'SydneySwans' },
    CD_T150: { name: 'West Coast Eagles', icon: 'WestCoastEagles' },
    CD_T140: { name: 'Western Bulldogs', icon: 'WesternBulldogs' },
});

/** Resolve a team from an AFL team object ({ providerId, name }) or a bare providerId. */
function resolveTeam(team) {
    const id = typeof team === 'string' ? team : team?.providerId;
    const known = id && TEAMS[id];
    if (known) return { id, ...known };
    const name = (typeof team === 'object' && team?.name) || 'Unknown';
    return { id: id || null, name, icon: name.replace(/\s+/g, '') };
}

module.exports = { TEAMS, resolveTeam };
