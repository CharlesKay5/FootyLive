'use strict';

const http = require('http');
const path = require('path');
const { WebSocketServer, WebSocket } = require('ws');

const { loadConfig } = require('./config');
const { createApp } = require('./app');
const { createJsonStore } = require('./store/jsonStore');
const { createPgPool, createPgStore } = require('./store/pgStore');
const { createSeasonService } = require('./core/seasonService');
const { createMatchService } = require('./core/matchService');
const { createChatService } = require('./chat/chatService');
const { createAflSport } = require('./sports/afl');
const { createNrlSport } = require('./sports/nrl');

/**
 * Run `fn` now and then every `ms`, never overlapping itself. If it fails while
 * `retrySoon()` is true, try again after 10s instead of waiting a full interval.
 */
function every(ms, name, fn, { retrySoon = () => false } = {}) {
    let running = false;
    const tick = async () => {
        if (running) return;
        running = true;
        try {
            await fn();
        } catch (err) {
            console.error(`[${name}]`, err.message || err);
            if (retrySoon()) setTimeout(tick, 10_000).unref();
        } finally {
            running = false;
        }
    };
    tick();
    return setInterval(tick, ms);
}

async function main() {
    const config = loadConfig();

    let pool = null;
    let storeFor;
    if (config.databaseUrl) {
        pool = createPgPool(config.databaseUrl);
        storeFor = namespace => createPgStore(pool, namespace);
        console.log('[store] using Postgres (DATABASE_URL)');
    } else {
        storeFor = namespace => createJsonStore(path.join(config.dataDir, namespace));
        console.log(`[store] using JSON files in ${config.dataDir}`);
    }

    const sportAdapters = [
        createAflSport({ fantasyTtlMs: config.fantasyTtlMs }),
        createNrlSport({ fantasyTtlMs: config.fantasyTtlMs }),
    ];
    const sports = new Map();
    for (const sport of sportAdapters) {
        const seasonService = createSeasonService({
            sport,
            config: {
                seasonYear: config.seasonYears[sport.id],
                preseasonLeadDays: config.preseasonLeadDays,
                roundSwitchDays: config.roundSwitchDays,
            },
        });
        const matchService = createMatchService({ sport, store: storeFor(`${sport.id}-matches`), seasonService });
        sports.set(sport.id, { sport, seasonService, matchService });
    }

    const chatService = createChatService({ store: storeFor('chat') });
    await chatService.load();

    let wss;
    const notify = message => {
        const data = JSON.stringify(message);
        for (const client of wss.clients) {
            if (client.readyState === WebSocket.OPEN) client.send(data);
        }
    };

    const app = createApp({ sports, chatService, notify, trustProxy: config.trustProxy });
    const server = http.createServer(app);

    // Server -> client notifications only; anything clients send is ignored.
    wss = new WebSocketServer({ server, path: '/ws', maxPayload: 1024 });
    const alive = new WeakSet();
    wss.on('connection', ws => {
        alive.add(ws);
        ws.on('pong', () => alive.add(ws));
        ws.on('error', err => console.warn('[ws] client error:', err.message));
    });
    // Drop connections that stop answering pings (e.g. phones that went to sleep).
    const heartbeat = setInterval(() => {
        for (const ws of wss.clients) {
            if (!alive.has(ws)) { ws.terminate(); continue; }
            alive.delete(ws);
            ws.ping();
        }
    }, 30_000);

    const timers = [heartbeat];
    for (const { sport, seasonService, matchService } of sports.values()) {
        timers.push(
            every(config.fixturePollMs, `${sport.id}-fixture`, async () => {
                await seasonService.refresh();
                notify({ type: 'fixture', sport: sport.id });
            }, { retrySoon: () => !seasonService.isReady() }),
            every(config.livePollMs, `${sport.id}-live`, async () => {
                if (!seasonService.isReady()) return;
                const updated = await matchService.pollActive();
                for (const link of updated) notify({ type: 'match', sport: sport.id, link });
                if (updated.length > 0) notify({ type: 'fixture', sport: sport.id });
            }),
        );
    }

    server.listen(config.port, () => console.log(`FootyLive listening on http://localhost:${config.port}`));

    const shutdown = signal => {
        console.log(`${signal} received, shutting down`);
        timers.forEach(clearInterval);
        wss.close();
        server.close(async () => {
            if (pool) await pool.end().catch(() => {});
            process.exit(0);
        });
        setTimeout(() => process.exit(0), 5_000).unref();
    };
    process.on('SIGTERM', shutdown);
    process.on('SIGINT', shutdown);
}

main().catch(err => {
    console.error('Failed to start:', err);
    process.exit(1);
});
