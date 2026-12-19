'use strict';

const path = require('path');

require('dotenv').config({ path: path.join(__dirname, '..', '.env') });

function intEnv(name, fallback, { min = -Infinity } = {}) {
    const raw = process.env[name];
    if (raw === undefined || raw === '') return fallback;
    const value = Number(raw);
    if (!Number.isInteger(value) || value < min) {
        throw new Error(`Environment variable ${name} must be an integer >= ${min}, got "${raw}"`);
    }
    return value;
}

function loadConfig() {
    return Object.freeze({
        port: intEnv('PORT', 5000, { min: 0 }),
        dataDir: path.resolve(process.env.DATA_DIR || path.join(__dirname, '..', 'data')),
        // Postgres connection string. When set, data is stored there instead of DATA_DIR.
        databaseUrl: process.env.DATABASE_URL || null,
        // Force a season (e.g. 2027). Leave unset to pick it automatically.
        seasonYears: {
            afl: intEnv('AFL_SEASON', null, { min: 2012 }),
            nrl: intEnv('NRL_SEASON', null, { min: 1998 }),
        },
        // Show next season's fixture this many days before its first match.
        preseasonLeadDays: intEnv('PRESEASON_LEAD_DAYS', 30, { min: 0 }),
        // Move to the next round this many days before its first match.
        roundSwitchDays: intEnv('ROUND_SWITCH_DAYS', 4, { min: 0 }),
        livePollMs: intEnv('LIVE_POLL_MS', 30_000, { min: 5_000 }),
        fixturePollMs: intEnv('FIXTURE_POLL_MS', 120_000, { min: 30_000 }),
        fantasyTtlMs: intEnv('FANTASY_TTL_MS', 3 * 60 * 60 * 1000, { min: 60_000 }),
        // Set to 1 behind a reverse proxy (Render, Fly, nginx) so client IPs are correct.
        trustProxy: process.env.TRUST_PROXY === '1',
    });
}

module.exports = { loadConfig };
