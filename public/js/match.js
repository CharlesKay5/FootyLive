'use strict';

(function () {
    const { el, getJson, postJson, connectLive, formatKickoff, marginText } = window.FootyLive;

    const [sportId, , rawLink] = location.pathname.split('/').filter(Boolean);
    const link = decodeURIComponent(rawLink || '');
    const $ = id => document.getElementById(id);

    const avgText = p => (p.fantasyAvg == null ? '–' : Math.round(p.fantasyAvg));

    /**
     * Per-sport table layout and behaviour. A column shows `value(p)` (or `p[stat]`) and
     * a +/- superscript for each stat in `diffs` (defaults to [stat]).
     */
    const SPORTS = {
        afl: {
            sortBy: 'fantasy',
            periods: { count: 4, prefix: 'Q' },
            hot: { minAvg: 50, minColdAvg: 55 },
            columns: [
                { label: 'G.B', cls: 'hide-on-mobile', value: p => `${p.goals}.${p.behinds}`, diffs: [['goals', ''], ['behinds', '.']] },
                { label: 'K', stat: 'kicks' },
                { label: 'H', stat: 'handballs' },
                { label: 'M', stat: 'marks' },
                { label: 'T', stat: 'tackles' },
                { label: 'TOG', value: p => `${Math.round(p.tog)}%`, diffs: [] },
                { label: 'AVG', value: avgText, diffs: [], title: 'AFL Fantasy season average' },
                { label: 'AF', stat: 'fantasy', title: 'AFL Fantasy points' },
            ],
        },
        nrl: {
            sortBy: 'supercoach',
            periods: { count: 2, prefix: 'H' },
            hot: { minAvg: 30, minColdAvg: 35 },
            note: 'SC* is an estimate of SuperCoach points from nrl.com stats. nrl.com doesn\'t say which runs went 8m+ or which offloads were effective, and doesn\'t publish try contributions, so the real score can differ by a few points. NF is the official NRL Fantasy score.',
            columns: [
                { label: 'T', stat: 'tries', title: 'Tries' },
                { label: 'TA', stat: 'tryAssists', cls: 'hide-on-mobile', title: 'Try assists' },
                { label: 'LB', stat: 'lineBreaks', cls: 'hide-on-mobile', title: 'Line breaks' },
                { label: 'TB', stat: 'tackleBreaks', cls: 'hide-on-mobile', title: 'Tackle breaks' },
                { label: 'Runs', value: p => `${p.runs} (${p.runMetres}m)`, diffs: [['runs', '']], cls: 'hide-on-mobile', title: 'Runs (metres)' },
                { label: 'Tkl', stat: 'tackles', title: 'Tackles' },
                { label: 'MT', stat: 'missedTackles', cls: 'hide-on-mobile', title: 'Missed tackles' },
                { label: 'Off', stat: 'offloads', cls: 'hide-on-mobile', title: 'Offloads' },
                { label: 'Min', stat: 'minutes', diffs: [], title: 'Minutes played' },
                { label: 'AVG', value: avgText, diffs: [], title: 'NRL Fantasy season average' },
                { label: 'NF', stat: 'fantasy', title: 'NRL Fantasy points (official)' },
                { label: 'SC*', stat: 'supercoach', title: 'SuperCoach points (estimate)' },
            ],
        },
    };
    const config = SPORTS[sportId] || SPORTS.afl;

    const ICONS = {
        fire: { src: '/icons/fire.png', alt: 'On fire' },
        ice: { src: '/icons/ice.png', alt: 'Cold' },
        injuredPlaying: { src: '/icons/bandaid.png', alt: 'Playing injured' },
        injuredOut: { src: '/icons/redcross.png', alt: 'Injured' },
        tagged: { src: '/icons/padlock.png', alt: 'Tagged' },
        tagger: { src: '/icons/tag.png', alt: 'Tagging' },
        sub: { src: '/icons/greenvest.png', alt: 'Substitute' },
        subbedOut: { src: '/icons/redvest.png', alt: 'Subbed out' },
    };
    const COLOURS = ['orange', 'blue', 'purple'];
    const HIGHLIGHT_MS = 5000;

    // ---- Local preferences ------------------------------------------------------------
    function readStore(key, fallback) {
        try { return JSON.parse(localStorage.getItem(key)) ?? fallback; } catch { return fallback; }
    }
    const writeStore = (key, value) => localStorage.setItem(key, JSON.stringify(value));

    // Row colours follow a player across matches (per sport); manual icons are per match.
    const coloursKey = sportId === 'afl' ? 'playerColours' : `playerColours:${sportId}`;
    const iconsKey = `icons:${sportId}:${link}`;
    const colours = readStore(coloursKey, {});
    const manualIcons = readStore(iconsKey, {});

    // ---- Table headers ------------------------------------------------------------------
    function buildHeaders() {
        for (const side of [0, 1]) {
            const other = side === 0 ? 'awayTeam' : 'homeTeam';
            const row = $(`team${side}`).querySelector('thead tr');
            row.replaceChildren(
                el('th', {}, el('i', {
                    class: 'fa-solid fa-circle tableFocus',
                    title: 'Jump to other team',
                    onclick: () => $(other).scrollIntoView({ behavior: 'smooth' }),
                })),
                el('th'),
                el('th', { class: 'playerNameHeader', text: 'Name' }),
                ...config.columns.map(c => el('th', { class: c.cls, title: c.title, text: c.label })),
            );
        }
        if (config.note) {
            $('scoreNote').textContent = config.note;
            $('scoreNote').hidden = false;
        }
        if (config.periods.count === 2) document.querySelectorAll('.period34').forEach(e => { e.hidden = true; });
        $('backLink').href = `/${sportId}`;
    }

    // ---- Rendering ----------------------------------------------------------------------
    let latest = null; // last { game, players } from the server
    let previous = new Map(); // playerID -> player from the previous render

    function autoIcon(player, game) {
        if (player.sub) return 'sub';
        const avg = Number(player.fantasyAvg);
        const pct = game.finished ? 100 : Number(player.gamePercentage);
        if (!(avg > config.hot.minAvg) || !(pct > 30)) return null;
        const expected = avg * pct / 100;
        if (player.fantasy >= expected * 1.3) return 'fire';
        if (avg > config.hot.minColdAvg && player.fantasy <= expected * 0.6) return 'ice';
        return null;
    }

    function iconCell(player, game) {
        const manual = manualIcons[player.playerID];
        const key = (manual && ICONS[manual]) ? manual : autoIcon(player, game);
        const cell = el('td', { class: 'iconHolder' });
        if (key) {
            const img = el('img', { class: 'customIcon', src: ICONS[key].src, alt: ICONS[key].alt, title: ICONS[key].alt });
            if (manual) {
                img.title += ' (click to remove)';
                img.addEventListener('click', event => {
                    event.stopPropagation();
                    delete manualIcons[player.playerID];
                    writeStore(iconsKey, manualIcons);
                    rerender();
                });
            }
            cell.append(img);
        }
        return cell;
    }

    function diffSup(diff, prefix = '') {
        if (!diff) return null;
        return el('sup', { class: `statDiff ${diff > 0 ? 'up' : 'down'}`, text: `${diff > 0 ? '+' : ''}${prefix}${diff}` });
    }

    function playerRow(player, game, before) {
        const diff = stat => (before ? (player[stat] || 0) - (before[stat] || 0) : 0);
        const cells = config.columns.map(c => {
            const text = c.value ? c.value(player) : String(player[c.stat] ?? '');
            const diffs = c.diffs || [[c.stat, '']];
            return el('td', { class: c.cls }, text, ...diffs.map(([stat, prefix]) => diffSup(diff(stat), prefix)));
        });
        const row = el('tr', { id: `player-${player.playerID}`, 'data-player': player.playerID },
            iconCell(player, game),
            el('td', { text: player.number }),
            el('td', { class: 'playerName', text: player.name, title: player.fullName || player.name, tabindex: 0 }),
            ...cells,
        );
        const colour = colours[player.playerID];
        if (COLOURS.includes(colour)) row.classList.add(`row-${colour}`);
        const scoreDiff = diff(config.sortBy);
        if (scoreDiff > 0) row.classList.add('flash-up');
        else if (scoreDiff < 0) row.classList.add('flash-down');
        if (player.benched) row.querySelector('.playerName').classList.add('benched');

        const nameCell = row.querySelector('.playerName');
        nameCell.addEventListener('click', event => openTooltip(player, event));
        nameCell.addEventListener('keydown', event => { if (event.key === 'Enter') openTooltip(player, event); });
        return row;
    }

    function setLogo(img, src, team) {
        img.src = src || '/icons/foop.png';
        img.alt = `${team} logo`;
    }

    function renderScoreboard(game, home, away) {
        const started = game.live || game.finished;
        document.title = `${game.team0} v ${game.team1} – FootyLive`;
        $('homeTeam').textContent = game.team0;
        $('awayTeam').textContent = game.team1;
        setLogo($('homeTeamIcon'), game.team0logo, game.team0);
        setLogo($('awayTeamIcon'), game.team1logo, game.team1);
        $('homeTeamScore').textContent = game.team0score;
        $('awayTeamScore').textContent = game.team1score;
        // AFL shows goals.behinds under the score; NRL scores have no breakdown.
        $('homeTeamSecondaryScore').textContent = sportId === 'afl' ? (home?.teamScore || '') : '';
        $('awayTeamSecondaryScore').textContent = sportId === 'afl' ? (away?.teamScore || '') : '';
        $('currentPeriod').textContent = started ? game.time : formatKickoff(game.date);
        $('margin').textContent = marginText(game.team0, game.team1, game.team0score, game.team1score, started, game.finished);
        const pct = game.finished ? 100 : (home?.gamePercentage ?? 0);
        $('gamePercentage').textContent = started ? `${pct}%` : '';
    }

    function render(entry, { highlight }) {
        const { game, players } = entry;
        const team0 = players.filter(p => p.team === 0);
        const team1 = players.filter(p => p.team === 1);
        renderScoreboard(game, team0[0], team1[0]);

        for (const [side, list] of [[0, team0], [1, team1]]) {
            const rows = [...list]
                .sort((a, b) => (b[config.sortBy] || 0) - (a[config.sortBy] || 0))
                .map(p => playerRow(p, game, highlight ? previous.get(p.playerID) : null));
            $(`team${side}`).querySelector('tbody').replaceChildren(...rows);
        }
        if (highlight) {
            setTimeout(() => {
                document.querySelectorAll('sup.statDiff').forEach(s => s.remove());
                document.querySelectorAll('.flash-up, .flash-down').forEach(r => r.classList.remove('flash-up', 'flash-down'));
            }, HIGHLIGHT_MS);
        }
        previous = new Map(players.map(p => [p.playerID, p]));

        $('loadingHeader').style.display = 'none';
        document.querySelector('.container').style.visibility = 'visible';
        if (timelinePlayer) refreshTimeline();
    }

    const rerender = () => { if (latest) render(latest, { highlight: false }); };

    let loadToken = 0;
    async function loadMatch() {
        const token = ++loadToken;
        try {
            const entry = await getJson(`/api/${sportId}/matches/${encodeURIComponent(link)}`);
            if (token !== loadToken) return;
            const changed = latest && entry.updatedAt !== latest.updatedAt;
            latest = entry;
            render(entry, { highlight: Boolean(changed) });
        } catch (err) {
            if (token !== loadToken) return;
            const header = $('loadingHeader');
            header.style.display = '';
            header.textContent = err.message;
        }
    }

    // ---- Tooltip -------------------------------------------------------------------------
    const tooltip = $('tooltip');
    let tooltipPlayer = null;

    function openTooltip(player, event) {
        tooltipPlayer = player;
        $('tooltipImage').src = player.photo || '/icons/foop.png';
        $('tooltipImage').alt = player.fullName || player.name;

        const rect = event.target.getBoundingClientRect();
        const height = tooltip.offsetHeight;
        const below = rect.bottom + 20 + height < window.innerHeight;
        tooltip.style.left = `${rect.left + window.scrollX}px`;
        tooltip.style.top = below
            ? `${rect.bottom + window.scrollY + 20}px`
            : `${rect.top + window.scrollY - height - 20}px`;
        tooltip.querySelector('.triangle').classList.toggle('above', !below);
        tooltip.classList.add('open');
    }

    function closeTooltip() {
        tooltip.classList.remove('open');
        tooltipPlayer = null;
    }

    $('close-btn').addEventListener('click', closeTooltip);
    document.addEventListener('keydown', event => { if (event.key === 'Escape') closeTooltip(); });
    document.addEventListener('click', event => {
        if (tooltip.classList.contains('open') && !tooltip.contains(event.target) && !event.target.closest('.playerName')) {
            closeTooltip();
        }
    });

    tooltip.querySelectorAll('[data-colour]').forEach(circle => circle.addEventListener('click', () => {
        if (!tooltipPlayer) return;
        const colour = circle.dataset.colour;
        if (COLOURS.includes(colour)) colours[tooltipPlayer.playerID] = colour;
        else delete colours[tooltipPlayer.playerID];
        writeStore(coloursKey, colours);
        closeTooltip();
        rerender();
    }));

    tooltip.querySelectorAll('[data-icon]').forEach(icon => icon.addEventListener('click', () => {
        if (!tooltipPlayer || !ICONS[icon.dataset.icon]) return;
        manualIcons[tooltipPlayer.playerID] = icon.dataset.icon;
        writeStore(iconsKey, manualIcons);
        closeTooltip();
        rerender();
    }));

    $('timelineBtn').addEventListener('click', () => {
        if (tooltipPlayer) showTimeline(tooltipPlayer);
        closeTooltip();
    });

    // ---- Scoring timeline ---------------------------------------------------------------
    let timelinePlayer = null;

    function showTimeline(player) {
        timelinePlayer = player;
        $('timelineHolder').style.display = 'flex';
        $('timelineTable').style.display = 'table';
        $('timelineImage').src = player.photo || '/icons/foop.png';
        $('timelineImage').alt = player.fullName || player.name;
        $('timelinePlayerName').textContent = player.fullName || player.name;
        $('playerPrice').textContent = player.price ? `$${player.price}` : '';
        $('playerPosition').textContent = player.position || '';
        refreshTimeline();
        $('timelineHolder').scrollIntoView({ behavior: 'smooth' });
    }

    function hideTimeline() {
        timelinePlayer = null;
        $('timelineHolder').style.display = 'none';
    }
    $('hideTimeline').addEventListener('click', hideTimeline);

    async function refreshTimeline() {
        const player = timelinePlayer;
        if (!player) return;
        let events = [];
        try {
            events = await getJson(`/api/${sportId}/matches/${encodeURIComponent(link)}/timeline/${encodeURIComponent(player.playerID)}`);
        } catch (err) {
            console.warn('Timeline unavailable:', err.message);
        }
        if (player !== timelinePlayer) return;

        const { count, prefix } = config.periods;
        for (let q = 1; q <= count; q++) {
            const periodEvents = events.filter(e => e.quarter === q);
            const total = periodEvents.reduce((sum, e) => sum + e.fantasy, 0);
            $(`Q${q}Header`).textContent = `${prefix}${q} (${total})`;
            $(`Q${q}`).replaceChildren(...periodEvents.reverse().map(e => el('p', {
                text: `${e.time}: ${e.fantasy > 0 ? '+' : ''}${e.fantasy} (${e.difference}${e.stat})`,
            })));
        }
        if (events.length === 0) {
            $('Q1').replaceChildren(el('p', { text: 'Timeline is recorded while a game is live.' }));
        }
    }

    // ---- Chat -------------------------------------------------------------------------
    const chatFeed = $('chatFeed');
    const chatUrl = `/api/${sportId}/chat/${encodeURIComponent(link)}`;
    let identity = readStore('chatIdentity', null);

    async function ensureIdentity() {
        identity = await postJson('/api/chat/identity', { token: identity?.token });
        writeStore('chatIdentity', identity);
        $('usernameInput').placeholder = `Username: ${identity.username}`;
        return identity;
    }

    async function loadChat() {
        try {
            const messages = await getJson(chatUrl);
            const atBottom = chatFeed.scrollHeight - chatFeed.scrollTop - chatFeed.clientHeight < 40;
            chatFeed.replaceChildren(...messages.map(m => (m.system
                ? el('p', { class: 'systemMessage', text: m.text })
                : el('p', {}, el('b', { text: m.user }), ` ${m.text}`))));
            if (atBottom) chatFeed.scrollTop = chatFeed.scrollHeight;
        } catch (err) {
            console.warn('Chat unavailable:', err.message);
        }
    }

    function chatNotice(text) {
        chatFeed.append(el('p', { class: 'systemMessage', text }));
        chatFeed.scrollTop = chatFeed.scrollHeight;
    }

    async function sendMessage(retried = false) {
        const input = $('messageInput');
        const text = input.value.trim();
        if (!text) return;
        try {
            if (!identity) await ensureIdentity();
            await postJson(chatUrl, { token: identity.token, text });
            input.value = '';
        } catch (err) {
            if (err.status === 401 && !retried) { identity = null; return sendMessage(true); }
            chatNotice(err.message);
        }
    }

    async function changeUsername() {
        const input = $('usernameInput');
        const username = input.value.trim();
        if (!username) return;
        try {
            if (!identity) await ensureIdentity();
            const result = await postJson('/api/chat/username', { token: identity.token, username, sport: sportId, link });
            identity.username = result.username;
            writeStore('chatIdentity', identity);
            input.value = '';
            input.placeholder = `Username: ${identity.username}`;
        } catch (err) {
            chatNotice(err.message);
        }
    }

    $('messageButton').addEventListener('click', () => sendMessage());
    $('messageInput').addEventListener('keydown', e => { if (e.key === 'Enter') { e.preventDefault(); sendMessage(); } });
    $('usernameButton').addEventListener('click', changeUsername);
    $('usernameInput').addEventListener('keydown', e => { if (e.key === 'Enter') { e.preventDefault(); changeUsername(); } });

    // ---- Live updates -------------------------------------------------------------------
    connectLive(message => {
        if (message.sport !== sportId || message.link !== link) return;
        if (message.type === 'match') loadMatch();
        else if (message.type === 'chat') loadChat();
    }, () => { loadMatch(); loadChat(); });

    // Fallback refresh in case a notification is missed.
    setInterval(() => { if (!document.hidden) loadMatch(); }, 60_000);

    buildHeaders();
    loadMatch();
    loadChat();
    ensureIdentity().catch(err => console.warn('Chat identity failed:', err.message));
})();
