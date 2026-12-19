'use strict';

(function () {
    const { el, getJson, connectLive, marginText } = window.FootyLive;

    const sport = location.pathname.split('/').filter(Boolean)[0] || 'afl';
    // Competition switch, shown only when the server offers more than one sport.
    getJson('/api/sports').then(sports => {
        if (sports.length < 2) return;
        const nav = document.getElementById('sport-switch');
        nav.replaceChildren(...sports.map(s => el('a', { href: `/${s.id}`, class: s.id === sport ? 'active' : '', text: s.name })));
        nav.hidden = false;
    }).catch(() => {});

    const roundList = document.getElementById('round-list');
    const header = document.getElementById('fixtureHeader');
    const container = document.getElementById('fixture-data');

    let rounds = [];
    let selectedRound = null;

    function renderRoundList(currentRound) {
        roundList.replaceChildren(...rounds.map(round => el('li', {
            'data-round': round.number,
            title: round.name,
            class: [
                round.number === selectedRound ? 'active' : '',
                round.number === currentRound ? 'current' : '',
            ].join(' ').trim(),
            text: round.abbreviation,
            onclick: () => selectRound(round.number),
        })));
        // Centre the selected round within the round bar only (scrollIntoView would also
        // scroll the page itself).
        const active = roundList.querySelector('li.active');
        const bar = document.getElementById('round-selector');
        if (active && bar) bar.scrollLeft = active.offsetLeft - (bar.clientWidth - active.offsetWidth) / 2;
    }

    function teamBlock(side, name, logo, score) {
        const nameEl = el('h2', { class: 'hide-on-mobile', text: name });
        const iconEl = el('img', {
            id: side === 'home' ? 'homeTeamIcon' : 'awayTeamIcon',
            src: logo || '/icons/foop.png',
            alt: `${name} logo`,
        });
        const scoreEl = el('h2', { id: side === 'home' ? 'homeTeamScore' : 'awayTeamScore', text: score });
        const children = side === 'home' ? [nameEl, iconEl, scoreEl] : [scoreEl, iconEl, nameEl];
        return el('div', { class: `team ${side}TeamContainer` }, children);
    }

    function gameCard(game) {
        const started = game.live || game.finished;
        const status = game.live ? 'live' : game.finished ? 'finished' : 'upcoming';
        const kickoff = new Date(game.date).toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' });
        return el('a', { href: `/${sport}/match/${encodeURIComponent(game.link)}`, class: `fixtureScoreboard status-${status}` },
            teamBlock('home', game.team0, game.team0logo, started ? game.team0score : ''),
            el('div', { class: 'gameInfo' },
                el('h2', { id: 'currentPeriod', text: started ? game.time : kickoff }),
                el('p', { id: 'margin', text: marginText(game.team0, game.team1, game.team0score, game.team1score, started, game.finished) }),
                el('p', { id: 'gameLocation', text: game.location }),
            ),
            teamBlock('away', game.team1, game.team1logo, started ? game.team1score : ''),
        );
    }

    function renderGames(games) {
        if (games.length === 0) {
            container.replaceChildren(el('p', { text: 'No games in this round.' }));
            return;
        }
        // Group by calendar day in the viewer's time zone.
        const byDay = new Map();
        for (const game of games) {
            const day = new Date(game.date).toDateString();
            if (!byDay.has(day)) byDay.set(day, []);
            byDay.get(day).push(game);
        }
        container.replaceChildren(...[...byDay.values()].map(dayGames => el('div', { class: 'date-container' },
            el('h2', {
                class: 'date-header',
                text: new Date(dayGames[0].date).toLocaleDateString(undefined, { weekday: 'long', day: 'numeric', month: 'long' }),
            }),
            dayGames.map(gameCard),
        )));
    }

    let loadToken = 0;
    async function loadRound(number) {
        const token = ++loadToken;
        try {
            const data = await getJson(`/api/${sport}/rounds/${number}`);
            if (token !== loadToken) return; // a newer request superseded this one
            const round = rounds.find(r => r.number === number);
            header.textContent = round ? `${round.name}` : '';
            renderGames(data.games);
        } catch (err) {
            if (token !== loadToken) return;
            container.replaceChildren(el('p', { text: `Couldn't load fixture: ${err.message}` }));
        }
    }

    function selectRound(number) {
        selectedRound = number;
        const url = new URL(location.href);
        url.searchParams.set('round', number);
        history.replaceState(null, '', url);
        renderRoundList(currentRoundNumber);
        loadRound(number);
    }

    let currentRoundNumber = null;
    async function init() {
        try {
            const season = await getJson(`/api/${sport}/season`);
            rounds = season.rounds;
            currentRoundNumber = season.currentRound;
            document.title = `FootyLive – ${season.sport.name} ${season.season.year}`;
            const requested = Number(new URL(location.href).searchParams.get('round'));
            const valid = rounds.some(r => r.number === requested) && new URL(location.href).searchParams.has('round');
            selectRound(valid ? requested : season.currentRound);
        } catch (err) {
            container.replaceChildren(el('p', { text: err.status === 503 ? 'Loading the fixture, refresh in a moment.' : `Couldn't load fixture: ${err.message}` }));
            if (err.status === 503) setTimeout(init, 3000);
        }
    }

    let refreshTimer = null;
    function scheduleRefresh() {
        clearTimeout(refreshTimer);
        refreshTimer = setTimeout(() => { if (selectedRound !== null) loadRound(selectedRound); }, 500);
    }

    connectLive(message => {
        if (message.sport === sport && (message.type === 'fixture' || message.type === 'match')) scheduleRefresh();
    }, scheduleRefresh);

    init();
})();
