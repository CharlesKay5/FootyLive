'use strict';

/* Shared helpers for every page. Loaded before the page script. */
(function () {
    // ---- Theme (applied as early as possible to avoid a flash of the wrong theme) ----
    const root = document.documentElement;
    root.setAttribute('data-theme', localStorage.getItem('theme') || 'light');

    document.addEventListener('DOMContentLoaded', () => {
        const toggle = document.getElementById('darkModeToggle');
        if (!toggle) return;
        toggle.addEventListener('click', () => {
            const next = root.getAttribute('data-theme') === 'dark' ? 'light' : 'dark';
            root.setAttribute('data-theme', next);
            localStorage.setItem('theme', next);
        });
    });

    /**
     * Create an element. Text is always set with textContent, never innerHTML, so data
     * from the server or other users can't inject markup.
     *   el('p', { class: 'x', text: 'hello' }, child1, child2)
     */
    function el(tag, attrs = {}, ...children) {
        const node = document.createElement(tag);
        for (const [key, value] of Object.entries(attrs)) {
            if (value == null || value === false) continue;
            if (key === 'text') node.textContent = value;
            else if (key === 'class') node.className = value;
            else if (key.startsWith('on') && typeof value === 'function') node.addEventListener(key.slice(2), value);
            else node.setAttribute(key, value === true ? '' : value);
        }
        for (const child of children.flat()) {
            if (child == null || child === false) continue;
            node.append(child instanceof Node ? child : String(child));
        }
        return node;
    }

    async function getJson(url, options) {
        const res = await fetch(url, options);
        const body = await res.json().catch(() => ({}));
        if (!res.ok) {
            const err = new Error(body.error || `Request failed (${res.status})`);
            err.status = res.status;
            throw err;
        }
        return body;
    }

    const postJson = (url, data) => getJson(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(data),
    });

    /**
     * Subscribe to server notifications over a WebSocket on the same host, reconnecting
     * with backoff. Calls onMessage(parsedJson); calls onReconnect() after a reconnect so
     * the page can catch up on anything it missed.
     */
    function connectLive(onMessage, onReconnect) {
        let delay = 1000;
        let connectedBefore = false;
        function open() {
            const protocol = location.protocol === 'https:' ? 'wss:' : 'ws:';
            const socket = new WebSocket(`${protocol}//${location.host}/ws`);
            socket.addEventListener('open', () => {
                delay = 1000;
                if (connectedBefore && onReconnect) onReconnect();
                connectedBefore = true;
            });
            socket.addEventListener('message', event => {
                let message;
                try { message = JSON.parse(event.data); } catch { return; }
                onMessage(message);
            });
            socket.addEventListener('close', () => {
                setTimeout(open, delay);
                delay = Math.min(delay * 2, 30000);
            });
        }
        open();
    }

    /** "Saturday 21 March, 7:40 PM" in the viewer's own time zone. */
    function formatKickoff(iso) {
        const date = new Date(iso);
        if (Number.isNaN(date.getTime())) return 'Time TBC';
        return date.toLocaleString(undefined, {
            weekday: 'long', day: 'numeric', month: 'long', hour: 'numeric', minute: '2-digit',
        });
    }

    function marginText(team0, team1, score0, score1, started, finished) {
        if (!started) return 'TBD';
        if (score0 === score1) return finished ? 'Draw' : 'Scores level';
        const leader = score0 > score1 ? team0 : team1;
        return `${leader} by ${Math.abs(score0 - score1)}`;
    }

    window.FootyLive = { el, getJson, postJson, connectLive, formatKickoff, marginText };
})();
