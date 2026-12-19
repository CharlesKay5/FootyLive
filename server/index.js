'use strict';

const http = require('http');
const path = require('path');
const { WebSocketServer, WebSocket } = require('ws');

const { loadConfig } = require('./config');
const { createApp } = require('./app');
const { createAflApi } = require('./sources/aflApi');
const { createFantasyDirectory } = require('./sources/aflFantasy');
const { createJsonStore } = require('./store/jsonStore');
const { createPgPool, createPgStore } = require('./store/pgStore');
const { createSeasonService } = require('./services/seasonService');
const { createMatchService } = require('./services/matchService');
const { createChatService } = require('./chat/chatService');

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
    const api = createAflApi();
    const fantasy = createFantasyDirectory({ ttlMs: config.fantasyTtlMs });
    let pool = null;
    let matchStore;
    let chatStore;
    if (config.databaseUrl) {
        pool = createPgPool(config.databaseUrl);
        matchStore = createPgStore(pool, 'matches');
        chatStore = createPgStore(pool, 'chat');
        console.log('[store] using Postgres (DATABASE_URL)');
    } else {
        matchStore = createJsonStore(path.join(config.dataDir, 'matches'));
        chatStore = createJsonStore(config.dataDir);
        console.log(`[store] using JSON files in ${config.dataDir}`);
    }

    const seasonService = createSeasonService({ api, config });
    const matchService = createMatchService({ api, fantasy, store: matchStore, seasonService });
    const chatService = createChatService({ store: chatStore });
    await chatService.load();

    let wss;
    const notify = message => {
        const data = JSON.stringify(message);
        for (const client of wss.clients) {
            if (client.readyState === WebSocket.OPEN) client.send(data);
        }
    };

    const app = createApp({ seasonService, matchService, chatService, notify, trustProxy: config.trustProxy });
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

    const timers = [
        every(config.fixturePollMs, 'fixture', async () => {
            await seasonService.refresh();
            notify({ type: 'fixture' });
        }, { retrySoon: () => !seasonService.isReady() }),
        every(config.livePollMs, 'live', async () => {
            if (!seasonService.isReady()) return;
            const updated = await matchService.pollActive();
            for (const link of updated) notify({ type: 'match', link });
            if (updated.length > 0) notify({ type: 'fixture' });
        }),
        heartbeat,
    ];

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
