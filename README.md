# 🐱 Kittytime

**A free, open-source, WakaTime-compatible coding time tracker for Catalyst 2026 participants.**

Kittytime is a ground-up, self-contained reimplementation of the core
[Hackatime](https://hackatime.hackclub.com/) experience (MIT, by Hack Club):
heartbeat ingestion from existing WakaTime editor plugins, a personal stats
dashboard, public profiles, and a live hackathon leaderboard.

It has **zero npm dependencies** — just Node.js ≥ 22.5 (uses the built-in
`node:sqlite` and `node:http` modules) and a single SQLite database file.

The UI/UX mirrors Hackatime's "neon" theme and layout — Spline Sans typography,
lime `#d7ff6a` primary accent on `#050505`/`#111514` surfaces, the centered
marketing landing page, sidebar app shell, stats cards, pie/horizontal-bar/
stacked-timeline charts, coding-rhythm heatmap, leaderboard rows and public
profile — with Kittytime's own cat logo and branding.

| Landing | Dashboard |
| --- | --- |
| ![Landing](docs/screenshots/landing.png) | ![Dashboard](docs/screenshots/dashboard.png) |
| ![Leaderboard](docs/screenshots/leaderboards.png) | ![Setup](docs/screenshots/setup.png) |
| ![Profile](docs/screenshots/profile.png) | ![Docs](docs/screenshots/docs.png) |

---

## Features

- **WakaTime-compatible heartbeat API** under `/api/hackatime/v1`
  - `POST /users/:id/heartbeats` (single) and `POST /users/:id/heartbeats.bulk` (up to 100 per request)
  - Bearer token, HTTP Basic, `api_key` query param, or legacy `/users/<api_key>/…` path auth
  - Accepts JSON, `text/plain` JSON, `{ "hackatime": { "heartbeats": [...] } }`, and form-encoded bodies
  - WakaTime read endpoints: user info, `statusbar/today`, `summaries`, `stats/last_7_days`, and `/api/summary`
- **Faithful Hackatime heartbeat semantics**
  - Duration derived from ordered heartbeats, each gap capped at **2 minutes** (first heartbeat = 0)
  - Race-safe deduplication by a deterministic fields hash (unique per user)
  - Timestamp repair (ms/µs/ns epochs and Windows FILETIME epochs) and sanity range checks
  - WakaTime placeholder resolution: `<<LAST_PROJECT>>`, `<<LAST_LANGUAGE>>`, `<<LAST_BRANCH>>`
  - Language detection from 850+ language definitions (filenames, extensions, aliases, colors)
  - Editor/OS inference from WakaTime user-agent strings
  - Browser-extension and `browsing` / `meeting` / `communicating` activity excluded from coding time
- **Participant dashboard** — Hackatime-style app shell with sidebar, "Keep Track of Your Coding Time"
  header, today sentence, working date/project/language/OS/editor/category filters, six stat cards,
  project duration bars, language/editor/OS pies, stacked weekly project timeline, 7×24 coding-rhythm
  heatmap, coding-time-today gauge, AI-vs-human meter, recent heartbeats, API key management, settings
- **Setup page** — copy-paste `~/.wakatime.cfg`, one-line shell setup, Windows PowerShell snippet,
  curl test, and an in-page “Send test heartbeat” button
- **Live leaderboards** — rolling 24 hours and last 7 days, with Hackatime's AI-credit curve
  (90% for the first 3 hours/day, then exponential decay), “currently hacking” indicator,
  and opt-out controls
- **Public profiles** at `/@username` in Hackatime's profile layout — profile card with streak pill,
  six stat cards, charts, 53-week activity heatmap with timezone label — plus JSON stats API
- **Hackatime-style docs** at `/docs` — docs sidebar, quick-link cards, editor guide cards,
  "On this page" TOC and API reference
- **Admin area** — participant overview, promote/demote, hide from leaderboard, rotate keys, delete
- **JSON APIs** — `/api/v1/leaderboard/daily|weekly`, `/api/v1/currently_hacking`,
  `/api/v1/users/:username/stats`, `/api/v1/authenticated/*`, and `/openapi.json`

---

## Quick start

```bash
cd kittytime
npm start            # http://localhost:3000
```

That's it — there is nothing to `npm install`. Node.js 22.5+ is required
(developed and tested on Node 26). The SQLite database is created at
`data/kittytime.db` on first run.

1. Open <http://localhost:3000/register> and create an account.
   The **first registered account** (or any email in `ADMIN_EMAILS`) is an admin.
2. You land on `/setup`, which shows your API key and a ready-to-paste config.
3. Install any WakaTime plugin in your editor and point it at Kittytime:

```ini
[settings]
api_url = http://localhost:3000/api/hackatime/v1
api_key = YOUR_API_KEY
heartbeat_rate_limit_seconds = 30
```

### Demo data

Want to see what a hackathon looks like before launch?

```bash
npm run seed                                  # seeds ./data/kittytime.db
# or into a scratch directory:
DATA_DIR=/tmp/kittytime-demo node scripts/seed.mjs
```

Demo accounts: `ada@catalyst.dev`, `bob@catalyst.dev`, `carol@catalyst.dev`,
`dave@catalyst.dev`, `erin@catalyst.dev`, `frank@catalyst.dev` — password
`kittytime123`. `ada` is the admin.

---

## Configuration

| Environment variable | Default | Purpose |
| --- | --- | --- |
| `PORT` | `3000` | HTTP port |
| `HOST` | `0.0.0.0` | Bind address |
| `DATA_DIR` | `./data` | Directory for the SQLite database |
| `DATABASE_PATH` | `$DATA_DIR/kittytime.db` | Explicit SQLite file path (`:memory:` works) |
| `PUBLIC_ORIGIN` | derived from request | Public base URL used in generated config snippets, e.g. `https://kittytime.example.com` (https enables `Secure` cookies + HSTS) |
| `ADMIN_EMAILS` | — | Comma-separated emails that become admins on registration |
| `SESSION_SECRET` | random per process | Secret used to HMAC CSRF tokens. Set a long random value in production so tokens survive restarts |

Behind a reverse proxy, forward `Host` and `X-Forwarded-Proto` (or set
`PUBLIC_ORIGIN`), and proxy WebSocket-free HTTP as-is.

### Authentication & security

- Passwords hashed with **scrypt** (random 16-byte salt, 64-byte key) and compared with `timingSafeEqual`; unknown accounts still run a dummy scrypt hash to avoid timing-based user enumeration.
- Sessions use opaque 256-bit random tokens stored **hashed** (SHA-256) in SQLite; cookies are `HttpOnly`, `SameSite=Lax`, `Path=/`, 30-day expiry, and `Secure` whenever the public origin is HTTPS. Sessions rotate on every sign-in/registration (fixation protection) and are destroyed on sign-out.
- **CSRF protection** on every browser POST: hidden `_csrf` token verified with constant-time compare, bound to the session (HMAC of session-token hash) or to an HttpOnly double-submit cookie for anonymous forms, plus same-origin `Origin`/`Referer` validation. Forms are auto-injected server-side.
- **Sign-in throttling**: persistent `login_attempts` table — 10 failed attempts per identifier or 30 per IP in 15 minutes returns `429` with `Retry-After`; generic error messages avoid account enumeration; forged cross-origin login CSRF is blocked.
- Security headers on HTML/JSON responses: `Content-Security-Policy` (self only, no inline scripts), `X-Frame-Options: DENY`, `X-Content-Type-Options: nosniff`, `Referrer-Policy: strict-origin-when-cross-origin`, `Permissions-Policy`, `Cache-Control: no-store`; HSTS when HTTPS.
- Open redirects are blocked on `next` redirects, and the sign-in button disables while submitting to prevent double posts.

---

## Docker

```bash
docker build -t kittytime .
docker run -d --name kittytime -p 3000:3000 \
  -e PUBLIC_ORIGIN=http://localhost:3000 \
  -e ADMIN_EMAILS=you@example.com \
  -v kittytime-data:/data \
  kittytime
```

Or `docker compose up -d --build`.

---

## How it works (reverse-engineering summary)

Kittytime was built after analyzing the live Hackatime service
(`https://hackatime.hackclub.com`) with REA browser captures and reading its
MIT-licensed source (`github.com/hackclub/hackatime`). Key observed behaviors
that Kittytime reproduces:

| Area | Hackatime behavior (observed) | Kittytime implementation |
| --- | --- | --- |
| Public landing | Server-rendered Inertia page, marketing sections, 43k users / 3M hours | Server-rendered HTML + vanilla JS, live DB stats |
| Leaderboards | `/leaderboards?period_type=daily\|last_7_days`, "Last 24 hours" is rolling, 7-day is 6 days back through today; public API at `/api/v1/leaderboard/daily\|weekly` returning `{period,start_date,date_range,generated_at,entries:[{rank,user,total_seconds}]}` | Same URL params/API shape; live computation from heartbeats |
| Heartbeat API | `/api/hackatime/v1/users/:id/heartbeats(.bulk)`; single → `202`, bulk → `201 {responses:[[hb,201],…]}`; errors `422 {error,type}`; max 100 bulk; `format=bulk` or `.bulk` | Same routes, statuses, response shapes and limits (plus `/api/v1/users/:id/...` alias) |
| Plugin config | `api_url = https://hackatime.hackclub.com/api/hackatime/v1`, `api_key`, `heartbeat_rate_limit_seconds = 30` | Same `~/.wakatime.cfg` format pointing at your Kittytime origin |
| Duration math | 2-minute timeout; first heartbeat 0; gap credited to closing heartbeat; daily grouping by local date; browser editors and non-coding categories excluded | Same, implemented with SQLite window functions + timezone helpers |
| Language inference | 850+ languages from `config/languages.yml`; filenames/extensions/aliases; `.luau` authoritative; IDLE → Python; domain/url never guessed | Generated `data/languages.json` from the same MIT data, same rules (with primary-extension precedence for ambiguous `.rs`/`.ts`) |
| Leaderboard eligibility | `category IN (coding, ai coding)`, non-browser editor, not `<<LAST_PROJECT>>`, >60s in period, AI time credited 90% then decays | Same rules and same AI credit formula |
| API auth | Bearer, Basic, `api_key` query, legacy path key; UUIDv4 API keys | Same credential sources; UUIDv4 key per user (stored in `api_keys`) |
| Stack | Rails 8 + Inertia/Svelte 5 + PostgreSQL + GoodJob + Doorkeeper + HCA/Slack/GitHub OAuth, GitHub repo mapping, WakaTime imports, badges, Slack bot | Single Node.js process + SQLite, email/password auth, server-rendered UI; core tracking/leaderboard parity first |

Intentionally out of scope for this hackathon build: Hack Club OAuth (HCA/Slack/GitHub),
GitHub repository mapping, WakaTime history import, OG image generation, Slack
commands, Doorkeeper OAuth provider, admin shadowban/trust tooling. The data
model and API boundaries leave room to add these later.

Full API details and heartbeat examples are in the built-in `/docs` page and
`/openapi.json`.

---

## Project layout

```
kittytime/
├── server.mjs              # HTTP server entry point + static assets
├── src/
│   ├── api.mjs             # WakaTime-compatible + Kittytime JSON APIs
│   ├── auth.mjs            # Password hashing (scrypt), sessions, API keys
│   ├── db.mjs              # SQLite schema + helpers (node:sqlite)
│   ├── heartbeat.mjs       # Ingest normalization, dedup, durations, leaderboards
│   ├── language.mjs        # Language catalog + extension/filename inference
│   ├── time.mjs            # Timezone-aware day boundaries (Intl-based)
│   ├── ui.mjs              # HTML layout + small view helpers
│   ├── useragent.mjs       # WakaTime user-agent parser
│   └── web.mjs             # Landing, auth, dashboard, setup, leaderboard, profile, admin, docs
├── public/                 # styles.css, app.js, favicon.svg
├── data/languages.json     # Language catalog (derived from Hackatime, MIT)
├── scripts/seed.mjs        # Demo participants + heartbeats
└── test/kittytime.test.mjs # 21 node:test integration/unit tests
```

## Tests

```bash
npm test
```

Covers timezone/DST day math, language inference, user-agent parsing,
normalization/dedup/placeholders/timestamp repair, capped duration math,
streaks, leaderboard eligibility and AI credit, WakaTime endpoints, auth
methods, bulk ingestion, registration/login/session flows, CSRF enforcement,
sign-in throttling, Secure cookie attributes and page/security-header rendering.

## License

MIT. See `LICENSE` and `NOTICE` for Hackatime/linguist attribution.
