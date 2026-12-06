# IPL Auction 26 — SFL Fantasy Platform

A full-stack fantasy IPL auction and scoring platform for **SFL (St. Thomas Fantasy League)**. Participants create private rooms, run live English-style auctions to build squads, then track fantasy points as real IPL matches are played. The server owns auction state, bid validation, and scoring aggregation; the database is the source of truth for rooms, squads, bids, trades, and match statistics.

The application lives in the [`IPL-AUCTION-26/`](IPL-AUCTION-26/) subdirectory. All setup commands below assume you are in that folder.

---

## Table of contents

1. [Overview](#overview)
2. [Features](#features)
3. [Global administration module](#global-administration-module)
4. [Architecture](#architecture)
5. [Tech stack](#tech-stack)
6. [Getting started](#getting-started)
7. [Environment variables](#environment-variables)
8. [Database setup](#database-setup)
9. [Project data files](#project-data-files)
10. [Scoring system](#scoring-system)
11. [Score sync workflows](#score-sync-workflows)
12. [Live auction](#live-auction)
13. [Application routes](#application-routes)
14. [Project structure](#project-structure)
15. [Developer scripts](#developer-scripts)
16. [Deployment](#deployment)
17. [Known limitations](#known-limitations)
18. [Further documentation](#further-documentation)

---

## Overview

Typical flow:

1. **Sign in** — email and password.
2. **Lobby** — create a room or join with a short room code.
3. **Room setup** — configure purse, squad size, timer, and bid increment; assign team owners; invite members.
4. **Live auction** — real-time bidding across up to three rounds, with optional round-interest ballots for unsold players.
5. **Results** — leaderboards, team standings, exports, and fantasy points driven by official match data.

Fantasy points follow the rules in [`IPL-AUCTION-26/RULES.MD`](IPL-AUCTION-26/RULES.MD), implemented in [`IPL-AUCTION-26/lib/domain/scoring.ts`](IPL-AUCTION-26/lib/domain/scoring.ts). Match data can be ingested from **Cricsheet** (ball-by-ball, most accurate) or **RapidAPI / Cricbuzz** (live scorecards, useful for previews).

---

## Features

### Authentication and profile

- Email/password signup and sign-in with validation (password length, confirm password).
- Forgot-password flow via Supabase reset email; dedicated password reset page.
- Profile page with account details.

### Rooms and membership

- Create rooms with configurable **purse**, **squad size**, **auction timer**, and **bid increment**.
- Join rooms by code from the lobby.
- **Room admin** vs **player** roles (`room_members.is_admin`, `is_player`).
- Room invite panel with copyable room code.
- Lobby lists your rooms in a collapsible drawer.

### Live auction

- Auction phases: `WAITING` → `LIVE` → `PAUSED` → `ROUND_END` → `COMPLETED`.
- Up to **three auction rounds** (`MAX_AUCTION_ROUNDS`); final round completes the auction when the queue is exhausted.
- **Round-interest ballot** between rounds — team owners submit which unsold players they want in the next round; admins start the next round from submitted interest (or all unsold if no ballots).
- **Pause / resume** preserves the exact timer remainder (requires migration `002`).
- **Auto-resolve** when the timer expires (sold to high bidder or marked unsold).
- **Skip vote** — members can vote to skip the current player.
- **Versioned bids** with optimistic locking; optional `place_auction_bid` Postgres RPC for low-latency bids (migration `009`).
- Client sync: Supabase Realtime, 500ms poll to `/api/rooms/[code]/auction/state`, optional Redis live snapshot (1s TTL).
- Squad and purse validation on every bid; duplicate-bid and timer-expired errors surfaced clearly.

### Trades

- Propose trades: players and/or cash between two teams.
- Accept or reject pending trades.

### Teams and players

- **One global player pool**, managed only by the superadmin: import IPL squads from Cricbuzz (RapidAPI), import the built-in IPL 2026 list or a CSV/Excel file, or add players one by one with role, IPL team, nationality, base price and photo.
- **Every new room starts with the pool**: all active pool players become auction lots (base price from the pool, or the room increment). Room admins cannot add or remove players.
- Upload **teams** from CSV or Excel (PapaParse + SheetJS; dynamic import for bundle size).
- Assign **team owners** so members manage their own squads and round-interest ballots.
- **My team** panel for owned squads.

### Results and exports

- Season leaderboard and per-player fantasy breakdown.
- Team-wise leaderboards, squad archive, and trade log (heavy sections open in **drawers** on demand).
- **Export to CSV** or **Excel** (leaderboard + player stats sheets).
- Import past results where supported.

### Player stats (global, automatic)

- A **daily cron job** (`vercel.json` → `GET /api/cron/player-stats`, 18:45 UTC / 00:15 IST, guarded by `CRON_SECRET`) fetches scorecards of newly finished IPL matches from Cricbuzz and accepts them.
- Stats are summed **once per player per season** (`player_season_stats`) and copied into every room of that season in one statement, so each team gets the points of the players it bought.
- The job makes **no API calls outside the season dates** or when switched off, and fetches only new scorecards (quota-friendly).
- Rooms no longer run their own score syncs; the results page shows the time of the last update.

### UX and accessibility

- Skip-to-main-content link; focus-visible outlines; improved contrast for muted text (WCAG AA).
- Skeleton loading screens per route; stuck-loading alert after timeout.
- CSS page transitions with `prefers-reduced-motion` support.
- Mobile-responsive layouts (900px / 768px / 640px / 400px breakpoints).
- Drawer pattern for space-heavy sections (results boards, room tools, admin console).

---

## Global administration module

A separate **global administration module** exists for **superadmin** operators (`users.is_superadmin = true`). It is **not linked** from the main application navigation; privileged users reach it through the dedicated admin entry point configured for your deployment.

### What superadmins can do

| Area | Capabilities |
|------|----------------|
| **Score sync** | Cricsheet: auto-fetch IPL ZIP, upload ZIP, or upload single match JSON. Live: RapidAPI / Cricbuzz fetch into `global_match_results`. Accept one match or bulk-accept a season; one global rebuild (`recomputeSeasonStats()`) reaches every room. |
| **Rooms overview** | List rooms with player/team/member counts and last sync metadata. |
| **Player pool** | Season, daily stats job switch, Cricbuzz / built-in / file import, manual add with photo upload, edit, delete, push pool to rooms, fetch or rebuild stats, recent job runs. Per-room team upload. |
| **Players and points** | Per-room searchable table: rank, name, IPL team, role, sold status, fantasy team, total points. |
| **Score correction** | Select room + player; edit individual stat fields; save via PATCH. |
| **Points management** | Reset points for one room or all rooms; rebuild the global season stats. |
| **Superadmin management** | Grant or revoke superadmin by email. |
| **Settings** | App settings; danger zone with two-step **DB reset** (must type `RESET` to confirm). |
| **Diagnostics** | Bid timing summary (p50/p95 latency) for production tuning. |

### Room admin vs global admin

| Capability | Room admin | Global admin |
|------------|:----------:|:------------:|
| Run live auction, trades, skip votes | Yes | Yes |
| Update points | No (automatic) | Yes (global rebuild) |
| Add, edit or remove players | No | Yes (global pool) |
| Upload team lists for a room | No | Yes (admin panel) |
| Ingest scores once and push to all rooms | No | Yes |
| Grant superadmin access | No | Yes |
| Full database reset | No | Yes (settings danger zone) |

Room admins **cannot** upload the global player or team lists directly on the room page; that is centralized in the global administration module.

---

## Architecture

```mermaid
flowchart TB
  subgraph client [Browser]
    Lobby[Lobby]
    Room[Room Setup]
    Auction[Live Auction]
    Results[Results]
    AdminUI[Admin Console]
  end
  subgraph next [Next.js App Router]
    API[API Routes]
    Domain[lib/domain]
  end
  subgraph data [Data Layer]
    Supabase[(Supabase Postgres + Realtime)]
    Redis[(Redis optional)]
  end
  subgraph external [External]
    Cricsheet[Cricsheet JSON/ZIP]
    RapidAPI[RapidAPI Cricbuzz]
  end
  client --> API
  API --> Domain
  API --> Supabase
  API --> Redis
  API --> Cricsheet
  API --> RapidAPI
```

**Auction and bids:** API routes validate input, apply domain rules in `lib/domain/auction.ts`, and write to `auction_state`, `bids`, `players`, `teams`, and `squad`. Writes invalidate Redis room cache and the auction live snapshot where applicable.

**Scoring pipeline:**

```
Match ingest (Cricsheet or RapidAPI)
  → match_results per room (or global_match_results for superadmin)
  → accept match / source
  → aggregate accepted rows → players.stats (JSONB)
  → results leaderboard (scorePlayer)
```

**Realtime:** Clients subscribe to Postgres changes on auction-related tables; emoji reactions use broadcast channels without persisting to the database.

---

## Tech stack

| Layer | Technology |
|-------|------------|
| Framework | Next.js 15 (App Router), React 19, TypeScript |
| Backend / DB | Supabase (Auth, Postgres, Realtime) |
| Cache | Redis via `ioredis` (optional; graceful degradation if unset) |
| Validation | Zod |
| Imports | PapaParse (CSV), SheetJS / `xlsx` (Excel), `adm-zip` (Cricsheet ZIP) |
| Animation | Framer Motion (select UI); page transitions use CSS |
| Runtime | Node.js 24.x |

---

## Getting started

### Prerequisites

- Node.js 24.x
- A Supabase project with email auth enabled
- Optional: Redis instance for caching
- Optional: RapidAPI key(s) for live score sync

### Install and run

```bash
cd IPL-AUCTION-26
npm install
cp .env.example .env.local
# Edit .env.local — see Environment variables below
npm run dev
```

Open **http://localhost:10000** in your browser.

### Other commands

```bash
npm run build      # production build (standalone output)
npm run start      # run production server
npm run typecheck  # TypeScript check
npm run lint       # ESLint
```

---

## Environment variables

Copy [`IPL-AUCTION-26/.env.example`](IPL-AUCTION-26/.env.example) to `IPL-AUCTION-26/.env.local`. Never commit `.env.local` or the secret key.

| Variable | Required | Description |
|----------|:--------:|-------------|
| `NEXT_PUBLIC_APP_URL` | Yes | Base URL for auth redirects and metadata. Use `http://localhost:10000` locally. |
| `NEXT_PUBLIC_SUPABASE_URL` | Yes | Supabase project URL |
| `NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY` | Yes | Publishable key (`sb_publishable_...`), safe in the browser |
| `SUPABASE_SECRET_KEY` | Yes | Secret key (`sb_secret_...`), server only |
| `REDIS_URL` | No | Redis connection string; enables API and room caching |
| `NEXT_PUBLIC_AUCTION_LIVE_SOCKET` | No | `1` runs bids, sales and the clock over a WebSocket (Vercel). Set it at build time. |
| `RAPIDAPI_KEY` | No* | Primary RapidAPI key for Cricbuzz live scores |
| `RAPIDAPI_KEY_2` | No | Fallback key when primary returns 429/402 |
| `RAPIDAPI_CRICBUZZ_HOST` | No | Override API host if your plan uses a different endpoint |

\*At least one RapidAPI key is required for **live** web sync (Cricsheet sync does not need RapidAPI).

**Removed providers:** CricketData and ATD integrations were removed; live sync supports **Cricsheet** and **RapidAPI** only.

---

## Database setup

> The SQL files under `supabase/` are not part of this repository. Ask the project owner for them. The file links in this section work only on a machine that has the folder.

Apply schema in your Supabase project (SQL Editor or Supabase CLI).

### Numbered migrations (run in order)

Path: [`IPL-AUCTION-26/supabase/migrations/`](IPL-AUCTION-26/supabase/migrations/)

| File | Purpose |
|------|---------|
| `001_initial_schema.sql` | Core tables: users, rooms, members, teams, players, squad, auction_state, bids, trades |
| `002_auction_paused_remaining.sql` | **Critical:** `paused_remaining_ms`, skip-vote columns on `auction_state` |
| `003_replica_identity_full.sql` | Realtime replica identity |
| `004_multi_round_fixes.sql` | Multi-round auction support |
| `005_team_invites.sql` | Team invites (includes environment-specific seed — review before running) |
| `008_fix_room_invites.sql` | Room invite fixes (destructive to non-kept rooms — review) |
| `008_team_owner_fallback.sql` | Team owner fallback |
| `009_place_auction_bid_rpc.sql` | **Critical:** `place_auction_bid` RPC for fast bids |
| `010_superadmin.sql` | `users.is_superadmin`, `global_match_results` |
| `011_super_room.sql` | Super room column (superseded by 013) |
| `012_app_settings.sql` | App-wide settings table |
| `013_remove_super_room.sql` | Drops `is_super_room` from `rooms` |
| `014_round_interests.sql` | Round-interest ballots between auction rounds |
| `015_atomic_transitions.sql` | Atomic sell / round / trade functions, faster RLS, `players.cricsheet_uuid` |
| `016_bid_what_you_saw.sql` | **Critical:** `place_auction_bid` refuses a bid if the player or price on screen changed |
| `017_replace_room_roster.sql` | Results import and AI seed replace teams and players in one transaction; both refuse without it |

### Standalone SQL (if not already applied via migrations)

| File | Purpose |
|------|---------|
| [`supabase/match-results.sql`](IPL-AUCTION-26/supabase/match-results.sql) | `match_results` table for per-room match score storage |

### One-shot test database

For a fresh testing database, paste [`IPL-AUCTION-26/supabase/setup-test-db.sql`](IPL-AUCTION-26/supabase/setup-test-db.sql) once. It bundles migrations in dependency order with idempotent guards.

### Optional seed

[`IPL-AUCTION-26/supabase/seed.sql`](IPL-AUCTION-26/supabase/seed.sql) — demo data (e.g. room code `DEMO01`) after schema is ready.

### Realtime

Ensure auction-related tables are in the `supabase_realtime` publication if your project does not enable them automatically (`auction_state`, `bids`, `players`, `teams`, `trades`, `round_interests`, etc.).

### Post-migration verification

Confirm in the Supabase dashboard especially:

- `002` — `auction_state.paused_remaining_ms` exists (fixes pause/resume timer reset bugs).
- `009` — `place_auction_bid` function exists (avoids slow multi-round-trip bid fallback).

---

## Project data files

| File | Description |
|------|-------------|
| [`IPL-AUCTION-26/final_mapping.json`](IPL-AUCTION-26/final_mapping.json) | Maps Cricsheet player UUIDs to canonical full names. **Required** for accurate Cricsheet sync. |

---

## Scoring system

**Canonical spec:** [`IPL-AUCTION-26/RULES.MD`](IPL-AUCTION-26/RULES.MD)

**Implementation:** [`IPL-AUCTION-26/lib/domain/scoring.ts`](IPL-AUCTION-26/lib/domain/scoring.ts) — `scorePlayer()` aggregates stored stat fields into total fantasy points.

### Summary

| Category | Highlights |
|----------|------------|
| **Batting** | +1 per run; boundary +4; six +6; milestones at 25/50/75/100; SR brackets (min 10 balls); duck −2 for batters/WK/AR |
| **Bowling** | Wicket +30; LBW/bowled +8 each; 3W/4W/5W tiers; **3 dots +1, 6 dots +2 per match** (not +1 per dot); maiden +12; economy brackets (min 2 overs) |
| **Fielding** | Catch +8; 3-catch bonus +4; stumping +12; run-out direct +12 / indirect +6 |
| **Appearance** | Announced XI or substitute +4 per match |
| **Captain / VC** | 2× / 1.5× multipliers (see RULES.MD) |

Per-match stats are stored in `match_results.player_stats` and rolled up into `players.stats` JSONB. Dot-ball milestones are computed **per match** before season totals are summed.

### Data source accuracy

| Source | Notes |
|--------|--------|
| **Cricsheet** | Ball-by-ball; best accuracy for dots, dismissals, and milestones |
| **RapidAPI / Cricbuzz** | Convenient for live previews; often missing or zero `dots` — bowler dot milestones may under-score |

---

## Score sync workflows

### Global (superadmin)

1. Ingest via Cricsheet or live RapidAPI fetch → rows in `global_match_results` (`accepted` pending).
2. Accept one match or an entire season.
3. `pushMatchToAllRooms()` writes each room’s `match_results` and re-aggregates `players.stats`.

### Per-room (room admin)

1. **Cricsheet** — ZIP, auto-fetch, or single JSON → room `match_results` (accepted) → `recalculateRoomStats()`.
2. **Live sync** — preview stores candidate rows (`accepted=false`); admin picks source per match; accept triggers recalculate; **Undo** clears acceptance for a match.
3. Already-accepted `match_id::source` pairs are skipped on re-sync.

Player matching pipeline (Cricsheet): registry UUID → `final_mapping.json` → optional `players.cricsheet_uuid` after first match → name fallbacks.

---

## Live auction

### Phases

| Phase | Meaning |
|-------|---------|
| `WAITING` | Auction not started |
| `LIVE` | Timer running; bids allowed |
| `PAUSED` | Timer frozen at `paused_remaining_ms` |
| `ROUND_END` | Between rounds; interest ballot open |
| `COMPLETED` | Auction finished |

### Rounds

- Round 1: all available players.
- Rounds 2–3: unsold players (filtered by round-interest ballots when team owners exist).
- After round 3, queue exhaustion completes the auction.

### Server routes (reference)

Under `app/api/rooms/[code]/auction/`: `start`, `bid`, `pause`, `resume`, `advance`, `end-round`, `start-next-round`, `round-interest`, `skip-vote`, `state`. The action logic lives in `lib/server/auction-commands.ts`, which the live socket also calls.

### Live socket (optional)

With `NEXT_PUBLIC_AUCTION_LIVE_SOCKET=1`, the auction screen opens a WebSocket (`/api/rooms/[code]/live`, `lib/server/live-hub.ts`):

- Bids, skip votes, sales, pause, resume and rounds go over the socket. Results reach every screen at once.
- The server runs the clock while at least one screen is connected, and sells at expiry.
- Screens on other server instances receive events through Redis pub/sub (`auction:{roomId}`).
- If the socket is down, the screen uses the HTTP routes and Supabase Realtime, as without the flag.

It needs Vercel's WebSocket support (`upgradeWebSocket` from `@vercel/functions`). `next dev` and `next start` cannot upgrade connections, so locally the screen falls back to HTTP.

---

## Application routes

User-facing pages (no admin path listed here):

| Route | Purpose |
|-------|---------|
| `/` | Landing / home |
| `/login` | Sign in |
| `/signup` | Create account |
| `/login/reset` | Request password reset |
| `/lobby` | List rooms; create or join |
| `/room/[code]` | Room setup, points sync, score drawers, trades |
| `/auction/[code]` | Live auction UI |
| `/results/[code]` | Leaderboards and exports |
| `/profile` | Account profile |

API routes are under `app/api/rooms/` (room-scoped) and `app/api/admin/` (superadmin only).

---

## Project structure

```
IPL-AUCTION-26/
├── app/
│   ├── (pages)          lobby, login, signup, profile, room, auction, results
│   ├── admin/           global administration UI (superadmin guard)
│   └── api/
│       ├── admin/       global score sync, players, points, settings
│       └── rooms/[code]/ auction, teams, players, trades, score sync
├── components/
│   ├── admin/           AdminShell and global admin forms
│   ├── auction/         AuctionRoomClient (live auction)
│   ├── room/            Room panels, sync drawers, trades
│   ├── results/         Leaderboards, export bar
│   ├── sidebar/         App navigation
│   └── ui/              Shared primitives, loaders, drawers
├── lib/
│   ├── domain/          auction.ts, scoring.ts, types.ts, schemas
│   └── server/          auth, room, redis, cricsheet, webscrape, score-push
├── supabase/
│   ├── migrations/      numbered SQL migrations
│   └── setup-test-db.sql
├── scripts/             build step and auction sync self-check
├── RULES.MD             scoring specification
├── CHANGES.md           session changelog
├── CLAUDE.md            contributor architecture notes
└── final_mapping.json   Cricsheet UUID → player name map
```

Use `lib/supabase/` for application Supabase clients. `utils/supabase/` is legacy (middleware only); do not import it in new code.

---

## Developer scripts

Run from `IPL-AUCTION-26/`:

| Command | Purpose |
|---------|---------|
| `node scripts/check-auction-sync.mjs` | Self-check for the client state merge rules |

---

## Deployment

- **Build:** `npm run build` produces a Next.js standalone bundle via `scripts/copy-standalone.mjs`.
- **Host:** Compatible with Vercel or any Node host that supports Next.js 15.
- **Vercel:** `vercel.json` places functions in Mumbai (`bom1`), near the database. Set the environment variables in the project settings, including `NEXT_PUBLIC_APP_URL` (the deployed URL) and, for the live socket, `NEXT_PUBLIC_AUCTION_LIVE_SOCKET=1` and `REDIS_URL`. Open sockets count against function time and memory; a hidden tab closes its socket after a minute.
- **Environment:** Set all required variables in the hosting dashboard. Do not expose `SUPABASE_SECRET_KEY` to the client.
- **Redis:** Strongly recommended in production to protect RapidAPI quotas and reduce Supabase read load.
- **Migrations:** Apply all numbered migrations plus standalone SQL before go-live; verify the functions exist in the Supabase dashboard.
- **Auth redirects:** Configure redirect URLs in Supabase to match your deployed `NEXT_PUBLIC_APP_URL`.

---

## Known limitations

| Topic | Detail |
|-------|--------|
| API name mismatches | Some live API names differ from the player pool (e.g. Phil Salt vs Philip Salt); stats may not attribute until names or mapping are aligned. |
| RapidAPI quotas | Free tier is limited; use `RAPIDAPI_KEY_2` on a second account for automatic failover on 429/402. |
| Dot balls from APIs | RapidAPI scorecards often omit dot counts; prefer Cricsheet for bowling milestone accuracy. |
| Seed migrations | `005`–`008` may contain environment-specific or destructive logic — read each file before applying. |
| Bid latency | Without migration `009`, bids use a slower fallback path; production should have the RPC applied. |

---

## Further documentation

| Document | Audience | Content |
|----------|----------|---------|
| [`IPL-AUCTION-26/CHANGES.md`](IPL-AUCTION-26/CHANGES.md) | Everyone | Detailed session-by-session changelog — feature history and fixes |
| [`IPL-AUCTION-26/CLAUDE.md`](IPL-AUCTION-26/CLAUDE.md) | Contributors | Auth tiers, god nodes, API patterns, cache rules |
| [`IPL-AUCTION-26/RULES.MD`](IPL-AUCTION-26/RULES.MD) | Scoring | Official fantasy point rules |

---

## License and usage

Private league software for SFL. Configure your own Supabase project and secrets; do not commit credentials to version control.
