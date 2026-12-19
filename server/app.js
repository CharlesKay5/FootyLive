'use strict';

const path = require('path');
const express = require('express');
const compression = require('compression');
const { ChatError } = require('./chat/chatService');

const PUBLIC_DIR = path.join(__dirname, '..', 'public');
const PLAYER_ID_MAX = 60;

/** Wrap an async route so rejections reach the error handler. */
const route = fn => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);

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

// Fonts/icons: Google Fonts + Font Awesome. Images: AFL and NRL CDNs (photos, NRL logos).
const CONTENT_SECURITY_POLICY = [
    "default-src 'self'",
    "script-src 'self' https://kit.fontawesome.com",
    "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com https://ka-f.fontawesome.com",
    "font-src 'self' https://fonts.gstatic.com https://ka-f.fontawesome.com",
    "img-src 'self' data: https://s.afl.com.au https://www.nrl.com",
    "connect-src 'self' https://ka-f.fontawesome.com",
    "object-src 'none'",
    "base-uri 'self'",
    "frame-ancestors 'none'",
].join('; ');

/**
 * Builds the Express app. Services are injected so the app can be tested without network
 * access.
 *
 * @param {Map<string, { sport, seasonService, matchService }>} sports  keyed by sport id
 */
function createApp({ sports, chatService, notify = () => {}, trustProxy = false }) {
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

    const ready = () => [...sports.values()].every(s => s.seasonService.isReady());
    // Health check for the host and for an uptime pinger that keeps a free instance awake.
    app.get('/healthz', (req, res) => {
        res.set('Cache-Control', 'no-store');
        res.json({
            ok: true,
            seasonsLoaded: Object.fromEntries([...sports].map(([id, s]) => [id, s.seasonService.isReady()])),
            ready: ready(),
        });
    });

    // ---- Pages -----------------------------------------------------------------------
    const defaultSport = sports.keys().next().value;
    app.get('/', (req, res) => res.redirect(`/${defaultSport}`));
    // Links from the original site.
    app.get('/fixture', (req, res) => res.redirect(301, '/afl'));
    app.get('/fixture/:link', (req, res) => res.redirect(301, `/afl/match/${encodeURIComponent(req.params.link)}`));

    const pageSport = (req, res, next) => (sports.has(req.params.sport) ? next() : res.status(404).json({ error: 'Not found' }));
    app.get('/:sport', pageSport, (req, res) => res.sendFile(path.join(PUBLIC_DIR, 'fixture.html')));
    app.get('/:sport/match/:id', pageSport, (req, res) => {
        const { sport } = sports.get(req.params.sport);
        if (!sport.matchIdPattern.test(req.params.id)) return res.redirect(`/${req.params.sport}`);
        res.sendFile(path.join(PUBLIC_DIR, 'match.html'));
    });

    // ---- API -------------------------------------------------------------------------
    const api = express.Router();
    api.use((req, res, next) => {
        res.set('Cache-Control', 'no-store');
        next();
    });

    api.get('/sports', (req, res) => {
        res.json([...sports.values()].map(({ sport }) => ({ id: sport.id, name: sport.name })));
    });

    // ---- Chat (sport-independent routes first, so "chat" is never taken as a sport) --
    api.post('/chat/identity', rateLimit({ windowMs: 10 * 60_000, max: 20 }), route(async (req, res) => {
        res.json(await chatService.identify(req.body?.token));
    }));

    api.post('/chat/username', rateLimit({ windowMs: 10 * 60_000, max: 30 }), route(async (req, res) => {
        const { token, username, sport, link } = req.body || {};
        const entry = typeof sport === 'string' ? sports.get(sport) : null;
        const room = entry && typeof link === 'string' && entry.seasonService.fixtureById(link) ? `${sport}:${link}` : null;
        const result = await chatService.rename(token, username, room);
        if (room) notify({ type: 'chat', sport, link });
        res.json(result);
    }));

    // ---- Per-sport routes ------------------------------------------------------------
    api.param('sport', (req, res, next, id) => {
        const entry = sports.get(id);
        if (!entry) return res.status(404).json({ error: 'Unknown sport' });
        req.sport = entry;
        next();
    });
    api.param('id', (req, res, next, id) => {
        if (!req.sport.sport.matchIdPattern.test(id)) return res.status(400).json({ error: 'Invalid match id' });
        next();
    });
    const requireSeason = (req, res, next) => {
        if (!req.sport.seasonService.isReady()) return res.status(503).json({ error: 'Loading fixture, try again shortly' });
        next();
    };

    api.get('/:sport/season', requireSeason, (req, res) => {
        const { sport, seasonService } = req.sport;
        res.json({
            sport: { id: sport.id, name: sport.name },
            season: seasonService.season(),
            currentRound: seasonService.currentRound(),
            rounds: seasonService.rounds(),
        });
    });

    api.get('/:sport/rounds/:number', requireSeason, (req, res) => {
        const { seasonService, matchService } = req.sport;
        const number = Number(req.params.number);
        if (!Number.isInteger(number) || !seasonService.rounds().some(r => r.number === number)) {
            return res.status(404).json({ error: 'No such round' });
        }
        res.json({ round: number, games: matchService.gamesForRound(number) });
    });

    api.get('/:sport/matches/:id', requireSeason, route(async (req, res) => {
        const entry = await req.sport.matchService.getMatch(req.params.id);
        if (!entry || entry.players.length === 0) {
            return res.status(404).json({ error: 'Stats for this game are not available yet. Check back closer to kick-off.' });
        }
        res.json(entry);
    }));

    api.get('/:sport/matches/:id/timeline/:playerId', requireSeason, route(async (req, res) => {
        const { playerId } = req.params;
        if (playerId.length > PLAYER_ID_MAX) return res.status(400).json({ error: 'Invalid player id' });
        res.json(await req.sport.matchService.timelineFor(req.params.id, playerId));
    }));

    // Chat rooms exist only for real matches, so nobody can create unlimited rooms.
    const requireKnownMatch = (req, res, next) => {
        if (!req.sport.seasonService.fixtureById(req.params.id)) return res.status(404).json({ error: 'No such match' });
        next();
    };

    api.get('/:sport/chat/:id', requireKnownMatch, (req, res) => {
        res.json(chatService.messages(`${req.params.sport}:${req.params.id}`));
    });

    api.post('/:sport/chat/:id', requireKnownMatch, (req, res) => {
        chatService.post(req.body?.token, `${req.params.sport}:${req.params.id}`, req.body?.text);
        notify({ type: 'chat', sport: req.params.sport, link: req.params.id });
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
