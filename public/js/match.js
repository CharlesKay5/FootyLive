'use strict';

(function () {
    const { el, getJson, postJson, connectLive, formatKickoff, marginText } = window.FootyLive;

    const link = decodeURIComponent(location.pathname.split('/').filter(Boolean).pop() || '');
    const $ = id => document.getElementById(id);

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
    const DIFF_STATS = ['goals', 'behinds', 'kicks', 'handballs', 'marks', 'tackles', 'fantasy'];
    const HIGHLIGHT_MS = 5000;

    // ---- Local preferences ------------------------------------------------------------
    function readStore(key, fallback) {
        try { return JSON.parse(localStorage.getItem(key)) ?? fallback; } catch { return fallback; }
    }
    const writeStore = (key, value) => localStorage.setItem(key, JSON.stringify(value));

    // Row colours follow a player across matches; manual icons are per match.
    const colours = readStore('playerColours', {});
    const manualIcons = readStore(`icons:${link}`, {});

    // ---- Rendering ----------------------------------------------------------------------
    let latest = null; // last { game, players } from the server
    let previous = new Map(); // playerID -> player from the previous render

    function autoIcon(player, game) {
        if (player.sub) return 'sub';
        const avg = Number(player.fantasyAvg);
        const pct = game.finished ? 100 : Number(player.gamePercentage);
        if (!(avg > 50) || !(pct > 30)) return null;
        const expected = avg * pct / 100;
        if (player.fantasy >= expected * 1.3) return 'fire';
        if (avg > 55 && player.fantasy <= expected * 0.6) return 'ice';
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
                    writeStore(`icons:${link}`, manualIcons);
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
        const row = el('tr', { id: `player-${player.playerID}`, 'data-player': player.playerID },
            iconCell(player, game),
            el('td', { text: player.number }),
            el('td', { class: 'playerName', text: player.name, title: player.fullName || player.name, tabindex: 0 }),
            el('td', { class: 'hide-on-mobile' }, `${player.goals}.${player.behinds}`, diffSup(diff('goals')), diffSup(diff('behinds'), '.')),
            el('td', {}, String(player.kicks), diffSup(diff('kicks'))),
            el('td', {}, String(player.handballs), diffSup(diff('handballs'))),
            el('td', {}, String(player.marks), diffSup(diff('marks'))),
            el('td', {}, String(player.tackles), diffSup(diff('tackles'))),
            el('td', { text: `${Math.round(player.tog)}%` }),
            el('td', { text: player.fantasyAvg == null ? '–' : Math.round(player.fantasyAvg) }),
            el('td', {}, String(player.fantasy), diffSup(diff('fantasy'))),
        );
        const colour = colours[player.playerID];
        if (COLOURS.includes(colour)) row.classList.add(`row-${colour}`);
        const fantasyDiff = diff('fantasy');
        if (fantasyDiff > 0) row.classList.add('flash-up');
        else if (fantasyDiff < 0) row.classList.add('flash-down');
        if (player.benched) row.querySelector('.playerName').classList.add('benched');

        const nameCell = row.querySelector('.playerName');
        nameCell.addEventListener('click', event => openTooltip(player, event));
        nameCell.addEventListener('keydown', event => { if (event.key === 'Enter') openTooltip(player, event); });
        return row;
    }

    function renderScoreboard(game, home, away) {
        const started = game.live || game.finished;
        document.title = `${game.team0} v ${game.team1} – FootyLive`;
        $('homeTeam').textContent = game.team0;
        $('awayTeam').textContent = game.team1;
        $('homeTeamIcon').src = `/svg/${encodeURIComponent(game.team0icon)}.svg`;
        $('homeTeamIcon').alt = `${game.team0} logo`;
        $('awayTeamIcon').src = `/svg/${encodeURIComponent(game.team1icon)}.svg`;
        $('awayTeamIcon').alt = `${game.team1} logo`;
        $('homeTeamScore').textContent = game.team0score;
        $('awayTeamScore').textContent = game.team1score;
        $('homeTeamSecondaryScore').textContent = home?.teamScore || '';
        $('awayTeamSecondaryScore').textContent = away?.teamScore || '';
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
                .sort((a, b) => b.fantasy - a.fantasy)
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
            const entry = await getJson(`/api/matches/${encodeURIComponent(link)}`);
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
        writeStore('playerColours', colours);
        closeTooltip();
        rerender();
    }));

    tooltip.querySelectorAll('[data-icon]').forEach(icon => icon.addEventListener('click', () => {
        if (!tooltipPlayer || !ICONS[icon.dataset.icon]) return;
        manualIcons[tooltipPlayer.playerID] = icon.dataset.icon;
        writeStore(`icons:${link}`, manualIcons);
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
            events = await getJson(`/api/matches/${encodeURIComponent(link)}/timeline/${encodeURIComponent(player.playerID)}`);
        } catch (err) {
            console.warn('Timeline unavailable:', err.message);
        }
        if (player !== timelinePlayer) return;

        for (let q = 1; q <= 4; q++) {
            const quarterEvents = events.filter(e => e.quarter === q);
            const total = quarterEvents.reduce((sum, e) => sum + e.fantasy, 0);
            $(`Q${q}Header`).textContent = `Q${q} (${total})`;
            $(`Q${q}`).replaceChildren(...quarterEvents.reverse().map(e => el('p', {
                text: `${e.time}: ${e.fantasy > 0 ? '+' : ''}${e.fantasy} (${e.difference}${e.stat})`,
            })));
        }
        if (events.length === 0) {
            $('Q1').replaceChildren(el('p', { text: 'Timeline is recorded while a game is live.' }));
        }
    }

    // ---- Chat -------------------------------------------------------------------------
    const chatFeed = $('chatFeed');
    let identity = readStore('chatIdentity', null);

    async function ensureIdentity() {
        identity = await postJson('/api/chat/identity', { token: identity?.token });
        writeStore('chatIdentity', identity);
        $('usernameInput').placeholder = `Username: ${identity.username}`;
        return identity;
    }

    async function loadChat() {
        try {
            const messages = await getJson(`/api/chat/${encodeURIComponent(link)}`);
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

    async function sendMessage() {
        const input = $('messageInput');
        const text = input.value.trim();
        if (!text) return;
        try {
            if (!identity) await ensureIdentity();
            await postJson(`/api/chat/${encodeURIComponent(link)}`, { token: identity.token, text });
            input.value = '';
        } catch (err) {
            if (err.status === 401) { identity = null; return sendMessage(); }
            chatNotice(err.message);
        }
    }

    async function changeUsername() {
        const input = $('usernameInput');
        const username = input.value.trim();
        if (!username) return;
        try {
            if (!identity) await ensureIdentity();
            const result = await postJson('/api/chat/username', { token: identity.token, username, link });
            identity.username = result.username;
            writeStore('chatIdentity', identity);
            input.value = '';
            input.placeholder = `Username: ${identity.username}`;
        } catch (err) {
            chatNotice(err.message);
        }
    }

    $('messageButton').addEventListener('click', sendMessage);
    $('messageInput').addEventListener('keydown', e => { if (e.key === 'Enter') { e.preventDefault(); sendMessage(); } });
    $('usernameButton').addEventListener('click', changeUsername);
    $('usernameInput').addEventListener('keydown', e => { if (e.key === 'Enter') { e.preventDefault(); changeUsername(); } });

    document.querySelectorAll('.tableFocus').forEach(btn => btn.addEventListener('click', () => {
        $(btn.dataset.target).scrollIntoView({ behavior: 'smooth' });
    }));

    // ---- Live updates -------------------------------------------------------------------
    connectLive(message => {
        if (message.link !== link) return;
        if (message.type === 'match') loadMatch();
        else if (message.type === 'chat') loadChat();
    }, () => { loadMatch(); loadChat(); });

    // Fallback refresh in case a notification is missed.
    setInterval(() => { if (!document.hidden) loadMatch(); }, 60_000);

    loadMatch();
    loadChat();
    ensureIdentity().catch(err => console.warn('Chat identity failed:', err.message));
})();
