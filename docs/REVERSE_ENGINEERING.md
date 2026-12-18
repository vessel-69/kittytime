# Reverse-engineering notes — Hackatime → Kittytime

Target: `https://hackatime.hackclub.com/` (live service) and its MIT-licensed
source at `github.com/hackclub/hackatime` (cloned at commit time 2026-12-18,
`main`).

## Evidence gathered with REA

| Evidence ID (session) | What it showed |
| --- | --- |
| `ev_9c5488ed…8ecf` → summary `ev_ef55fdea…37f0` | Live landing page capture: accessibility tree, 40 network transactions, page title/meta, `/openapi.json` and `/api-docs` links, theme colors, "43,337 users / 3,026,711 hours", setup steps, FAQ. |
| `ev_1240bffe…f1ee` | `/leaderboards` page: server-rendered Inertia data, tabs `period_type=daily|last_7_days`, `scope=global|country`, top coders with streaks and "working on" repo links, profile URLs `/@username`. Inertia partial reload `GET /leaderboards` via XHR. |
| `ev_46213328…c2cf` | `/docs/api` returns the 404 page (API docs live at `/docs`, `/api-docs`, and `/openapi.json`). |

**Limitations noted by REA:** Playwright response-body bytes are API results,
not guaranteed wire bytes; request initiators are not exposed; the landing
capture's 2 XHRs were Cloudflare challenge/RUM, since page content is
server-rendered. No authenticated Hackatime session was used.

## Live public API shape (observed directly)

- `GET /openapi.json` → OpenAPI 3.0.1 "Hackatime API" v1 with WakaTime-compatible endpoints.
- `GET /api/v1/leaderboard/daily` →
  ```json
  {"period":"daily","start_date":"2026-12-18","date_range":"Last 24 hours",
   "generated_at":"2026-12-18T17:39:01Z",
   "entries":[{"rank":1,"user":{"id":867,"username":"semi-jolly vim","avatar_url":"…"},"total_seconds":43562}, …]}
  ```

## Source-confirmed invariants reproduced by Kittytime

1. **Plugin protocol** — `api_url = https://<host>/api/hackatime/v1`, `api_key`,
   `heartbeat_rate_limit_seconds = 30` in `~/.wakatime.cfg`
   (`docs/configuration/plugin-settings.md`).
2. **Heartbeat routes** (`config/routes.rb`, `hackatime_controller.rb`):
   - `POST /api/hackatime/v1/users/:id/heartbeats` → `202` with heartbeat attributes
   - `POST /api/hackatime/v1/users/:id/heartbeats.bulk` (or `format=bulk`) → `201 {"responses":[[hb,201],…]}`,
     max 100 items, invalid item → `[{"error":…,"type":…},422]`
   - empty payload → `400 "No data provided..."`
   - auth sources: Bearer, Basic, `api_key` query; path `:id` can be `current` or the API key
   - accepted body shapes: JSON, JSON array (`_json`), `text/plain` raw JSON,
     `{hackatime:{heartbeats:[…]}}`
3. **Time math** (`app/models/concerns/heartbeatable.rb`):
   - timeout = 2 minutes (120 s); first heartbeat contributes 0
   - `duration_seconds` attributes `min(gap, 120)` to the closing heartbeat
   - `attributed_durations_by` globally attributes each capped gap to the closing
     heartbeat's bucket
   - daily grouping partitions by local date (`DATE_TRUNC('day', to_timestamp(time) AT TIME ZONE tz)`)
   - leaderboard-eligible: `category IN ('coding','ai coding')`, editor not in
     browser list, `project IS DISTINCT FROM '<<LAST_PROJECT>>'`, valid timestamps
   - streak day threshold: 15 minutes of non-browsing, non-browser time
4. **Ingestion** (`app/services/heartbeat_ingest.rb`):
   - sane epoch range 1e9..2e9 with automatic repair of ms/µs/ns scales and
     Windows FILETIME offset `11644473600`
   - `category` default: `browsing` for `domain`/`url`, otherwise `coding`
   - placeholder sentinels `<<LAST_PROJECT>>`, `<<LAST_LANGUAGE>>`, `<<LAST_BRANCH>>`
   - dedup by MD5 fields hash over user, time, activity metadata (+ AI attrs)
   - `test.txt` entity stored as `test_entry`
5. **Language inference** (`app/lib/language_utils.rb` + `config/languages.yml`):
   850 languages, aliases/extensions/filenames/colors, `.luau` authoritative,
   IDLE → Python, browser entities never guessed, `AUTO_DETECTED` → `Unknown` on failure.
   Kittytime ships the catalog as `data/languages.json` and adds
   primary-extension precedence for ambiguous extensions (`.rs` → Rust, `.ts` → TypeScript).
6. **Leaderboard** (`leaderboard_update_job.rb`, `leaderboard_entry.rb`,
   `leaderboard_date_range.rb`, `leaderboard_controller.rb`):
   - daily = rolling `24.hours.ago...Time.current`; last_7_days = 6 days back
     through end of today
   - entrants need > 60 s; entries sorted by seconds desc
   - AI credit: `0.9 * s` for `s ≤ 3h`, else `0.9 * (3h + 2h*(1-e^(-(s-3h)/2h)))`
7. **Architecture** (`ARCHITECTURE.md`): Rails 8 + Inertia/Svelte 5 + PostgreSQL
   rollups + GoodJob + Doorkeeper; identity via HCA/Slack/GitHub OAuth; heartbeats
   table with soft delete, exclusions, fields_hash partial unique index.

## Deliberate Kittytime differences

- Runtime is Node.js (≥22.5) with built-in `node:sqlite` and zero npm dependencies
  instead of Rails/PostgreSQL/Svelte build chain — easier for a hackathon to host.
- Auth is email + password (scrypt) with HttpOnly sessions; API keys are UUIDv4
  in `api_keys`; no OAuth provider or Hack Club identity integrations.
- Leaderboards are computed live from heartbeats (no rollup tables/jobs);
  fine at hackathon scale.
- UI is server-rendered HTML + progressive vanilla JS, but the **visual design
  and UX replicate Hackatime's "neon" theme**: Spline Sans font, `#d7ff6a`
  lime primary, `#050505`/`#111514` surfaces, fixed marketing header, centered
  hero + preview window, Features/Integrations/How-it-works/FAQ/CTA
  sections, footer columns, standalone sign-in layout, sidebar app shell,
  dashboard filter row + stat cards + pie/bar/timeline/rhythm/gauge/AI charts,
  leaderboard pill tabs + row design + search, profile card + activity
  heatmap, setup wizard grid and three-column docs layout. Kittytime keeps its
  own cat logo, name and copy. Editor icons and Spline Sans font are bundled
  from Hackatime's MIT-licensed assets (font is OFL).
- Out of scope: GitHub repo mapping, WakaTime import, badges, OG images, Slack,
  email verification, admin shadowban/trust tooling.
