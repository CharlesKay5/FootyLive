# FootyLive

Live fantasy scores for every AFL and NRL game, with a clean, modern UI:

- **AFL:** live AFL Fantasy points.
- **NRL:** live NRL Fantasy points and an estimated SuperCoach score.

- **Live stats** for every player: goals, kicks, handballs, marks, tackles, time on ground and fantasy points, updated every 30 seconds.
- **Highlights** as stats change, plus fire/ice icons for players running hot or cold against their average.
- **Colour coding and icons** you set per player (saved in your browser), e.g. to mark your own team and your opponent's.
- **Scoring timeline**: each player's points, quarter by quarter.
- **Live chat** for each game.

## Where the data comes from

### AFL

FootyLive reads the AFL's own data feeds, the same ones afl.com.au and the AFL app use:

| Data | Source |
| --- | --- |
| Seasons, fixture, results | `aflapi.afl.com.au/afl/v2` |
| Live scores, clock, player stats | `api.afl.com.au/cfs/afl` (anonymous token) |
| Prices, averages, positions | `fantasy.afl.com.au/data/afl/players.json` |

Fantasy points are **calculated from the raw stats** using the AFL Fantasy scoring formula (`server/domain/fantasy.js`), and the tests check the result against the AFL's official figure for every player in a real match.

Not available from any open feed: breakevens, and live sub/bench/injury flags.

### NRL

| Data | Source |
| --- | --- |
| Draw, results | `nrl.com/draw/data` |
| Live scores, clock, player stats, NRL Fantasy points | nrl.com match centre (`<match url>/data`) |
| Prices, averages, positions | `fantasy.nrl.com/data/nrl/players.json` |

- **NRL Fantasy (NF)** is the official figure nrl.com publishes, so it's exact.
- **SuperCoach (SC\*)** is an **estimate** calculated from the same stats (`server/sports/nrl/supercoach.js`). Since 2026 SuperCoach uses the NRL's own stats, so the counting stats match, but nrl.com doesn't split hit-ups into 8m+ (2 pts) and under 8m (1 pt), or offloads into effective (4) and ineffective (2), and doesn't publish try contributions, held-ups or kick-regather breaks. The 8m+ share is estimated from average run length and all offloads count as effective. The point values are in one table at the top of that file. They haven't been checked against official SuperCoach scores yet.
- AFL SuperCoach isn't offered: its scores come from a private Champion Data formula that weights stats by game situation, so they can't be calculated from open data.

### Both

These feeds are public but undocumented, so they could change without notice. Everything that knows a feed's URLs and field names lives in that sport's folder under `server/sports/`, so a change upstream only needs fixing there.

Nothing is tied to a particular year. Each sport's season list comes from its own feed, and the newest season is shown once its first game is within 30 days, so 2027 and later are picked up as soon as the fixture is published.

## Running it

Requires Node.js 20+.

```bash
npm install
npm start          # http://localhost:5000
npm run dev        # restarts on file changes
npm test
```

All configuration is optional; see [`.env.example`](.env.example). Useful settings:

- `AFL_SEASON=2027` / `NRL_SEASON=2027` force a season instead of picking one automatically.
- `DATABASE_URL=postgres://…` stores data in Postgres instead of local JSON files (see below).

## Deploying

There's a `Dockerfile`, or use any Node host with `npm start`. Set `TRUST_PROXY=1` behind a proxy (Render, Fly, nginx).

Two things matter on free hosting:

1. **Persistence.** Match snapshots, scoring timelines and chat usernames go to `data/` by default. Hosts with a throwaway disk (such as Render's free tier) wipe that on every restart. Set `DATABASE_URL` to a free Postgres database (Neon's free plan works well because it doesn't pause or delete idle databases) and everything survives restarts.
2. **Sleeping.** Free instances on some hosts sleep when nobody is visiting, and then nothing records live games. Point a free uptime monitor at `/healthz` every 5–10 minutes to keep the instance awake.

## Project layout

```
server/
  index.js            startup, pollers, WebSocket notifications
  app.js              HTTP routes (/afl, /nrl, /api/<sport>/...)
  config.js           environment settings
  core/               sport-neutral season/round choice, match caching, polling, timeline
  sports/afl/         AFL API adapter, normalising, AFL Fantasy scoring, teams
  sports/nrl/         nrl.com adapter, normalising, SuperCoach estimate
  sources/            HTTP client, fantasy player directory (AFL + NRL Fantasy)
  store/              JSON-file and Postgres key/value stores
  chat/               chat identities, messages, profanity filter
public/               static pages, scripts, styles, team logos
test/                 node:test suite with real AFL payloads as fixtures
legacy/               the original DT Live and Puppeteer versions, kept for reference only
```

## Contact

Questions about the project: open an issue on GitHub.
