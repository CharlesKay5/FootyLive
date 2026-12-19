'use strict';

const path = require('path');
const express = require('express');
const compression = require('compression');
const { MATCH_ID_RE } = require('./sources/aflApi');
const { ChatError } = require('./chat/chatService');

const PUBLIC_DIR = path.join(__dirname, '..', 'public');
const PLAYER_ID_MAX = 60;

/** Wrap an async route so rejections reach the error handler. */
const route = fn => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);

function validLink(link) {
    return typeof link === 'string' && MATCH_ID_RE.test(link);
}

/** Fixed-window per-IP rate limiter (in memory; fine for a single instance). */
function rateLimit({ windowMs, max }) {
    let hits = new Map();
    let windowStart = Date.now();
    return (req, res, next) => {
        if (Date.now() - windowStart > windowMs) {
            hits = new Map();
            windowStart = Date.now();
        }
        const count = (hits.get(req.ip) || 0) + 1;
        hits.set(req.ip, count);
        if (count > max) return res.status(429).json({ error: 'Too many requests, try again later' });
        next();
    };
}

// Fonts and icons come from Google Fonts and Font Awesome; player photos from the AFL CDN.
const CONTENT_SECURITY_POLICY = [
    "default-src 'self'",
    "script-src 'self' https://kit.fontawesome.com",
    "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com https://ka-f.fontawesome.com",
    "font-src 'self' https://fonts.gstatic.com https://ka-f.fontawesome.com",
    "img-src 'self' data: https://s.afl.com.au",
    "connect-src 'self' https://ka-f.fontawesome.com",
    "object-src 'none'",
    "base-uri 'self'",
    "frame-ancestors 'none'",
].join('; ');

/**
 * Builds the Express app. Services are injected so the app can be tested without network
 * access.
 */
function createApp({ seasonService, matchService, chatService, notify = () => {}, trustProxy = false }) {
    const app = express();
    app.disable('x-powered-by');
    if (trustProxy) app.set('trust proxy', 1);

    app.use(compression());
    app.use(express.json({ limit: '10kb' }));
    app.use((req, res, next) => {
        res.set('X-Content-Type-Options', 'nosniff');
        res.set('Referrer-Policy', 'same-origin');
        res.set('Content-Security-Policy', CONTENT_SECURITY_POLICY);
        next();
    });

    // Only the public/ folder is served, never server code or data.
    app.use(express.static(PUBLIC_DIR, {
        index: false,
        setHeaders(res, filePath) {
            if (/\.(svg|png|jpg|woff2)$/.test(filePath)) res.set('Cache-Control', 'public, max-age=604800');
        },
    }));

    // Health check for the host and for an uptime pinger that keeps a free instance awake.
    app.get('/healthz', (req, res) => {
        res.set('Cache-Control', 'no-store');
        res.json({ ok: true, seasonLoaded: seasonService.isReady() });
    });

    // ---- Pages -----------------------------------------------------------------------
    app.get('/', (req, res) => res.redirect('/fixture'));
    app.get('/fixture', (req, res) => res.sendFile(path.join(PUBLIC_DIR, 'fixture.html')));
    app.get('/fixture/:link', (req, res) => {
        if (!validLink(req.params.link)) return res.redirect('/fixture');
        res.sendFile(path.join(PUBLIC_DIR, 'match.html'));
    });

    // ---- API -------------------------------------------------------------------------
    const api = express.Router();
    api.use((req, res, next) => {
        res.set('Cache-Control', 'no-store');
        next();
    });

    const requireSeason = (req, res, next) => {
        if (!seasonService.isReady()) return res.status(503).json({ error: 'Loading fixture, try again shortly' });
        next();
    };
    api.use(['/season', '/rounds', '/matches'], requireSeason);

    api.get('/season', (req, res) => {
        res.json({
            season: seasonService.season(),
            currentRound: seasonService.currentRound(),
            rounds: seasonService.rounds(),
        });
    });

    api.get('/rounds/:number', (req, res) => {
        const number = Number(req.params.number);
        if (!Number.isInteger(number) || !seasonService.rounds().some(r => r.number === number)) {
            return res.status(404).json({ error: 'No such round' });
        }
        res.json({ round: number, games: matchService.gamesForRound(number) });
    });

    api.param('link', (req, res, next, link) => {
        if (!validLink(link)) return res.status(400).json({ error: 'Invalid match id' });
        next();
    });

    api.get('/matches/:link', route(async (req, res) => {
        const entry = await matchService.getMatch(req.params.link);
        if (!entry || entry.players.length === 0) {
            return res.status(404).json({ error: 'Stats for this game are not available yet. Check back closer to the first bounce.' });
        }
        res.json(entry);
    }));

    api.get('/matches/:link/timeline/:playerId', route(async (req, res) => {
        const { playerId } = req.params;
        if (playerId.length > PLAYER_ID_MAX) return res.status(400).json({ error: 'Invalid player id' });
        res.json(await matchService.timelineFor(req.params.link, playerId));
    }));

    // ---- Chat ------------------------------------------------------------------------
    // Rooms exist only for real matches, so nobody can create unlimited rooms.
    const requireKnownMatch = (req, res, next) => {
        if (!seasonService.matchById(req.params.link)) return res.status(404).json({ error: 'No such match' });
        next();
    };

    api.post('/chat/identity', rateLimit({ windowMs: 10 * 60_000, max: 20 }), route(async (req, res) => {
        res.json(await chatService.identify(req.body?.token));
    }));

    api.post('/chat/username', rateLimit({ windowMs: 10 * 60_000, max: 30 }), route(async (req, res) => {
        const { token, username, link } = req.body || {};
        const room = validLink(link) && seasonService.matchById(link) ? link : null;
        const result = await chatService.rename(token, username, room);
        if (room) notify({ type: 'chat', link: room });
        res.json(result);
    }));

    api.get('/chat/:link', requireKnownMatch, (req, res) => {
        res.json(chatService.messages(req.params.link));
    });

    api.post('/chat/:link', requireKnownMatch, (req, res) => {
        chatService.post(req.body?.token, req.params.link, req.body?.text);
        notify({ type: 'chat', link: req.params.link });
        res.status(201).json({ ok: true });
    });

    app.use('/api', api);

    app.use((req, res) => res.status(404).json({ error: 'Not found' }));

    // eslint-disable-next-line no-unused-vars
    app.use((err, req, res, next) => {
        if (err instanceof ChatError) return res.status(err.status).json({ error: err.message });
        if (err.type === 'entity.parse.failed' || err.type === 'entity.too.large') {
            return res.status(400).json({ error: 'Invalid request body' });
        }
        console.error(`[http] ${req.method} ${req.path}:`, err);
        res.status(500).json({ error: 'Internal server error' });
    });

    return app;
}

module.exports = { createApp };
