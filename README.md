# Krikbuzz Live

A mobile-first, real-time cricket match centre built for **India AI Open Round 2**.

**Deployed application:** https://krikbuzz-live-2.deployinn.com

The planned full application features a live scoreboard, ball-by-ball feed, automated cricket simulator, match predictions, leaderboard, fan chat, AI commentary, and an AI-powered Ask the Match assistant. It is designed to support 50 simultaneous WebSocket clients, deliver updates within 1 second, recover missed deliveries after reconnection, and run continuously without manual intervention.

## Tech Stack

### Currently Implemented (Tasks 1–4)
- **Frontend:** React 19, Vite, JavaScript (ES Modules), Tailwind CSS v4, Lucide React, React Router, Native Fetch API, `AuthContext`/`useAuth`, design system (`#080F1A`, `#111C2B`, `#10B981`, `#F8FAFC`, `#94A3B8`)
- **Backend:** Node.js, Express.js (ES Modules), Node `http.createServer`, Mongoose 9, MongoDB Node.js Driver 7, bcrypt, jsonwebtoken, dotenv, CORS, Helmet, nodemon
- **Database:** MongoDB Atlas (`krikbuzz_live` database verified via ping)
- **Testing:** Vitest 5, Supertest, `mongodb-memory-server` (isolated auth integration tests)
- **Tooling:** npm Workspaces, concurrently, cross-env

### Planned (Future Tasks)
- **Real-time Layer:** Native WebSocket using `ws`
- **AI Features:** Groq API (commentary and Ask the Match)
- **Horizontal Scaling:** Redis Pub/Sub

## Project Structure

```text
krikbuzz-live/
├── client/
│   └── src/
│       ├── components/
│       ├── pages/
│       ├── hooks/
│       ├── services/
│       ├── context/
│       ├── utils/
│       ├── App.jsx
│       └── main.jsx
├── server/
│   ├── src/
│   │   ├── config/
│   │   ├── controllers/
│   │   ├── middleware/
│   │   ├── models/
│   │   ├── routes/
│   │   ├── services/
│   │   ├── utils/
│   │   ├── websocket/
│   │   ├── app.js
│   │   └── server.js
│   ├── tests/
│   └── .env.example
├── .gitignore
├── package.json
├── README.md
└── ARCHITECTURE.md
```

## Installation

Prerequisites:
- Node.js `^22.12.0 || ^24.0.0 || >=26.0.0` (verified on `v24.12.0`; Mongoose 9 requires `>=20.19.0` and Vitest 5 requires `^22.12.0 || ^24.0.0 || >=26.0.0`)
- npm >= 10

Install dependencies for the root workspace, client, and server in one command:

```bash
npm install
```

## Environment Configuration

Copy `server/.env.example` to `server/.env` if it does not already exist:

```env
PORT=5000
NODE_ENV=development
MONGODB_URI=
JWT_SECRET=
JWT_EXPIRES_IN=7d
CLIENT_URL=http://localhost:5173
SIMULATOR_ENABLED=true
SIMULATOR_INTERVAL_MS=2500
GROQ_API_KEY=
REDIS_URL=

# Used only by the manual admin creation CLI script (npm run create-admin)
ADMIN_NAME=
ADMIN_EMAIL=
ADMIN_PASSWORD=
```

Notes:
- In **production**, `MONGODB_URI` is required — startup aborts if it is missing or unreachable.
- In **local development**, `GET /api/health` still works if `MONGODB_URI` is empty (with an explicit warning logged).
- When `MONGODB_URI` is supplied, the server connects to the `krikbuzz_live` database, verifies connectivity with a ping, and logs lifecycle events before accepting HTTP requests.
- `JWT_SECRET` has **no hardcoded fallback**. Generate a strong random secret (e.g., `node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"`) and add it to `server/.env`.
- Real `.env` files are ignored by Git. Never commit secrets.

## Authentication API & Middleware

| Endpoint | Auth | Status Codes | Description |
| --- | --- | --- | --- |
| `POST /api/auth/signup` | Public | `201`, `400`, `409`, `500` | Registers a new `fan` account (ignores any client-supplied `role`), hashes password with bcrypt (12 salt rounds), returns `{ token, user }`. |
| `POST /api/auth/login` | Public | `200`, `400`, `401`, `500` | Normalizes email, compares bcrypt hash, returns `{ token, user }`. Uses a generic `401` message for both unknown email and wrong password. |
| `GET /api/auth/me` | Bearer JWT | `200`, `401`, `500` | Verifies HS256 JWT, loads current user from MongoDB, returns `{ user }`. |

### Reusable Middleware (`server/src/middleware/auth.js`)
- `authenticate`: Validates `Authorization: Bearer <token>` using HS256, checks expiry and signature, loads the user from MongoDB, rejects deleted/missing users with `401`, and attaches `{ id, name, email, role }` to `req.user`.
- `requireRole(...allowedRoles)`: Enforces role access (`fan`, `admin`), returning `401` when unauthenticated and `403` when the authenticated user lacks permission.

### Creating an Admin Account (CLI Only)

There is no public admin registration endpoint. To create an admin manually, supply `ADMIN_NAME`, `ADMIN_EMAIL`, and `ADMIN_PASSWORD` in your environment (never hardcoded or committed) and run:

```bash
# Windows PowerShell example
$env:ADMIN_NAME="Match Admin"
$env:ADMIN_EMAIL="admin@example.com"
$env:ADMIN_PASSWORD="ReplaceWithStrongPassword!"
npm run create-admin
```

The script refuses to create duplicate admin accounts and refuses to silently promote an existing `fan` account. It never prints passwords, hashes, or tokens.

## Available Commands

Run all commands from the repository root:

| Command | Description |
| --- | --- |
| `npm install` | Install dependencies for root, `client`, and `server` workspaces |
| `npm run dev` | Start frontend (`5173`) and backend (`5000`) concurrently |
| `npm run dev:client` | Start only the Vite React dev server |
| `npm run dev:server` | Start only the Express backend with nodemon |
| `npm run build` | Build the production frontend into `client/dist` |
| `npm start` | Start the production Express server serving `client/dist` and `/api` on one domain |
| `npm test` | Run automated Vitest + Supertest tests |
| `npm run create-admin` | Manually create an admin user from `ADMIN_*` env vars |

## Production Build & Startup

The repository is structured as a single npm workspace (`client` and `server`) that builds and runs as one origin in production:

1. **Install dependencies:**
   ```bash
   npm install
   ```
   *(On hosting platforms that prune development dependencies before startup, `cross-env` is included in root `dependencies` so `npm start` continues to work. If you skip devDependencies during install, build the frontend first or install build dependencies during the build step.)*

2. **Build the frontend bundle (`client/dist`):**
   ```bash
   npm run build
   ```

