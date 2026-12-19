'use strict';

/**
 * Postgres-backed key/value store with the same interface as jsonStore. Used when
 * DATABASE_URL is set, so data survives restarts on hosts with a throwaway disk.
 * Works with any Postgres: Neon, Supabase, Render, a local install...
 *
 * One table, created on first use:
 *   footylive_kv (key text primary key, value jsonb, updated_at timestamptz)
 */

const NAME_RE = /^[A-Za-z0-9_.-]+$/;

function createPgPool(connectionString) {
    const { Pool } = require('pg');
    const local = /@(localhost|127\.0\.0\.1)[:/]/.test(connectionString);
    return new Pool({
        connectionString,
        max: 3,
        idleTimeoutMillis: 30_000,
        // Hosted Postgres requires TLS; a local database usually doesn't offer it.
        ssl: local ? false : { rejectUnauthorized: true },
    });
}

/**
 * @param {import('pg').Pool} pool   shared pool
 * @param {string} namespace         key prefix, e.g. "matches"
 */
// Table creation runs once per pool, however many namespaces share it.
const schemaReady = new WeakMap();

function ensureSchema(pool) {
    if (!schemaReady.has(pool)) {
        const ready = pool.query(`
            create table if not exists footylive_kv (
                key text primary key,
                value jsonb not null,
                updated_at timestamptz not null default now()
            )`).catch(err => { schemaReady.delete(pool); throw err; });
        schemaReady.set(pool, ready);
    }
    return schemaReady.get(pool);
}

function createPgStore(pool, namespace) {
    const init = () => ensureSchema(pool);

    function keyFor(name) {
        if (!NAME_RE.test(name) || name.includes('..')) throw new Error(`Invalid store key: ${name}`);
        return `${namespace}/${name}`;
    }

    async function read(name) {
        const key = keyFor(name);
        await init();
        const { rows } = await pool.query('select value from footylive_kv where key = $1', [key]);
        return rows.length ? rows[0].value : null;
    }

    async function write(name, data) {
        const key = keyFor(name);
        await init();
        await pool.query(
            `insert into footylive_kv (key, value, updated_at) values ($1, $2, now())
             on conflict (key) do update set value = excluded.value, updated_at = now()`,
            [key, JSON.stringify(data)],
        );
    }

    return { read, write };
}

module.exports = { createPgPool, createPgStore };
