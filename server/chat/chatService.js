'use strict';

const crypto = require('crypto');
const { containsProfanity, maskProfanity } = require('./profanity');
const { getRandomUsername } = require('./randomUsername');

const USERNAME_RE = /^[A-Za-z0-9_-]{3,15}$/;
const MAX_MESSAGE_LENGTH = 100;
const MAX_MESSAGES_PER_ROOM = 100;
const RATE_LIMIT = { count: 5, windowMs: 10_000 };

class ChatError extends Error {
    constructor(status, message) {
        super(message);
        this.status = status;
    }
}

/**
 * Anonymous chat. Each browser gets a random secret token mapped to a username, so a
 * message's author is decided by the server rather than by text the client sends.
 */
function createChatService({ store, now = Date.now, logger = console } = {}) {
    const identities = new Map(); // token -> username
    const taken = new Map(); // lower-case username -> token
    const rooms = new Map(); // match link -> [{ id, user, text, ts, system }]
    const recentPosts = new Map(); // token -> [timestamps]

    async function load() {
        const saved = (await store.read('identities')) || {};
        for (const [token, username] of Object.entries(saved)) {
            identities.set(token, username);
            taken.set(username.toLowerCase(), token);
        }
        logger.log(`[chat] loaded ${identities.size} identities`);
    }

    const persist = () => store.write('identities', Object.fromEntries(identities))
        .catch(err => logger.error('[chat] failed to save identities:', err));

    function uniqueRandomName() {
        for (let i = 0; i < 20; i++) {
            const name = getRandomUsername().slice(0, 15);
            if (!taken.has(name.toLowerCase())) return name;
        }
        return `fan-${crypto.randomBytes(4).toString('hex')}`;
    }

    function usernameFor(token) {
        const username = typeof token === 'string' ? identities.get(token) : undefined;
        if (!username) throw new ChatError(401, 'Unknown chat identity');
        return username;
    }

    function addMessage(link, message) {
        if (!rooms.has(link)) rooms.set(link, []);
        const room = rooms.get(link);
        room.push({ id: crypto.randomUUID(), ts: now(), system: false, ...message });
        if (room.length > MAX_MESSAGES_PER_ROOM) room.splice(0, room.length - MAX_MESSAGES_PER_ROOM);
    }

    function checkRateLimit(token) {
        const t = now();
        const recent = (recentPosts.get(token) || []).filter(ts => t - ts < RATE_LIMIT.windowMs);
        if (recent.length >= RATE_LIMIT.count) throw new ChatError(429, 'Too many messages, slow down');
        recent.push(t);
        recentPosts.set(token, recent);
    }

    return {
        load,

        /** Create a new identity, or return the existing one for a known token. */
        async identify(token) {
            if (typeof token === 'string' && identities.has(token)) {
                return { token, username: identities.get(token) };
            }
            const fresh = crypto.randomBytes(24).toString('base64url');
            const username = uniqueRandomName();
            identities.set(fresh, username);
            taken.set(username.toLowerCase(), fresh);
            await persist();
            return { token: fresh, username };
        },

        async rename(token, requested, link) {
            const oldName = usernameFor(token);
            const username = String(requested || '').trim();
            if (!USERNAME_RE.test(username)) {
                throw new ChatError(400, 'Usernames are 3-15 letters, numbers, "-" or "_"');
            }
            if (containsProfanity(username)) throw new ChatError(400, 'That username is not allowed');
            const owner = taken.get(username.toLowerCase());
            if (owner && owner !== token) throw new ChatError(409, 'That username is taken');

            taken.delete(oldName.toLowerCase());
            taken.set(username.toLowerCase(), token);
            identities.set(token, username);
            await persist();
            if (link && oldName !== username) {
                addMessage(link, { user: null, text: `${oldName} is now ${username}`, system: true });
            }
            return { username };
        },

        post(token, link, rawText) {
            const user = usernameFor(token);
            const text = String(rawText || '').trim();
            if (!text) throw new ChatError(400, 'Message is empty');
            if (text.length > MAX_MESSAGE_LENGTH) {
                throw new ChatError(400, `Messages are limited to ${MAX_MESSAGE_LENGTH} characters`);
            }
            checkRateLimit(token);
            addMessage(link, { user, text: maskProfanity(text) });
        },

        messages(link) {
            return rooms.get(link) || [];
        },
    };
}

module.exports = { createChatService, ChatError };