3. **Configure production environment variables** (via your hosting provider's secret/env settings — never commit secrets):
   - `NODE_ENV=production`
   - `PORT` (optional; defaults to `5000`, automatically respects host-assigned port)
   - `MONGODB_URI` (required — startup aborts if missing or unreachable)
   - `JWT_SECRET` (required — startup aborts if missing; no hardcoded fallback)
   - `JWT_EXPIRES_IN` (optional; defaults to `7d`)
   - `CLIENT_URL` (recommended — set to the public origin URL for CORS consistency)

4. **Start the production server:**
   ```bash
   npm start
   ```
   In production, the server validates required secrets (`MONGODB_URI`, `JWT_SECRET`), connects to and pings MongoDB, binds to `0.0.0.0:$PORT`, serves `/api/*` endpoints (including `GET /api/health` returning `{"status":"ok"}`), and serves the built SPA from `client/dist` (including direct navigation to `/login` and `/signup`).

## Docker Build & Run

The repository includes a multi-stage [Dockerfile](Dockerfile) (`node:24-bookworm-slim`) and [.dockerignore](.dockerignore) at the project root that preserve the existing `client`/`server` npm workspace structure.

1. **Build the image:**
   ```bash
   docker build --progress=plain -t krikbuzz-live-test .
   ```
   Stage 1 installs all workspace dependencies (skipping `mongodb-memory-server` binary downloads via `MONGOMS_DISABLE_POSTINSTALL=1`), builds `client/dist`, and verifies `client/dist/index.html`. Stage 2 installs production-only dependencies (`npm ci --omit=dev`), verifies `bcrypt` and `cross-env`, copies `server/src` and `client/dist`, exposes port `8080`, and runs as the non-root `node` user.

2. **Run the container (supplying secrets at runtime — never bake `.env` into the image):**
   ```bash
   docker run --rm -p 8080:8080 \
     -e NODE_ENV=production \
     -e PORT=8080 \
     -e MONGODB_URI="<your-mongodb-uri>" \
     -e JWT_SECRET="<your-jwt-secret>" \
     -e CLIENT_URL="http://localhost:8080" \
     krikbuzz-live-test
   ```
   To test with a custom port, update both `-e PORT=<port>` and `-p <port>:<port>`.

## Cricket Scoring Engine (Deterministic, Pure JS)

Located under `server/src/services/cricket/`, the scoring engine is independent of Express, MongoDB, WebSockets, timers, AI, and randomness:

- **Default match configuration (`matchConfig.js`):** `matchId: 'demo'`, `format: 'T5'`, `5` overs/innings, `6` legal balls/over, `2` innings, `11` players/team, max `10` wickets. Teams: **Mumbai Mavericks (`MUM`)** and **Delhi Strikers (`DEL`)** with stable player IDs (`mum-01`..`mum-11`, `del-01`..`del-11`) and 5-bowler rotations (no consecutive overs by the same bowler).
- **Public API (`index.js`):** `createInitialMatchState()`, `applyDelivery()`, `formatOvers()`, `calculateRunRate()`, `calculateRequiredRunRate()`, `calculateStrikeRate()`, `calculateEconomyRate()`, `getMatchResult()`, `DEFAULT_MATCH_CONFIG`, `TEAMS`, `resolveMatchConfig()`, and rule constants.
- **Supported delivery outcomes:** `dot`, `runs` (`1`, `2`, `3`, `4`, `6`), `wicket` (`bowled` or `caught`, optional `fielderId`), `wide`, and `no_ball` (`batRuns` in `0, 1, 2, 3, 4, 6`).
- **Rule simplifications & assumptions:**
  - Single wide adds `1` extra run, does not count as a legal ball or batter ball faced, and does not rotate strike.
  - No-ball adds `1` extra run plus optional bat runs (credited only to the batter), does not count as a legal ball, increments batter balls faced, rotates strike on odd bat runs, and grants a free hit for the next valid delivery.
  - Free hit persists across subsequent illegal deliveries (`wide`, `no_ball`) and clears after a legal delivery; `bowled` and `caught` dismissals are rejected on both no-balls and free hits.
  - Zero-run legal deliveries must use `type: 'dot'` (`{ type: 'runs', runs: 0 }` is rejected). Byes, leg-byes, run-outs, stumpings, hit-wicket, and overthrows are intentionally out of scope for this simulator subset.
  - Overs are stored internally strictly as integer `legalBalls` and formatted via `formatOvers()` (e.g. `5` → `'0.5'`, `6` → `'1.0'`).
  - Run rate (`(totalRuns * 6) / legalBalls`), required run rate (`(remainingRuns * 6) / remainingLegalBalls`), strike rate, and economy rate safely return `0` on zero denominators or completed matches (never `NaN`/`Infinity`).
  - Strike rotates on odd completed runs and at the end of each completed over (both apply on the final ball of an over).
  - Global sequence numbers are intentionally omitted here and will be assigned during persistence/simulation. Match state keeps only bounded `currentOverDeliveries` and `lastCompletedOver` (no unbounded full-match delivery history).
  - Automatic match restart is not implemented yet; deliveries after match completion are rejected.

## Persistent Match & Delivery Models (MongoDB)

The persistence layer stores live match state and every delivery atomically using MongoDB multi-document transactions (requires a replica set — Atlas and `MongoMemoryReplSet` in tests):

- **`Match` model (`server/src/models/Match.js`):** Singleton public document (`matchId: 'demo'`, unique index) storing `cycleId` (starts at `1`), `lastSeq` (starts at `0`), `configVersion`, `status`, `timestamps`, and the authoritative bounded scoring-engine `state` (`minimize: false` preserves empty objects; no unbounded delivery history).
- **`Ball` model (`server/src/models/Ball.js`):** Compact delivery document (no embedded full match state; optional `commentary` field reserved for future AI commentary) with fields mirroring the scoring engine (`matchId`, `cycleId`, `seq`, `inningsNumber`, `overNumber`, `type`, `isLegalDelivery`, `batterId`, `bowlerId`, `batRuns`, `extraRuns`, `totalRuns`, `isWicket`, `dismissal`, `isFreeHit`, `grantsFreeHit`, `scoreAfter`, `wicketsAfter`, `legalBallsAfter`, `oversAfter`, `runRateAfter`, `overRuns`, `completedOverRuns`, `isOverComplete`, `isInningsComplete`, `isMatchComplete`, `commentary`, `timestamp`).
- **Database indexes:**
  - `Match`: `{ matchId: 1 }` (`unique: true`).
  - `Ball`: `{ matchId: 1, seq: 1 }` (`unique: true`) — enforces monotonic sequence integrity and powers ordered replay queries (`seq > since`).
  - `Ball`: `{ matchId: 1, cycleId: 1, inningsNumber: 1, overNumber: 1, seq: 1 }` — supports cycle, innings, and over-based queries.
- **Persistence service (`server/src/services/matchPersistence.js`):**
  - `getOrCreateDemoMatch()`: Idempotent atomic `$setOnInsert` upsert safe under concurrent initialization and restarts (never resets an existing match).
  - `getCurrentMatch(matchId)`: Returns the authoritative current match document.
  - `persistDelivery(matchId, outcome)`: Runs inside a MongoDB transaction (`majority` read/write concern) with no external side effects. Reuses pure `applyDelivery()`, increments `lastSeq` monotonically (including wides and no-balls; never resets across innings or cycles; never uses counts or timestamps), guards the `Match` update with `{ _id, cycleId, lastSeq }`, inserts the `Ball`, and returns only after commit.
  - `getBallsSince(matchId, since, { maxSeq })`: Returns deliveries strictly greater than `since` (optionally bounded by `maxSeq`) sorted ascending by `seq`, spanning cycle boundaries without silent truncation.
  - `startNextCycle(matchId)`: Atomically advances a completed match to `cycleId + 1` with fresh state while preserving `matchId`, `lastSeq`, and all previous `Ball` history; rejects premature or duplicate resets.
- **Multi-instance scaling note:** MongoDB transactions guarantee atomic per-delivery consistency, but running the automated simulator across multiple Node.js instances will require separate leader-election/lease coordination in a future task.
- **Storage optimisation (`BallArchive`, `server/src/models/BallArchive.js`, `server/src/services/ballArchive.js`):**
  - Keeps the **current and immediately previous match cycles** as hot individual `Ball` documents for fast writes, live reads, prediction scoring, and delayed AI commentary updates.
  - During `startNextCycle()`, completed cycles older than the previous cycle (`cycleId <= currentCycleId - 2`) are read in ascending `seq` order, verified for sequence continuity, compressed asynchronously via Node's built-in `node:zlib` (`encoding: 'gzip-json-v1'`, preserving every delivery field, commentary, and exact millisecond timestamp — no field renaming or tuple encoding), verified via round-trip decompression, inserted into `BallArchive`, and deleted from `Ball` atomically inside one MongoDB transaction.
  - Archival runs bounded (`maxCycles = 2` per transition) outside the cycle-transition transaction so archival errors never block match simulation; failed cycles remain intact in `Ball` and are retried on later transitions or via `archiveEligibleCycles()`.
  - `BallArchive` indexes (unique, non-redundant): `{ matchId: 1, cycleId: 1 }`, `{ matchId: 1, lastSeq: 1 }`, and `{ matchId: 1, firstSeq: 1 }`.
  - `getBallsSince(matchId, since, { maxSeq })` reads `BallArchive` and hot `Ball` sequentially inside a single snapshot transaction so concurrent archival can never drop or duplicate a sequence. `iterateBallsSince(matchId, since, { maxSeq, batchSize })` provides a memory-efficient async generator for large HTTP/WebSocket replays.
  - **Delayed AI commentary strategy:** `attachBallCommentary(matchId, seq, commentary)` updates hot `Ball` first and falls back to transactionally decompressing, updating, validating, and recompressing the covering `BallArchive` so delayed AI commentary is never silently lost (no LLM integration yet).
  - **Measured multi-cycle storage & performance (10 simulated full T5 cycles, 41 days = 1,416,960 deliveries @ 2.5s/ball, NO WiredTiger compression assumed):**
    - No commentary (`~71.7` balls/cycle): `2,842 B` avg BSON archive (`5.40 ms` compress / `1.37 ms` decompress) → **`56.5 MiB`** total (`53.6 MiB` data + `2.9 MiB` indexes).
    - Short unique commentary (`~53.6` chars): `4,513 B` avg (`3.45 ms` / `1.02 ms`) → **`83.7 MiB`** total (`80.9 MiB` data + `2.8 MiB` indexes).
    - Rich unique LLM-like commentary (`~111.1` chars): `5,533 B` avg (`3.91 ms` / `1.18 ms`) → **`106.2 MiB`** total (`103.3 MiB` data + `2.9 MiB` indexes).
    - Well below the **300 MB** ball-history target and **Atlas M0's 512 MB** total quota. No TTL indexes or automatic deletion are configured.

## Continuous Simulator & Match REST APIs

The backend runs a drift-aware continuous `demo` match simulator (`server/src/services/matchSimulator.js`) coordinated via a MongoDB-backed ownership lease (`SimulatorLease` / `simulatorLease.js`, using monotonic `fencingToken` checks inside delivery transactions so stale instances cannot write after losing ownership):

- **Environment variables (`server/.env.example`):**
  - `SIMULATOR_ENABLED=true` (set to `false` locally if you do not want a local dev server competing for the same Atlas database)
  - `SIMULATOR_INTERVAL_MS=2500` (production validation requires `250 <= SIMULATOR_INTERVAL_MS <= 3000`)
- **Delivery generator (`server/src/services/deliveryGenerator.js`):** Configurable weighted outcomes (`dot`, `1`, `2`, `3`, `4`, `6`, `wicket`, `wide`, `no_ball`) with injectable `rng`, free-hit safety, and valid fielding players.
- **Lifecycle:** Does **not** start timers when importing `app.js` in tests. Automatically initializes/resumes `demo` in `server.js`, runs one delivery every `2500ms` via `persistDelivery()`, starts a new cycle immediately upon completion (`startNextCycle({ autoArchive: false })` + non-blocking background `archiveEligibleCycles()`), emits post-commit `'delivery'` / `'cycleStarted'` events for future WebSocket/AI hooks, and releases its lease during graceful shutdown.

### Match Endpoints

| Endpoint | Auth | Description |
| --- | --- | --- |
| `GET /api/health` | Public | Returns exact JSON `{"status":"ok"}`. |
| `GET /api/matches` | Public | Lists available matches (including `demo`) with scoreboard summary, teams, innings, batters, bowler, `cycleId`, and `lastSeq`. |
| `GET /api/matches/:id` | Public | Point-in-time snapshot of authoritative match state and current-cycle deliveries (`recentBalls`) at the same `lastSeq` boundary. |
| `GET /api/matches/:id/balls?since=<seq>` | Public | Returns `{"balls":[...]}` strictly ascending for `seq > since` across hot + archived storage (defaults `since=0`; streams in batches with backpressure and disconnect handling; `400` on invalid `since`, `404` on unknown match, `{"balls":[]}` when caught up). |
| `POST /api/matches/:id/simulate` | Admin JWT | Triggers one valid next delivery through the same serialized transactional pipeline (ignores arbitrary body tampering). `401` unauthenticated, `403` fan, `404` unknown match. |
| `GET /api/matches/:id/chat` | Public | Returns `{"messages":[...]}` — latest `50` persisted messages in chronological order with safe sender names only (`404` unknown match). |
| `POST /api/matches/:id/chat` | Fan/Admin JWT | Accepts `{"text":"..."}` (`1–300` trimmed chars). Runs **Auth (`401`) → Validation (`400`) → Match check (`404`) → Rolling `5/10s` rate limit (`429` + `Retry-After`) → AI moderation (`422` blocked / `503` fail-closed) → Persistence (`201`) → WS `chat_message` broadcast**. |
| `POST /api/matches/:id/ask` | Public | Accepts `{"question":"..."}` (`1–300` trimmed chars). Returns exact JSON `{"answer":"..."}` computed deterministically from live MongoDB `Match` + current-cycle `Ball` data (LLM performs intent/entity classification only; refuses unsupported/unavailable questions). |

## Fan Chat, AI Moderation & Shared Cloudflare AI Client

Fan chat satisfies mandatory requirement **M5** using a persistent, rate-limited, AI-moderated pipeline:

- **Shared AI client (`server/src/services/ai/cloudflareClient.js`):** Native Node.js `fetch` REST client for Cloudflare Workers AI (`POST https://api.cloudflare.com/client/v4/accounts/{ACCOUNT_ID}/ai/run/{MODEL}`), configured via `CLOUDFLARE_ACCOUNT_ID`, `CLOUDFLARE_API_TOKEN`, and `CLOUDFLARE_AI_MODEL` (default `@cf/ibm-granite/granite-4.0-h-micro`; empty placeholders in `server/.env.example`). Uses bounded `AbortController` timeouts, numeric usage normalization, sanitized `503` errors (never logs credentials or raw provider bodies), and no automatic paid fallback. Missing credentials never crash unrelated features (scoreboard, auth, predictions, leaderboard).
- **AI moderation (`server/src/services/chat/chatModeration.js`):** Wraps untrusted chat text in `<untrusted_message>` delimiters (neutralizing closing-tag injection), sends only the message text (zero user identity/email), evaluates English/Hindi/Hinglish content, and requires an exact `ALLOW` or `BLOCK` verdict (`max_tokens: 8`, `temperature: 0`). Abusive messages return HTTP `422` and are never persisted or broadcast; provider errors, timeouts, or non-strict verdicts fail closed with HTTP `503`.
- **Rate limiting (`server/src/services/chat/chatRateLimiter.js`):** Synchronous rolling `5` messages / `10` seconds window per authenticated user with exact `Retry-After` headers and bounded `10,000`-key LRU eviction. Enforced **before** AI moderation so throttled bursts never waste provider quota.
- **WebSocket event (`chat_message`):** Approved persisted messages emit via `onChatMessageCreated()` (`chatService.js`) and broadcast once per match room (`wsServer.js`) as:
  ```json
  {
    "type": "chat_message",
    "matchId": "demo",
    "timestamp": "2026-12-22T14:00:00.000Z",
    "message": { "id": "...", "userId": "...", "name": "Fan Name", "text": "Great shot!", "createdAt": "..." }
  }
  ```
  Broadcast errors never fail HTTP `201`, and ball `seq` ordering is unaffected.
- **Frontend (`useChat.js`, `FanChat.jsx`):** Loads latest `50` messages, merges live `chat_message` events with ID deduplication (`100`-msg cap), refreshes once on reconnect, preserves drafts across errors, distinguishes own messages (`You`), provides smart auto-scroll with `"N new messages · Jump to latest"`, handles `422` moderation alerts, `429` live `Retry-After` countdowns, and `503` unavailable notices, keeps guests read-only with a login CTA, and shares the single `/ws` connection across mobile tabs.
- **Manual Cloudflare AI verification (not executed by automated tests):** Automated tests use mocked AI responses only. After configuring your local `server/.env` with Cloudflare credentials, run manually:
  ```bash
  node server/src/scripts/verifyCloudflareAI.js
  ```
  The script tests one harmless cricket message and one synthetic abusive message and prints sanitized HTTP status, duration, and token usage without printing credentials or raw provider responses.

## WebSocket Real-Time Stream (`/ws`)

Native `ws` server attached directly to `http.createServer(app)` on the same port (`server/src/websocket/wsServer.js`, `server/src/websocket/messages.js`). Helmet CSP allows `connect-src 'self' ws: wss:`, and Vite proxies `/ws` in dev.

- **Endpoint:** `/ws?matchId=demo&since=<seq>` (public, unauthenticated, allows clients without an `Origin` header; `since` defaults to `0`; invalid paths/unknown matches return `404`, malformed params return `400`).
- **Canonical message contract** (identical for replay and live broadcasts; top-level `type` is always `"ball"` and never overwritten by `ball.type`):
  ```json
  {
    "type": "ball",
    "seq": 123,
    "matchId": "demo",
    "cycleId": 2,
    "inningsNumber": 1,
    "overNumber": 3,
    "timestamp": "2026-12-22T07:37:00.000Z",
    "stateScope": "partial",
    "ball": { "type": "runs", "batRuns": 4, "seq": 123, "...": "..." },
    "scoreboard": { "runs": 38, "wickets": 2, "legalBalls": 22, "overs": "3.4", "runRate": 10.36 },
    "currentInnings": { "inningsNumber": 1, "battingStats": {}, "bowlingStats": {}, "...": "..." }
  }
  ```
- **Compact live state scopes (Task 18.3):**
  - Ordinary live deliveries send `stateScope: "partial"` with `currentInnings` (participated/active batters and bowlers only; full `currentOverDeliveries`, extras, rates, and chase metadata preserved), omitting static `teams`, `config`, and `completedInnings`.
  - Innings transitions, the opening ball of innings 2, match completion, and `cycle_started` send `stateScope: "full"` with the complete authoritative `matchState`.
  - Historical replay frames omit `stateScope`, `matchState`, and `currentInnings`.
  - `useLiveMatch.js` safely merges `partial` updates only when `cycleId`, `currentInningsNumber`, and required base state match (falling back to a single `GET /api/matches/:id` snapshot otherwise, never refetching on every delivery).
- **Race-free reconnect replay:** Registers the socket in the match room (`Map<matchId, Set>`) in `replaying` mode **before** capturing `Match.lastSeq`, streams persisted balls via `iterateBallsSince()` across archives + hot storage, buffers arriving live deliveries, drains and deduplicates overlapping sequences, backfills any detected gaps from MongoDB, and switches synchronously to `live` mode once the buffer is empty.
- **Lifecycle & backpressure:** `25s` ping/pong heartbeat terminates dead sockets, empty rooms are pruned immediately, incoming payload capped at `16 KB`, per-client pending buffer capped at `500` events, and `ws.bufferedAmount > 1 MB` closes slow clients with retryable code `1013` (never silently dropping deliveries or blocking healthy clients). Graceful shutdown unsubscribes simulator listeners and closes clients with `1001`.
- **Single-instance limitation:** Current room fan-out lives in memory on one Node.js process (`broadcastToMatch()` is exposed as the seam for future Redis Pub/Sub cross-instance fan-out, AI commentary, chat, leaderboard, and prediction events).

### Local 50-Client Load Verification

Run against an isolated in-memory replica set (never Atlas):

```bash
node server/src/scripts/verifyWebSocketLoad.js --local --clients 50 --deliveries 20 --interval 2500
```

Actual measured results (`2026-12-22`):
- **Connected clients:** `50` · **Phase 1 messages:** `1,000 / 1,000` (`0` missing, `0` duplicates, `0` out-of-order)
- **Live delivery latency (`1,350` samples, shared clock post-commit → client receipt):** min `0.27 ms` · avg `2.97 ms` · P95 `6.27 ms` · P99 `10.07 ms` · max `13.92 ms` (`0` exceeding `1,000 ms`)
- **Reconnect replay (`10` clients, `5` missed + `3` live balls):** `10/10` (`100.0%`, `0` missing/duplicate/out-of-order; replay completion min `105.84 ms` / avg `119.22 ms` / max `126.13 ms`)
- **Memory & cleanup:** RSS `97.7 MB` → `90.5 MB`, heapUsed `26.7 MB` → `31.1 MB`, remaining clients/rooms `0`

### Production Deployment Verification (Task 12.3 — Historical Baseline)

Read-only verification against **https://krikbuzz-live-2.deployinn.com** (initialized from live `lastSeq`, never `since=0`; no admin simulation or test data written). As of **Task 18.2**, `verifyProductionWebSocket.js` separates **7 phases** — connection handshake, initial replay/catch-up to a common sequence boundary, `30` pure steady-state live deliveries (excluding replay frames), intentional disconnect, reconnect handshake, missed-delivery replay (timed from `open`), and post-reconnect live deliveries — reports per-client receipt offsets (with no synthetic `0` samples), tracks payload bytes by message type, and fails/exits non-zero if any expected client or delivery is missing:

```bash
node server/src/scripts/verifyProductionWebSocket.js --url https://krikbuzz-live-2.deployinn.com --match demo --clients 50 --deliveries 30 --disconnect 10 --gap 5 --post-reconnect 3
```

Actual measured production results (`2026-12-22`, Task 12.3 historical run using the prior 20-delivery script; clearly separate from local loopback tests above):
- **REST health & APIs:** `GET /api/health` returned `200 {"status":"ok"}` (`1529 ms` pre-test, `1276.33 ms` post-test); `GET /api/matches` returned `200` (`1489 ms`, `demo` live at `cycleId: 28`, `lastSeq: 1698`); `GET /api/matches/demo` returned `200` (`2209 ms` probe, `1416.88 ms` pre-WSS at `cycleId: 29`, `lastSeq: 1744`).
- **Single-client WSS smoke check (`verifyWebSocketLoad.js`, `since=1717`, `16 s`):** `1/1` connected, `17` messages received, `0` duplicates, `0` out-of-order.
- **50-client simultaneous WSS (`since=1744`, `seq 1745..1765`, `21` deliveries):** `50/50` connected (`0` failures; handshake min `1556.9 ms` / avg `2477.31 ms` / P95 `3281.81 ms` / max `3346.29 ms`), **`1,050 / 1,050`** messages received (**`0`** missing, **`0`** duplicates, **`0`** out-of-order, **`0`** unexpected drops).
- **10-client disconnect & reconnect replay (`5` gap + `3` post-reconnect live deliveries, `finalSeq=1773`):** **`10/10`** exact ordered replay and live recovery (`0` missing, `0` duplicates, `0` out-of-order; replay completion min `2069.23 ms` / avg `2132.03 ms` / max `2294.38 ms`). Staying `40` clients across `seq 1745..1773`: `0` missing/duplicate/out-of-order/drops. All `60/60` test sockets closed cleanly.
- **Delivery intervals (`20` consecutive pairs, clock-independent):** min `2291.87 ms` · avg `2553.53 ms` · max **`3743.88 ms`** (`1` interval `> 3000 ms`).
- **Fan-out spread across 50 clients (clock-independent):** avg `393.95 ms` · P95 `1702.01 ms` · P99 `1903.92 ms` · max `3072.08 ms` *(inflated partially by `seq 1745` arriving during the `3.4 s` initial handshake window and replaying across clients that opened over a `~1.79 s` spread, plus WAN/TLS proxy queueing)*.
- **Measurement limitation:** Fan-out spread measures client-to-client arrival delta on one machine — **not** true server post-commit-to-client latency. Unsynchronized cross-clock deltas (`clientEpoch - msg.timestamp`, min `1535 ms` / avg `2119.1 ms` / P95 `3493 ms` / max `7301 ms`) include `~1.5 s` baseline clock skew, pre-commit timestamping, and network transit, and cannot by themselves prove M3's 1-second delivery target.

## Non-Blocking AI Commentary (M6a)

Generates one grounded line of AI commentary per committed delivery using the shared Cloudflare Workers AI client (`@cf/ibm-granite/granite-4.0-h-micro`) **without ever blocking scoring, persistence, or live ball WebSocket broadcasts**:

- **AI-generated sentence templates (`server/src/services/ai/commentaryService.js`):** Uses `@cf/ibm-granite/granite-4.0-h-micro` with targeted few-shot examples per base outcome to generate **complete cricket sentence templates** (e.g., `"FOUR! A boundary for {batter}."`, `"OUT! {bowler} bowls {batter}."`, `"No-ball! {batRuns} off the bat, {totalRuns} in total."`). Restricts placeholders strictly to approved factual fields (`{batter}`, `{bowler}`, `{fielder}`, `{batRuns}`, `{extraRuns}`, `{totalRuns}`), validates templates before caching, and substitutes authoritative player names and delivery values server-side (appending free-hit context deterministically: `(Free hit.)`, `Free hit next.`, or `Free hit continues.`).
- **Semantic commentary caching (`CommentaryCache.js`, `commentaryCache.js`):** Maps all **28 reachable T5 delivery signatures** onto **11 reusable base keys** (shared across standard and free-hit deliveries) under `COMMENTARY_CACHE_VERSION = 'v7'`.
  - Target `3` (max `5`) distinct validated LLM templates per base key; concurrent misses deduplicate to one call; pools fill lazily in the background on hits; rotation avoids immediate repetition.
  - Transient provider failures (`timeout`, `network_error`, `rate_limited`, `provider_http_*`) do **not** permanently burn attempt budget; uncovered keys enter a bounded deferred-recovery cooldown (`5m`) instead of being abandoned.
  - Every ball still persists its own `Ball.commentary` and broadcasts its own `{ type: "commentary", matchId, cycleId, seq, commentary }` WebSocket event. Never labels hardcoded fallback text as AI-generated.
- **Async worker & recovery (`commentaryWorker.js`, `CommentaryJob.js`):** Scheduled fire-and-forget right after `emitDelivery()` for both simulator and admin-triggered deliveries. Uses bounded concurrency (`AI_COMMENTARY_CONCURRENCY=2`), bounded in-memory queue (`100`), duplicate key dedup, exponential backoff retries (`AI_COMMENTARY_MAX_RETRIES=2`), graceful shutdown, and persisted `CommentaryJob` records for bounded restart recovery (deleted upon completion; pre-feature historical balls are never backfilled).
- **Persistence & WebSocket event:** Reuses `Ball.commentary` and `attachBallCommentary(..., { onlyIfEmpty: true })` (supports both hot `Ball` and compressed `BallArchive` without overwriting valid commentary or storing fake fallback text). Broadcasts:
  ```json
  { "type": "commentary", "matchId": "demo", "cycleId": 1, "seq": 42, "commentary": "A valuable boundary!" }
  ```
  Never modifies `lastSeq`, ball animations, gap recovery, predictions, leaderboard, or chat.
- **Frontend (`useLiveMatch.js`, `CommentaryFeed.jsx`):** Shows factual delivery text immediately, replaces it live by matching `(matchId, cycleId, seq)` with a compact inline violet **`AI`** pill once persisted commentary arrives, ignores stale cycles, and persists across refreshes/replays.
- **Manual verification command (not executed by agent):**
  ```bash
  node server/src/scripts/verifyAICommentary.js
  ```
  Runs in an isolated in-memory cache (no MongoDB Atlas required) across all **28 reachable delivery signatures** (including all 6 `no_ball` bat-run combos both standard and during an existing free hit) and replays **every** signature (including 0-variation misses), reporting coverage, rejected generations, incomplete/uncovered pools, initial warm-up neurons, and whether `0` steady-state cost is actually guaranteed.

## Ask the Match (M6b)

Public Q&A endpoint (`POST /api/matches/:id/ask`) answering natural-language questions strictly from live MongoDB match data:

- **API contract:** Request `{ "question": "Who is the top scorer?" }` → Response `200 { "answer": "..." }` (`400` invalid question, `404` unknown match).
- **Zero-hallucination design (`server/src/services/ai/askMatchService.js`, `askController.js`):** Uses Cloudflare Workers AI (`@cf/ibm-granite/granite-4.0-h-micro`) strictly as an **intent and entity classifier** returning allowlisted JSON (`intent`, `player`, `innings`). All statistics, player names, ties, overs, run rates, boundaries, extras, recent deliveries, and results are computed **deterministically** from live MongoDB `Match` state and latest `12` current-cycle `Ball` documents.
- **Supported questions:** top scorer, highest wicket-taker (both with tie handling), current score/overs/run rate, target/remaining runs/balls/RRR, current batters/bowler, individual squad player stats, boundaries, extras, recent deliveries, innings scores, match result, teams, and summary.
- **Refusals & resilience:** Refuses predictions, weather, pitch/stadium info, injuries, career history, unavailable stats (ball speed, wagon wheel, partnerships), unknown players, and prompt-injection attempts. Fabricated LLM outputs or provider timeouts safely fall back to deterministic keyword intent parsing without inventing numbers or leaking errors.
- **Frontend (`AskMatch.jsx`):** Coming-soon copy removed; live question input, submit button, suggestion chips, loading/error states, and grounded answers work across both desktop sidebar and mobile full-screen layouts (dev `?preview=mock` preserved).
- **Manual verification command (not executed by agent):**
  ```bash
  node server/src/scripts/verifyAskMatch.js
  ```

## Feature Status

| Feature | Status |
| --- | --- |
| Repository & npm workspace setup | Implemented |
| Express HTTP server with `GET /api/health` | Implemented |
| Reusable MongoDB Atlas connection (`krikbuzz_live`) with ping & lifecycle events | Implemented & verified |
| Centralized error handling, API 404, graceful shutdown | Implemented |
| Frontend authentication (`/` landing, `/login`, `/signup`, `AuthContext`, `Navbar`, design system) | Implemented & verified |
| Vite proxy for `/api` and `/ws` | Implemented |
| Vitest + Supertest health endpoint test | Implemented |
| Production build & single-origin Express static serving | Implemented |
| JWT & bcrypt authentication (`signup`, `login`, `me`) | Implemented & tested |
| Role-based authorization middleware (`fan`, `admin`) & admin CLI script | Implemented & tested |
| Deterministic cricket scoring engine (`server/src/services/cricket/`) | Implemented & tested |
| Persistent `Match` & `Ball` models + atomic transaction persistence (`matchPersistence.js`) | Implemented & tested |
| Lossless `BallArchive` gzip compression, snapshot replay & batched iterator (`ballArchive.js`) | Implemented & tested |
| Continuous match simulator, lease ownership & match REST APIs (`/api/matches/*`) | Implemented & tested |
| Native WebSocket server (`/ws`), race-free replay & 50-client load verification | Implemented & verified |
| Live Match Centre frontend integration (`useLiveMatch`, REST snapshot + `/ws` + reconnect/gap recovery) | Implemented & verified |
| Live Match Centre dashboard UI (`client/src/pages/MatchCentrePage.jsx`, components, dev-only mock fixtures) | Implemented & verified |
| Live scoreboard & ball-by-ball feed (REST/WebSocket wired) | Not started |
| Automated cricket simulator | Not started |
| WebSocket server (`ws`) & missed-delivery recovery | Not started |
| Predictions & leaderboard | Not started |
| Fan chat (persistent, rate-limited, AI-moderated, real-time) | Implemented & tested (mocked AI; manual live Cloudflare check pending) |
| Non-blocking AI commentary (M6a, Cloudflare Workers AI) | Implemented & verified (live `v6` passed `28/28` signatures; final `v7` caught-attribution fix verified with mocked AI) |
| Ask the Match (M6b, Cloudflare Workers AI intent + DB facts) | Implemented & tested (mocked AI; manual live Cloudflare check pending) |
| Redis Pub/Sub horizontal scaling | Not started |

## AI Usage Log

| Date | Stage | How AI Was Used | Verification & Notes |
| --- | --- | --- | --- |
| 2026-12-21 | Task 1: Project Initialization | Assisted with scaffolding the npm workspace structure, Express backend foundation, React + Vite + Tailwind landing page, Vite proxy config, Vitest/Supertest health check test, `.gitignore`, and initial documentation. | All code reviewed and verified locally via automated tests, production build, and live dev/prod health checks. |
| 2026-12-21 | Security Audit & Upgrades | Investigated `npm audit` findings and, after approval, upgraded `mongoose` (`^9.13.6`) and `vitest` (`^5.1.2`) without `--force`. | Verified `npm audit --omit=dev` shows 0 vulnerabilities; `npm test`, `npm run build`, and servers passed. |
| 2026-12-21 | Task 2: MongoDB Atlas Integration | Hardened `server/src/config/db.js` (explicit `krikbuzz_live` database name, reuse check, lifecycle listeners, sanitized error logs, ping check, required in production) and graceful shutdown handling in `server/src/server.js`. | Verified live Atlas connection, ping (`{"ok":true,"dbName":"krikbuzz_live"}`), 0 dummy collections created, production missing-URI failure, dev fallback warning, `SIGTERM` graceful shutdown, `npm test`, and `npm run build`. |
| 2026-12-21 | Task 3: Backend Authentication & RBAC | Implemented `User` model, input validation, HS256 JWT helpers, `authenticate`/`requireRole` middleware, auth controller/routes (`signup`, `login`, `me`), duplicate-key/validation error handling, `createAdmin.js` CLI script, and isolated `mongodb-memory-server` test suite. | Verified via Vitest + Supertest auth/RBAC tests, health tests, `npm run build`, `npm audit --omit=dev`, and Atlas startup check (no admin created automatically and real Atlas untouched by tests). |
| 2026-12-21 | Task 4: Frontend Authentication & Design System | Implemented the dark sports design system, original inline SVG cricket logo, responsive `Navbar`, `FormInput`, `GuestRoute`, extended Fetch `api.js`, `AuthContext`/`useAuth` (`sessionStorage` token with 401 vs network error separation), and `/`, `/login`, `/signup` pages. | Verified via `npm run build`, existing backend `npm test` suite, mocked API/validation checks, and headless browser E2E checks across `360px`, `768px`, and `1440px` viewports (no Atlas accounts created). |
| 2026-12-21 | Task 5: Production Deployment Readiness | Moved `cross-env` from root `devDependencies` to `dependencies`, added `validateProductionEnv()` enforcing `MONGODB_URI` and `JWT_SECRET` before connecting/listening in production, bound the HTTP server to `0.0.0.0` in production while preserving dev binding, ignored `.deployinn.json` in `.gitignore`, and documented generic production build/startup steps in `README.md`. | Verified via `npm test`, `npm run build`, `npm audit --omit=dev`, production startup checks (`/api/health`, `/`, `/login`, `/signup`, custom `PORT`, CORS headers, bundle URL check), and missing-secret startup abort checks. |
| 2026-12-21 | Task 5.1: Docker Deployment Compatibility | Added a root multi-stage `Dockerfile` (`node:24-bookworm-slim`) and `.dockerignore` that copy all workspace manifests (`package.json`, `package-lock.json`, `client/package.json`, `server/package.json`) before `npm ci`, skip `mongodb-memory-server` postinstall downloads, run `npm ci --omit=dev` in the final stage, verify `bcrypt`/`cross-env`/`client/dist/index.html`, run as non-root `node` user, and exclude all `.env*` files. Updated `README.md` and `ARCHITECTURE.md`. | Verified via `docker build --progress=plain -t krikbuzz-live-test .` (`445MB`, Node `v24.24.0`, non-root `node` `1000:1000`, `client/dist/index.html` present, 0 `.env*` files, `bcrypt` hash/compare ok, `cross-env`/`express`/`mongoose` present, `mongodb-memory-server`/`vite` excluded, dynamic `PORT=9123`, missing-secret abort), `npm test` (13/13), `npm run build`, and `npm audit --omit=dev` (0 vulnerabilities). |
| 2026-12-22 | Task 6: Cricket Scoring Engine | Implemented the pure, deterministic, non-mutating T5 cricket scoring engine under `server/src/services/cricket/` (`constants.js`, `matchConfig.js`, `calculations.js`, `validators.js`, `scoringEngine.js`, `index.js`) with Mumbai Mavericks (`MUM`) and Delhi Strikers (`DEL`) squads, 5-bowler rotations, full delivery/free-hit/wicket/over/innings/result rules, preserved transition metadata, and bounded over state. Added Vitest unit tests in `server/tests/scoringEngine.test.js` and updated `README.md` and `ARCHITECTURE.md`. | Verified via `npm test` (3 files, 32 tests passed — 19 scoring engine, 2 health, 11 auth/RBAC) and `npm run build`. |
| 2026-12-22 | Task 7: Persistent Match & Delivery Models | Added `Match` and `Ball` Mongoose models (`server/src/models/Match.js`, `server/src/models/Ball.js`) with non-redundant unique/compound indexes and `server/src/services/matchPersistence.js` (`getOrCreateDemoMatch`, `getCurrentMatch`, `persistDelivery`, `getBallsSince`, `startNextCycle`) using MongoDB transactions and optimistic `{ _id, cycleId, lastSeq }` concurrency guards. Added completed-innings rate regression test in `scoringEngine.test.js` and `MongoMemoryReplSet` integration tests in `server/tests/matchPersistence.test.js`. Updated `README.md` and `ARCHITECTURE.md`. | Verified via `npm test` (4 files, 43 tests passed — 20 scoring engine, 10 persistence/transaction, 2 health, 11 auth/RBAC), `npm run build` (`6.62s`), and `npm audit --omit=dev` (0 vulnerabilities). |
| 2026-12-22 | Task 8: Frontend Match Centre Dashboard UI | Replaced the temporary landing page with the responsive Krikbuzz Live Match Centre (`MatchCentrePage`, upgraded `layout/Navbar` with profile dropdown, `MatchScoreboard`, `CurrentOver`, `MatchTabs`, `BattingTable`, `BowlingTable`, `Scorecard`, `CommentaryFeed`, `PredictionCard`, `Leaderboard`, `AskMatch`, `FanChat`, `LoadingSkeleton`, `EmptyState`, `ErrorState`). Generated mathematically consistent dev-only fixtures in `client/src/mocks/matchData.js` from the real scoring engine and gated them behind `import.meta.env.DEV` so production builds exclude mock scores. Updated `README.md` and `ARCHITECTURE.md`. | Verified via `npm test` (4 files, 43 tests passed), `npm run build` (`11.14s`, 0 mock strings in `client/dist/assets/*.js`), and headless Chrome checks across `360px`, `390px`, `768px`, and `1440px` (0 horizontal overflow, 0 duplicate IDs, 0 console/page errors, working tabs/filters/Ask AI/fixtures/auth dropdown/guest & authenticated states/auth routes/production empty shell). |
| 2026-12-22 | Task 8.1: Match Centre UI Refinements | Added desktop-only bounded scrolling (`lg:max-h-[540px]`) with pinned filters on `CommentaryFeed`, added `StickyScoreBar` (shown via `IntersectionObserver` flush below the `61px` navbar with zero layout jump), added compact `ActivePlayersBar` (striker with bat icon, non-striker, current bowler, empty/completed states), and improved `CRR`/`Target`/`RRR`/`Need` pill visibility and secondary text contrast (`#A3B1C6` / `#CBD5E1`). | Verified via `npm test` (4 files, 43 tests passed), `npm run build` (`10.54s`, 0 mock strings in `client/dist/assets/*.js`), and headless Chrome across `360px`, `390px`, `768px`, `1440px` (`navBottom=stickyTop=61`, sticky hidden at top/visible on scroll, desktop feed scrolling with pinned filters, mobile `overflow-y: visible`, all fixtures, keyboard focus, authenticated prediction selection/locking/exact/near states, 0 console/page errors). |
| 2026-12-22 | Task 8.3: Lossless Ball-History Archive Optimisation | Implemented `BallArchive` model (`gzip-json-v1`), async `node:zlib` compression/verification service (`server/src/services/ballArchive.js`), bounded atomic archival keeping current + previous cycles hot, snapshot-isolated `getBallsSince()`, memory-efficient `iterateBallsSince()` async generator, and hot-or-archive `attachBallCommentary()`. Added `MongoMemoryReplSet` tests in `server/tests/ballArchive.test.js`. Fixed two real MongoDB Driver 7 / Mongoose 9 catches (sequential reads inside replica-set transactions and BSON `Binary` payload validation). | Verified via `npm test` (5 files, 52 tests passed — 20 scoring engine, 10 persistence, 9 archive/replay/recovery, 2 health, 11 auth/RBAC), `npm run build` (`10.16s`), `npm audit --omit=dev` (0 vulnerabilities), and 10-cycle compression benchmark (`56.5–106.2 MiB` projected 41-day total). |
| 2026-12-22 | Task 9: Continuous Match Simulator & Match REST APIs | Added validated `SIMULATOR_ENABLED` / `SIMULATOR_INTERVAL_MS` config, `SimulatorLease` model & fencing-token lease service (`simulatorLease.js`), weighted RNG-injectable `deliveryGenerator.js`, drift-aware `MatchSimulator` (`matchSimulator.js`) with non-blocking background archival and post-commit events, `matchSerializers.js`, `matchController.js`, `matchRoutes.js` (`GET /api/matches`, `GET /api/matches/:id`, streaming `GET /api/matches/:id/balls?since=<seq>`, admin-only `POST /api/matches/:id/simulate`), graceful server integration, and `simulatorAndMatchApi.test.js`. Fixed Node 24 disconnect detection (`res.on('close')` with `!res.writableEnded`). | Verified via `npm test` (6 files, 60 tests passed — 20 scoring engine, 10 persistence, 9 archive, 8 simulator/API, 2 health, 11 auth/RBAC), 30s live `MongoMemoryReplSet` check (`13` contiguous balls, min `2474ms` / avg `2499ms` / max `2524ms`, `0` intervals > 3s), `npm run build` (`7.43s`), and `npm audit --omit=dev` (0 vulnerabilities). |
| 2026-12-22 | Task 9.1: Remaining Legal Balls Bug Fix | Fixed `remainingLegalBalls` in `scoringEngine.js` so it updates for both innings (`0` once completed via overs exhausted, all-out, or early chase; never negative) instead of only during innings 2. Updated stale `remainingLegalBalls` values in `client/src/mocks/matchData.js` and added deterministic regression tests in `scoringEngine.test.js` and `simulatorAndMatchApi.test.js`. | Verified via `npm test` (6 files, 61 tests passed), `npm run build` (`10.33s`), and `MongoMemoryReplSet` API checks (`10` legal → `20` remaining, `11` legal → `19` remaining). |
| 2026-12-22 | Task 10: WebSocket Infrastructure | Installed `ws` in `server` workspace, updated Helmet CSP (`connect-src 'self' ws: wss:`), created `server/src/websocket/messages.js` and `server/src/websocket/wsServer.js` (exact `/ws?matchId=...&since=<seq>`, `type: "ball"` contract, single-serialization fan-out, race-free register→boundary→replay→buffer→gap-recovery→live handoff, heartbeat, slow-client `1013` isolation, graceful `1001` shutdown, extensible `broadcastToMatch()`), wired into `server.js`, added `websocket.test.js` and reusable `verifyWebSocketLoad.js`. | Verified via `npm test` (7 files, 67 tests passed), `npm run build` (`9.68s`), `npm audit --omit=dev` (0 vulnerabilities), and 50-client local load test (`1,000/1,000` msgs, avg live latency `2.97ms`, max `13.92ms`, `0` >1000ms, `10/10` reconnect replay `100%`, `0` missing/duplicate/out-of-order). |
| 2026-12-22 | Task 11: Live Frontend Integration | Extended live WebSocket `ball` and `cycle_started` messages with authoritative `matchState` (never sent on historical replays). Added `fetchMatchSnapshot`, `fetchMatchBallsSince`, `buildMatchWebSocketUrl` (`api.js`), factual `formatBallCommentary` (`matchHelpers.js`), reusable `useLiveMatch` hook (StrictMode-safe single WS, exponential backoff + jitter, `online`/`offline`/`visibilitychange` recovery, sequence dedup, gap backfill, bounded 200-ball buffer, cycle reset), live/reconnecting/offline badges in `MatchScoreboard` & `StickyScoreBar`, scroll-safe `"Jump to latest"` in `CommentaryFeed`, honest coming-soon states for Predictions/AI/Chat/Leaderboard, and real-backend default in `MatchCentrePage` (mock fixtures gated behind dev `?preview=mock`). | Verified via `npm test` (7 files, 67 tests passed), `npm run build` (`6.82s`, 0 mock scores in `client/dist`), `npm audit --omit=dev` (0 vulnerabilities), and real headless Chrome E2E against `MongoMemoryReplSet` + `MatchSimulator` + `/ws` (2 synced tabs, 21+ consecutive balls, `15.5s` offline gap with `18` missed balls caught up cleanly across innings transition, live sticky bar, commentary filter, `0` overflow at `360/390/768`, `0` console/page errors). |
| 2026-12-22 | Task 11.1A: Visual Foundation & Upper Match Centre Redesign | Centralized dark navy/emerald design tokens (`client/src/index.css`), bundled `@fontsource-variable/inter` locally, redesigned `Logo`, `Navbar` (`56px`/`64px`, outside-click/Escape/scroll-lock mobile menu), unified `MatchScoreboard` (subtle SVG stadium/floodlights/pitch, mutually exclusive `LIVE`/`COMPLETED`, responsive desktop two-team + mobile two-row layout, inline `CRR`/`Target`/`RRR`, clamped progress bar), compact `CurrentOver` (no repetitive `"Ball"` labels, auto-scroll on overflow, dashed remaining slots), unified `ActivePlayersBar` (3-column `lg:` strip / compact rows below `lg:` to avoid tablet truncation), and `StickyScoreBar` (`top-[57px] md:top-[65px]`). | Visually verified in headless Chrome across `360×800`, `375×667`, `390×844`, `768×1024`, `1366×768`, `1440×900`, `1920×1080` (`0` horizontal overflow, `0` truncated team names, `CurrentOver` visible in `375×667` fold at `426–506px`, mobile menu open/scroll-lock/Escape/outside-click passed, scrolled sticky bar aligned at `65px`, `1st Inn`/`Completed`/`Offline` checks passed, `0` console/page errors). Fixed tablet `ActivePlayersBar` truncation, tablet team-name wrapping, and small-mobile `CurrentOver` slot clipping. `npm test` (7 files, 67/67 passed) and `npm run build` (`10.67s`, Inter `.woff2` bundled locally). |
| 2026-12-22 | Task 11.1B: Lower Dashboard Redesign | Replaced stacked sidebar cards and full-width pill tabs with a single-mounted-tree responsive layout (`useIsDesktop`): desktop `65fr / 35fr` grid (`24px` gap) with unified underline-tabbed `Commentary` / `Scorecard` surface (no redundant heading, restrained cyan/violet/red highlights for 4/6/W, clean over summaries, refined team-accented Batting/Bowling tables with distinct Extras & Total rows), compact `PredictionCard` (honest disabled live state with no backend jargon, `Ranks` trophy shortcut), shared `EngagementPanel` (`Fan Chat` / `Ask AI` underline tabs with emerald/violet accents, `"Sample AI"` removed in live mode), and accessible `LeaderboardModal` drawer wired to both `Navbar` and `PredictionCard` (Escape/outside-click/scroll-lock/focus trap & restore). | Verified in headless Chrome across all 7 viewports (`360–1920px`: `0` overflow, `0` duplicate DOM IDs, all 5 mobile tabs overflow-free at `360px`), interactive filters (`12` boundaries, `6` wickets, `57` all), Scorecard innings switching, Ask AI suggestion chips, Leaderboard modal focus/Escape/restore, and an isolated production build served by `MongoMemoryReplSet` + `MatchSimulator` + `/ws` (live commentary grew `14→16`, `noSampleAi: true`, `noBackendJargon: true`, `lbEmpty: true`, `0` console/page errors). Fixed `360px` Scorecard innings-tab wrapping and Batting/Bowling table clipping. `npm test` (7 files, 67/67 passed) and `npm run build` (`5.00s`). |
| 2026-12-22 | Task 11.1C: Mobile Bottom Navigation & Dedicated Screens | Added fixed `MobileBottomNav.jsx` (`Live`, `Scorecard`, `Predict`, `Chat`, `Ask AI`; `64px` + `env(safe-area-inset-bottom)`, equal-width `>=44px` targets, emerald active indicator, `<1024px` only, absent on desktop/`/login`/`/signup`). Synced active destination with `?tab=` via `useSearchParams` (browser Back supported without remounting `useLiveMatch`). Split mobile into dedicated screens: `Live` (scoreboard + current over + active players + commentary, no redundant tabs), `Scorecard` (sticky compact score summary + heading + preserved innings selection), `Predict` (compact summary + prominent `View Leaderboard` bottom sheet trigger + no repeated copy), `Chat` and `Ask AI` (`100dvh` full-screen flex layout keeping composer pinned above bottom nav and virtual keyboard). Updated z-index stacking so `Navbar` mobile menu and `LeaderboardModal` overlays sit above `MobileBottomNav`. | Visually verified in headless Chrome across `320×568`, `360×800`, `375×667`, `390×844`, `412×915`, `768×1024`, `1024×768`, `1440×900` (`0` overflow, `0` nav clipping, `0` duplicate IDs, bottom nav hidden on `>=1024px` & `/login`, `CurrentOver` in `375×667` fold at `502px`, Scorecard innings persisted across tab switches, Leaderboard sheet above bottom nav w/ scroll lock & Escape). Live isolated backend check (`MongoMemoryReplSet` `8.0.15` + `MatchSimulator` `900ms` + `/ws`, 7 tab switches): `wsCreatedCount: 1`, `snapshotFetchCount: 1`, deliveries grew `23→31` during switches, `0` console/page errors. `npm test` (67/67 passed), `npm run build` (`11.86s`), `npm audit --omit=dev` (`0` vulnerabilities). |
| 2026-12-22 | Task 11.2: Live Match Animations & Final UI Polish | Added GPU-composited CSS keyframes (`kb-score-pop`, `kb-ball-in`, `kb-event-pill`, `kb-commentary-in`) with full `prefers-reduced-motion: reduce` overrides (`client/src/index.css`). Extended `useLiveMatch` with authoritative `liveEvent` classification (`four`, `six`, `wicket`, `free_hit`, `score`, `dot`) emitted strictly on live WS broadcasts containing `matchState` — never on initial snapshot, historical replay, reconnect catch-up, or cycle resets. Wired single-shot `activeLiveEvent` (`1900ms` auto-clear, `lastAnimatedSeqRef`, cleared on mobile tab exit/cycle reset, `mountedAtRef` guard against remount replays) into `MatchScoreboard` (zero-shift inline top-row badge + restrained border tint + score pop), `CurrentOver` (newest ball pop + `FREE HIT` pill), and `CommentaryFeed` (subtle entrance only when at top). Tightened `formatBallCommentary` to remove repeated bowler/batter names while staying strictly factual. Added subtle press feedback to `MobileBottomNav`. | Verified in headless Chrome against isolated `MongoMemoryReplSet` `8.0.15` + production Express (`client/dist`) + `/ws` with deterministic `persistDelivery` + `wsGateway.broadcastBall`: `INITIAL_SNAPSHOT` (`0` animations), `EVENT_FOUR` (`heightShift: 0`, `kb-ball-in`), `EVENT_SIX` (`heightShift: 0`), `EVENT_FREE_HIT` (`heightShift: 0`), `EVENT_WICKET` (`heightShift: 0`, over rollover handled cleanly), `REDUCED_MOTION` (`none` on all 3), `NO_REPLAY_TAB_SWITCH` (`wsCreatedCount: 1`, `0` replayed animations), and all 7 viewports (`320–1440px`: `0` overflow, `0` scoreboard shift, `0` console/page errors). `npm test` (67/67 passed), `npm run build` (`11.34s`), `npm audit --omit=dev` (`0` vulnerabilities). |
| 2026-12-22 | Tasks 12.3 & 12.4: Production WebSocket Verification & Documentation | Verified live production deployment at `https://krikbuzz-live-2.deployinn.com` (read-only: REST health/matches/snapshot, `verifyWebSocketLoad.js` 1-client WSS smoke test, and 50-client simultaneous WSS + 10-client disconnect/reconnect replay initialized from live `lastSeq`). Converted the temporary verification harness into reusable `server/src/scripts/verifyProductionWebSocket.js` and documented actual production results, delivery intervals, fan-out spread, and cross-clock limitations in `README.md` and `ARCHITECTURE.md`. | Production (`2026-12-22`): `50/50` connected (`0` failures), `1,050/1,050` messages (`0` missing/duplicate/out-of-order), `10/10` reconnect replay (`0` missing/duplicate/out-of-order), `60/60` sockets closed, intervals avg `2553.53 ms` / max `3743.88 ms` (`1/20 > 3000 ms`), fan-out spread avg `393.95 ms` / P95 `1702.01 ms` / max `3072.08 ms`. No unsupported server-side latency claims made. Task 12.4 checks: `npm test` and `npm run build` re-run after adding the reusable script. |
| 2026-12-22 | Task 13.1: Prediction Model, Validation & Scoring Utilities | Added `server/src/models/Prediction.js` (`matchId`, `cycleId`, `userId`, `innings`, `over`, `bucket`, `status`, `actualRuns`, `actualBucket`, `points`, `settledAt`, timestamps, lifecycle `pre('validate')` consistency checks, unique `{ matchId, cycleId, innings, over, userId }` index, settlement index, and covered leaderboard index), pure scoring utilities (`server/src/services/predictions/predictionScoring.js`: `getBucketForRuns`, `calculatePredictionPoints`), reusable payload validator (`server/src/services/predictions/predictionValidation.js`: `validatePredictionInput` stripping client-supplied identity/cycle/scoring fields), and isolated `MongoMemoryReplSet` tests (`server/tests/prediction.test.js`). Documented in `ARCHITECTURE.md`. | Verified via `npm test` (8 files, 78/78 tests passed — 11 new prediction tests covering all 9 scoring combinations, bucket boundaries, invalid inputs, concurrent duplicate `11000` rejection, multi-user/innings/over/cycle inserts, and state consistency), `npm run build` (`2.52s`), and `npm audit --omit=dev` (0 vulnerabilities). |
| 2026-12-22 | Task 13.2: Prediction Submission API & Server-Side Locking | Added internal `Match.predictionGuard` counter (`Match.js`) to force a real WiredTiger write-write conflict against concurrent delivery persistence and cycle transitions. Created `server/src/services/predictions/predictionService.js` (`serializePrediction`, `getPredictionEligibility` checking `currentOverDeliveries.length > 0`, transactional `submitPrediction`, `getUserMatchPredictions`), `server/src/controllers/predictionController.js`, and routes `POST /api/matches/:id/predictions` and `GET /api/matches/:id/predictions/me` (`matchRoutes.js`, protected by `authenticate` + `requireRole('fan', 'admin')`). Added `server/tests/predictionApi.test.js` (`MongoMemoryReplSet` + Supertest). | Verified via `npm test` (9 files, 87/87 tests passed — 9 new API tests covering `201`/`400`/`401`/`403`/`404`/`409`, wide/no-ball/legal locking, past/future/final-over rejection, innings transition, cycle isolation, concurrent duplicate bursts, simultaneous delivery-vs-prediction race, user-isolated `/predictions/me`, and spoofed fields), `npm run build` (`2.53s`), and `npm audit --omit=dev` (0 vulnerabilities). |
| 2026-12-22 | Task 13.3: Automatic Prediction Scoring & Settlement | Created `server/src/services/predictions/predictionSettlement.js` (`settleOverPredictions` using 3 idempotent bucket `updateMany` queries filtered by `status: 'pending'`, `voidUnstartedOvers`, `settlePredictionsForDelivery` settling partial overs on early chase/all-out and voiding never-started overs, and `recoverPendingPredictions` spanning hot `Ball` and archived `BallArchive`). Wired post-broadcast non-blocking settlement into `MatchSimulator`, post-emit settlement into admin `POST /api/matches/:id/simulate`, and startup recovery into `server.js`. Refined `getPredictionEligibility()` to allow `innings 2, over 1` predictions once the final over of innings 1 starts. Added `server/tests/predictionSettlement.test.js` and updated `predictionApi.test.js`. | Verified via `npm test` (10 files, 96/96 tests passed — 9 new settlement tests covering exact/adjacent/miss, extras affecting bucket, continuous simulator settlement, partial-over early chase & all-out, never-started voiding, concurrent idempotency, restart recovery across cycles, admin simulate settlement, and retry after transient failure), `npm run build` (`11.64s`), and `npm audit --omit=dev` (0 vulnerabilities). |
| 2026-12-22 | Task 13.4: Live Prediction Frontend Integration | Exposed `token` cleanly from `AuthContext`, added `fetchMyPredictions` & `submitMatchPrediction` (`client/src/services/api.js`), created shared `client/src/hooks/usePredictions.js` (refreshing strictly on over-start/over-end/innings/status/cycle/reconnect transitions — never every ball — with bounded `[600ms, 1500ms, 3000ms]` settlement retries, synchronous double-submit guard, `409` reconciliation, AbortController/stale-response protection, and logout/cycle resets), wired real live mode into `PredictionCard.jsx` (removing coming-soon messaging, showing locked bucket without change control, distinct `+10`/`+3`/`0`/`VOID` server-awarded results alongside next eligible over, preserving guest CTA & dev `?preview=mock`), and mounted once in `MatchCentrePage.jsx`. | Verified in headless Chrome against isolated `MongoMemoryReplSet` `8.0.15` + production Express (`client/dist`) + `/ws`: guest view (`noComingSoon: true`, login CTA), real signup/login, prediction lock (`Locked · 6-10 runs`), reload persistence, mid-over request gating (`midOverPredMeRequests: 1` across 5 balls), delayed `400ms` async settlement picked up via bounded retry (`+10 pts`, `Actual: 8 runs (6-10)` alongside `Innings 1 · Over 2`), `360/390/768/1440px` (`0` overflow), single WS across mobile tabs, completed-match & cycle reset clearing old results, `0` console/page errors. `npm test` (10 files, 96/96 passed), `npm run build` (`12.22s`), `npm audit --omit=dev` (`0` vulnerabilities). |
| 2026-12-22 | Task 14: Live Leaderboard & Settlement Notifications | Added `server/src/services/predictions/leaderboardService.js` (MongoDB aggregation across all match cycles excluding `pending`/`void`, safe `$lookup` projecting only `name`, deterministic tie-breaking `totalPoints desc → correctCount desc → predictionCount asc → name asc → userId asc`, monotonic `version`), public `GET /api/matches/:id/leaderboard` (`predictionController.js`, `matchRoutes.js`), post-settlement event hook `onPredictionsSettled()` (`predictionSettlement.js`, emitted only when state changed), and WebSocket room broadcasts `predictions_settled` (lightweight, no private fields) and `leaderboard_update` (computed once per batch with stale-generation guard) in `wsServer.js`. Frontend: added `fetchMatchLeaderboard` (`api.js`), `useLeaderboard.js`, WS event handling in `useLiveMatch.js` & `usePredictions.js`, and loading/error/retry/stats/`(You)` states in `Leaderboard.jsx` & `LeaderboardModal.jsx`. Added `server/tests/leaderboardAndNotifications.test.js`. | Verified via `npm test` (11 files, 101/101 tests passed), `npm run build` (`13.62s`), `npm audit --omit=dev` (`0` vulnerabilities), and isolated full-stack Chrome E2E (`MongoMemoryReplSet` `8.0.15` + prod `client/dist` + `/ws`): guest empty state, live push into already-open desktop drawer (`1 Riya Live (You) 10 pts`, `2 Aarav Live 3 pts`), live `+10 pts` prediction result update without refresh, `375px` bottom sheet (`0` overflow, single WS across tabs), `0` console/page errors. |
| 2026-12-22 | Task 15.1: Persistent Fan Chat Foundation | Created `server/src/models/ChatMessage.js` (`matchId`, `userId`, `text` max `300` chars, `createdAt`, compound `{ matchId: 1, createdAt: -1, _id: -1 }` index, no TTL), `server/src/services/chat/chatValidation.js` (strict non-empty trimmed string up to `300` chars, strips protected fields), `server/src/services/chat/chatService.js` (`createChatMessage` with authoritative identity/timestamp, single-aggregation `getRecentChatMessages` returning latest `50` messages in chronological order with safe sender names only), and isolated `MongoMemoryReplSet` tests (`server/tests/chat.test.js`). Documented in `ARCHITECTURE.md`. | Verified via `npm test` (12 files, 108/108 tests passed — 7 new chat tests covering index/no-TTL, validation limits, protected field stripping, match isolation, latest-50 chronological ordering with equal-timestamp `_id` ties, private-field exclusion, and deleted-user fallback), `npm run build` (`11.18s`), and `npm audit --omit=dev` (`0` vulnerabilities). |
| 2026-12-22 | Task 15.2: Chat REST API & Rate Limiting | Added `server/src/services/chat/chatRateLimiter.js` (synchronous in-memory rolling `5` messages / `10s` per-user window with exact `Retry-After`, burst protection, and bounded `10,000`-key LRU eviction; Redis-swappable `consume(key)` interface), `server/src/controllers/chatController.js` implementing the pipeline `Auth → Validation → Match check → Rate limit → [Task 15.3 HTTP 422 moderation seam] → Persistence → [Task 15.4 WS seam]`, and routes `GET /api/matches/:id/chat` (public) & `POST /api/matches/:id/chat` (authenticated) in `matchRoutes.js`. Added `verifyMatchExists` option to `chatService.createChatMessage()` and `server/tests/chatApi.test.js`. | Verified via `npm test` (13 files, 114/114 tests passed — 6 new chat API & limiter tests covering `201`/`200`/`400`/`401`/`404`/`429`, deterministic clock rolling-window expiry, LRU memory cap, `Retry-After` header, non-persistence of rejected messages, independent user quotas, and 10-way concurrent burst returning exact `5 × 201` + `5 × 429`), `npm run build` (`14.29s`), and `npm audit --omit=dev` (`0` vulnerabilities). |
| 2026-12-22 | Tasks 15.3 & 15.4: AI Moderation, Real-Time Chat & Frontend Integration | Added shared Cloudflare Workers AI native-`fetch` client (`server/src/services/ai/cloudflareClient.js`, optional env vars in `env.js` & empty placeholders in `server/.env.example`), prompt-injection-resistant `chatModeration.js` (English/Hindi/Hinglish, strict `ALLOW`/`BLOCK`, fail-closed `503`), manual `server/src/scripts/verifyCloudflareAI.js` (syntax-checked only, never executed by agent), post-persistence `onChatMessageCreated()` hook (`chatService.js`) wired to `wsServer.js` `chat_message` match-room broadcasts, `Retry-After` parsing + chat API helpers (`client/src/services/api.js`), `chat_message` handling (`useLiveMatch.js`), `useChat.js`, updated `FanChat.jsx`/`EngagementPanel.jsx`/`MatchCentrePage.jsx`, and `server/tests/chatModerationAndRealtime.test.js` (updated `chatApi.test.js` with mocked AI). | Mocked-AI automated checks passed: `node --check verifyCloudflareAI.js`, `npm test` (14 files, 125/125 passed), `npm run build` (`11.80s`), `npm audit --omit=dev` (`0` vulnerabilities), and isolated headless Chrome E2E (`MongoMemoryReplSet` `8.0.15` + prod `client/dist` + `/ws`: guest read-only, real-time A↔B↔Guest sync, reload persistence, `422` rejection preserving draft without leaking to B, `429` live countdown disabling send, offline/reconnect recovery, `0` overflow at `360/390/768/1440px`, single WS across mobile tabs `3→3`, `0` console/page errors). Real Cloudflare API verification remains for manual user execution via `node server/src/scripts/verifyCloudflareAI.js`. |
| 2026-12-22 | Task 16: Non-Blocking AI Commentary (M6a) | Added `CommentaryJob` model (bounded recovery, deleted on completion, no historical backfill), `onlyIfEmpty` support in `attachBallCommentary()` (`ballArchive.js`), compact grounded `commentaryService.js` (`@cf/ibm-granite/granite-4.0-h-micro`, `max_tokens: 20`, neuron/daily projection helpers, strict anti-hallucination/consistency/numeric validator), non-blocking `CommentaryWorker` (`commentaryWorker.js`: explicit `start()`, synchronous dedup, bounded concurrency/queue/retries/backoff, graceful shutdown), env placeholders (`server/.env.example`, `env.js`), fire-and-forget scheduling in `matchSimulator.js` & `matchController.js`, startup/shutdown wiring in `server.js`, exact WS `commentary` broadcast (`wsServer.js`), `useLiveMatch.js` commentary patching (no `lastSeq`/`liveEvent` side effects), subtle `AI` pill in `CommentaryFeed.jsx`, manual `verifyAICommentary.js` (syntax-checked only), and `server/tests/aiCommentary.test.js`. Fixed two real catches found during testing: synchronous `schedulingKeys` dedup before DB upsert, and explicit `started` gate preventing worker activity when `app.js` is imported in tests. | Mocked-AI checks passed: `node --check verifyAICommentary.js`, `npm test` (15 files, 135/135 passed — 0 stray worker warnings), `npm run build` (`2.59s`), `npm audit --omit=dev` (`0` vulnerabilities), and isolated headless Chrome E2E (`aiBadgeBefore: false`, `staleIgnored: true`, `aiBadgeAfter: true`, `singleRowNoDup: true`, reload persistence, `0` overflow at `360/1440px`, `0` console/page errors). Real provider token counts and commentary quality remain for manual execution via `node server/src/scripts/verifyAICommentary.js`. |
| 2026-12-22 | Task 16.1: AI Commentary Grounding & Budget Fix | Removed cumulative score, wickets, overs, and stats from `buildCompactBallFact()` so only the current delivery event is sent to the LLM. Tightened `COMMENTARY_SYSTEM_PROMPT` (`~21` tokens), lowered `temperature` to `0.1`, reduced `COMMENTARY_MAX_TOKENS` to `16`, and strengthened `validateCommentaryLine()` to reject all scoreboard/overs claims, decimals, speed/physical descriptors, contradictory zero-run claims, ungrounded digit and written numbers, wrong/missing dismissal types, missing free-hit/outcome mentions, and all 6 real bad Cloudflare outputs observed in live verification. Updated `projectDailyCommentaryUsage()` and `verifyAICommentary.js` to calculate projections from unrounded token totals including retry overhead. | Mocked-AI checks passed: `node --check`, `npm test` (15 files, 136/136 passed), `npm run build`, `npm audit --omit=dev` (`0` vulnerabilities). Fresh live Cloudflare token usage and rejection rate require manual execution of `node server/src/scripts/verifyAICommentary.js`. |
| 2026-12-22 | Task 16.2: Natural Commentary Prompt & Targeted Retry Refinement | Using real Cloudflare run metrics (`9/12` valid, `44.5` in / `4.33` out tokens, `~4,866` neurons/day), updated `COMMENTARY_SYSTEM_PROMPT` to request lively paraphrased 4–8 word commentary (`max_tokens: 20`, `temperature: 0.3`), clarified `buildCompactBallFact()` for boundaries/dismissals/no-balls/free hits, allowed `catch` alongside `caught` for caught wickets, rejected bare label echoes (`COMMENTARY_MIN_WORDS = 3` + `verbatim_echo`), added `buildCorrectiveInstruction()` + `generateBallCommentaryWithRetry()` (wired into `commentaryWorker.js` via `lastErrorReason` and `verifyAICommentary.js`), and updated `projectDailyCommentaryUsage()` to incorporate actual retry call tokens directly via `deliveryCount`. | Mocked-AI checks passed: `node --check`, `npm test` (15 files, 137/137 passed — all 6 hallucination regressions preserved, 12 natural examples accepted, bare echoes rejected, targeted corrective retry verified), `npm run build` (`3.87s`). Live Cloudflare naturalness, first-attempt vs. final acceptance, and actual retry neuron total remain for manual execution via `node server/src/scripts/verifyAICommentary.js`. |
| 2026-12-22 | Task 16.3: Semantic Commentary Caching (M6a) | Replaced per-ball LLM spending (`~9,342` projected neurons/day in live run) with persistent versioned semantic caching: added `CommentaryCache` model (`server/src/models/CommentaryCache.js`, unique `{ signature, version }`), canonical signature builder (`buildCommentarySignature()` in `commentaryService.js`), `COMMENTARY_CACHE_VERSION = 'v2'`, strengthened validator rejecting all 3 new live errors (`"Four boundaries, four runs scored!"`, `"Scampering 6 runs."`, `"Batter dismissed by bowled."`), `CommentaryCacheService` (`commentaryCache.js` with MongoDB & isolated memory stores, `3`-variation lazy background fill, concurrent-miss dedup, repeat-avoiding rotation, bounded `maxFillAttempts` + backoff, full hit/miss/token metrics), wired default `commentaryWorker` singleton to cache (preserving custom `generator` injection), updated `verifyAICommentary.js` (isolated in-memory cache across 22 signatures + steady-state replay), and added `server/tests/commentaryCache.test.js`. | Mocked-AI checks passed: `node --check` on all AI modules/script, `npm test` (16 files, 143/143 passed), `npm run build` (`4.08s`). Actual initial cache warm-up cost and live variation quality require manual execution of `node server/src/scripts/verifyAICommentary.js`. |
| 2026-12-22 | Task 16.4: Dot-Ball Fix, Grounding Hardening & Full 28-Signature Coverage | Fixed root cause of dot-ball rejections (`scored` removed from dot forbidden word list so `"A dot ball, no runs scored."` passes), added harmless role-prefix stripping (`"Cricket commentator:"`), rejected `"Double/Triple free hit"`, invalid multi-run extras (`"No-ball, 1 run, 4 runs extras."`), and `"Wide delivery, free hit awarded"`, required free-hit-continues phrasing on wides during a free hit, clarified `buildCompactBallFact()` for no-balls/free-hit wides, bumped `COMMENTARY_CACHE_VERSION = 'v3'` to invalidate `v2`, expanded `verifyAICommentary.js` to all **28** reachable signatures (including 6 free-hit `no_ball` variants) with full replay miss tracking and honest `steadyStateZeroCostGuaranteed` flag, and added regression tests in `commentaryCache.test.js`. | Mocked-AI checks passed: `node --check`, `npm test` (16 files, 145/145 passed), `npm run build` (`3.95s`). Live `v3` warm-up across all 28 signatures remains for manual execution via `node server/src/scripts/verifyAICommentary.js`. |
| 2026-12-22 | Task 16.5: Constrained AI-Assisted Composition (M6a) | Replaced error-prone 28-way full-sentence generation (`78/153` rejected in live run) with constrained AI-assisted composition: Cloudflare Granite generates short validated reaction phrases (`3–5` words, zero numbers/rules/player counts) cached under **11 reusable base keys** (`getCommentaryBaseKey()`, `validateBasePhrase()`, `generateBasePhrase()`) shared across standard and free-hit deliveries, while `composeBallCommentary()` deterministically inserts authoritative numbers, extras, dismissal modes, and free-hit rules for all **28** reachable signatures. Added invented player-count guard (`"3 batsmen score"`), bumped `COMMENTARY_CACHE_VERSION = 'v4'`, added deferred recovery cooldown (`5m`) so transient timeouts never permanently abandon uncovered signatures, and updated `verifyAICommentary.js` to warm the 11 base keys and verify factual correctness across all 28 composed signatures. | Mocked-AI checks passed: `node --check`, `npm test` (16 files, 145/145 passed — including all 28 composed signature checks, `"3 batsmen score"` rejection, standard/free-hit base-key reuse, and transient timeout recovery), `npm run build` (`8.56s`). Live `v4` warm-up across the 11 base keys and 28 signatures remains for manual execution via `node server/src/scripts/verifyAICommentary.js`. |
| 2026-12-22 | Task 16.6: AI-Generated Sentence Templates (M6a) | Replaced standalone reactions (`"Stale Silence"`, `"Cricket bliss!"`) with complete AI-generated cricket sentence templates using targeted few-shot examples per base key (`BASE_KEY_SPECS`, `generateCommentaryTemplate()`, `validateCommentaryTemplate()`, `renderCommentaryTemplate()`), strict per-key placeholder allowlists (`{batter}`, `{bowler}`, `{fielder}`, `{batRuns}`, `{extraRuns}`, `{totalRuns}`), tightened `runs_4` generation/validation, rejection of match predictions/emotional fluff/no-ball causes (`overstep`, `front foot`, `waist-high`), deterministic free-hit suffixes, player-name lookup caching in `CommentaryWorker`, and `COMMENTARY_CACHE_VERSION = 'v5'`. Updated `verifyAICommentary.js` to print both templates and rendered sentences using synthetic player names across all 28 signatures. | Mocked-AI checks passed: `node --check`, `npm test` (16 files, 144/144 passed), `npm run build` (`2.31s`). Live `v5` template warm-up remains for manual execution via `node server/src/scripts/verifyAICommentary.js`. |
| 2026-12-22 | Task 16.7: Final M6(a) Attribution Fixes & Audit (`v7`) | Following live `v6` verification (`28/28` signatures, `11/11` base keys, `0` timeouts, `0` unresolved placeholders, `28/28` cache hits, `22.23` initial neurons), added narrow `runs_4` (`"{batter} hits a four for {bowler}."` → `"off"`), narrow `wicket_caught` (`"{batter} caught {fielder}!"` → `"caught by"`), `wicket_bowled` `TEMPLATE_MIN_WORDS = 3`, `no_ball_0` team-extra attribution, baseball-term/redundant-wording/malformed-`{extraRuns}` guards, reversed dismissal attribution checks, `20s` commentary timeout (preserving `8s` chat moderation timeout), `--keys` / `--debug` CLI flags in `verifyAICommentary.js`, and bumped `COMMENTARY_CACHE_VERSION = 'v7'`. Completed final M6(a) audit across all 28 signatures, persistence, non-blocking WS flow, archives, replay/cycle isolation, failure handling, and AI labeling. | Mocked-AI checks passed: `npm test` (16 files, 144/144 passed), `npm run build`, `npm audit --omit=dev` (`0` vulnerabilities). Only final `v7` cache refresh remains if upgrading an existing `v6` DB cache. |
| 2026-12-22 | Task 17: Ask the Match (M6b) | Implemented public `POST /api/matches/:id/ask` returning exact `{"answer":"..."}` (`askController.js`, `askMatchService.js`, `matchRoutes.js`). Uses Cloudflare Workers AI (`@cf/ibm-granite/granite-4.0-h-micro`) strictly for prompt-injection-isolated JSON intent/entity classification (`15` allowlisted intents + `unsupported`) with safe deterministic fallback on malformed JSON or provider failure, while computing every statistic deterministically from live MongoDB `Match` + latest `12` current-cycle `Ball` records (ties, empty states, cycle isolation, unknown-player and out-of-scope refusals). Wired live `AskMatch.jsx` (suggestion chips, loading/error states, desktop & mobile, dev preview preserved), added `askMatchQuestion` (`api.js`), manual `verifyAskMatch.js` (syntax-checked only), and `server/tests/askMatch.test.js`. | Mocked-AI checks passed: `node --check verifyAskMatch.js`, `npm test` (17 files, 149/149 passed), `npm run build` (`8.36s`), `npm audit --omit=dev` (`0` vulnerabilities). Live Cloudflare intent-parsing check remains for manual execution via `node server/src/scripts/verifyAskMatch.js`. |
| 2026-12-23 | Tasks 18.1 & 18.2: WebSocket Performance Diagnosis & Verification Methodology Fix (P0) | Diagnosed Task 12.3 production fan-out spread via isolated `MongoMemoryReplSet` 50-client benchmarks (no app code modified) identifying handshake/replay overlap in `verifyProductionWebSocket.js` and oversized `matchState` payloads (`7–13.6 KB`, `79–89%` static overhead). Implemented P0 only: refactored `server/src/scripts/verifyProductionWebSocket.js` into 7 distinct phases (connection handshake, initial catch-up to common boundary, `30` pure steady-state live deliveries excluding replay frames, intentional disconnect, reconnect handshake, missed-delivery replay timed from `open`, and post-reconnect live deliveries), removed synthetic `0` spread samples while preserving legitimate `0 ms` first-receiver offsets, added payload-byte tracking by message type, explicit M3 spread-vs-latency disclaimers, strict PASS/FAIL/INCOMPLETE checks, and `server/tests/verifyProductionWebSocket.test.js` (pure metric tests + 50-client `MongoMemoryReplSet` integration test). Updated `README.md` and `ARCHITECTURE.md` while preserving historical Task 12.3 results. | Verified locally via isolated `npm test` (including new 50-client `verifyProductionWebSocket.test.js`) and `npm run build`. No runtime/WS/DB/simulator changes; manual re-run against production remains for the user. |
| 2026-12-23 | Task 18.3: Live WebSocket Payload Optimization (P1) | Implemented two-mode live payloads in `server/src/websocket/messages.js` (`stateScope: "partial"` with `compactCurrentInnings` omitting static `teams`, `config`, `completedInnings`, and untouched players on ordinary live balls; `stateScope: "full"` with full `matchState` on innings transitions, ball 1 of innings 2, and match completion; replay frames omit state). Updated `useLiveMatch.js` with safe cycle/innings-checked merging (no per-ball REST refetches), updated `verifyProductionWebSocket.js` live/replay detection for both `partial` and `full` live messages, and added transition/replay tests in `server/tests/websocket.test.js`. | Verified via `npm test` (18 files, 154/154 passed), `npm run build` (`7.96s`), isolated 50-client benchmark (`seq 1`: `7,013 → 2,781 B`, −60.3%; `seq 18`: `7,453 → 3,765 B`, −49.5%; `seq 45` inn 2: `13,616 → 3,894 B`, −71.4%; 50-client `ball_live` avg `8,520 → 4,333 B`, −49.1%, p95 `12,244 → 5,385 B`, −56.0%; `30/30` live balls, spread avg `7.23 ms` / max `12.90 ms`, `10/10` reconnect recovery, `0` missing/dup/out-of-order), and isolated desktop (`1440×900`) + mobile (`390×844`) headless Chrome E2E (`0` extra snapshot fetches, both innings preserved, cycle reset, reload match, single WS across 5 mobile tabs, `0` console errors). Production M3 re-verification requires deploying these changes first. |
| 2026-12-23 | Task 19.2: M7 Accessibility & Mobile Usability Fixes | Implemented confirmed Task 19.1 fixes without visual redesign: removed excessive `aria-live="polite"` from the continuous `MatchScoreboard` situation line; consolidated `MatchScoreboard` to one `sr-only` `<h1>`; ensured single `<h1>` per active view across mobile `Predict`/`Chat`/`Ask AI`/`Scorecard` and page-level `ErrorState`; added arrow-key (`ArrowLeft`/`ArrowRight`/`Home`/`End`) + roving `tabindex` + `tabpanel` relationships across `MatchCentrePage`, `EngagementPanel`, and `Scorecard` innings tabs; added 4-arrow + `Space` roving `radiogroup` selection without auto-submit in `PredictionCard`; added desktop profile dropdown open-focus and `Escape` focus restoration in `Navbar`; and raised mobile hit targets (`CommentaryFeed` filters `40×44px`, `Scorecard` tabs `44px`, `AskMatch` chips `40px` & composer `44px`, `FanChat` composer & inline `Log in` CTAs `44px`). | Verified via `npm test`, `npm run build`, `npm audit --omit=dev`, and isolated headless Chrome E2E across all 8 viewports (`320×568`–`1440×900`: real keyboard arrow/Home/End/Space/Tab/Shift+Tab/Escape, `LeaderboardModal` focus trap & restore, zero auto-submit on radio keys, single `<h1>` per view, `0` overflow, `0` duplicate IDs, single WS across mobile tabs, `0` console errors). |
| 2026-12-23 | Task 20: Mandatory API & WebSocket Contract Verification | Built a requirement-to-test matrix covering all 11 exact competition endpoints/contracts plus always-live `demo`, `<= 3s` cadence, scoring accuracy, non-blocking commentary, RBAC, and secret non-exposure. Added unified end-to-end contract integration suite `server/tests/competitionContract.test.js` (`MongoMemoryReplSet` + Supertest + real `ws` + mocked AI) verifying exact response shapes, archived+hot replay across 3 cycles, interleaved non-ball WS events preserving strict `ball.seq`, concurrent duplicate prediction rejection, first-delivery wide locking, automatic settlement & leaderboard ranking, chat `422` (never persisted/broadcast) & rolling `5/10s` `429`, Ask `{"answer":"..."}` grounding/refusals, admin-only `simulate`, and zero password/hash/secret leakage. | Verified via `npm test` (19 files, 157/157 passed), `npm run build`, and `npm audit --omit=dev` (0 vulnerabilities). No application contract defects found; production latency compliance is not claimed from local tests. |
