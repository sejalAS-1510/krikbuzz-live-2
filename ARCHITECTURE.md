# Architecture — Krikbuzz Live

This document describes the **currently implemented foundation (Tasks 1–4)** and the **planned architecture** for upcoming milestones. Features marked as *Planned* are not implemented yet.

## 1. Current Implemented Architecture (Tasks 1–4)

At this stage, Krikbuzz Live consists of a single monorepo with two npm workspaces (`client` and `server`):

- **Client (`client/`):** A mobile-first React 19 + Vite single-page app styled with Tailwind CSS v4 using explicit design tokens (`#080F1A` canvas, `#111C2B` surface, `#10B981` emerald accent, `#F8FAFC` primary text, `#94A3B8` secondary text).
  - Routes: `/` (public `LandingPage`), `/login` (`GuestRoute` → `LoginPage`), `/signup` (`GuestRoute` → `SignupPage`).
  - Shared reusable components: `Logo` (inline cricket stumps SVG), responsive `Navbar`, accessible `FormInput` (labels, autocomplete, password visibility toggle, inline `role="alert"` errors), and `GuestRoute`.
  - `services/api.js` wraps native Fetch against relative `/api` paths, attaches `Authorization: Bearer <token>` when provided, distinguishes network errors from HTTP errors, and preserves `fetchHealthStatus()`.
  - `AuthContext` + `useAuth` store only the JWT token in `sessionStorage`, verify it on startup via `GET /api/auth/me`, clear tokens on `401`, preserve tokens with a retry banner on temporary network/server errors, and avoid guest UI flashing while restoring.
  - Vite proxies `/api` and `/ws` requests to `http://localhost:5000` (with WebSocket upgrade support pre-configured for `/ws`).
- **Server (`server/`):** An Express.js application wrapped inside Node's native `http.createServer(app)` so a `ws` WebSocket server can be attached later without restructuring.
  - `server/src/app.js` exports the configured Express app without listening on a port, enabling fast, isolated Supertest integration tests.
  - `server/src/server.js` loads environment config, invokes the reusable Mongoose connection helper (`connectDB`), binds the HTTP server, and handles graceful shutdown on `SIGINT`/`SIGTERM`.
  - Security headers (`helmet`), CORS (`cors`), JSON body parsing, API 404 responses, and centralized error handling are wired up.
  - `GET /api/health` returns HTTP `200` and exact JSON `{"status":"ok"}`.
  - In production (`NODE_ENV=production`), Express serves the built frontend from `client/dist` alongside the `/api` routes on the same origin.
- **Database Layer (`server/src/config/db.js`):** Single reusable Mongoose 9 connection targeting the `krikbuzz_live` database with MongoDB Node.js Driver 7 (`serverSelectionTimeoutMS: 10000`, `connectTimeoutMS: 10000`, `socketTimeoutMS: 45000`; no deprecated options).
  - Registers `connected`, `reconnected`, `disconnected`, and `error` lifecycle listeners once.
  - Verifies connectivity with an admin `ping` before the HTTP server starts accepting requests.
  - Sanitizes logged error messages so connection URIs/credentials are never printed.
  - Enforces `MONGODB_URI` in `production` (aborts startup if missing) while allowing local development without a URI with an explicit warning.
  - Disconnects cleanly on `SIGINT`/`SIGTERM` during graceful shutdown in `server/src/server.js`.
- **Authentication & Authorization (`server/src/models/User.js`, `utils/jwt.js`, `utils/validation.js`, `middleware/auth.js`, `controllers/authController.js`, `routes/authRoutes.js`):**
  - `POST /api/auth/signup` validates input (email format, name 2–50 chars, password 8 chars min / 72 UTF-8 bytes max), hashes passwords with `bcrypt` (12 salt rounds), always assigns `role: 'fan'`, enforces unique lowercase email via MongoDB unique index, and returns `{ token, user }`.
  - `POST /api/auth/login` normalizes email, compares bcrypt hash, returns generic `401` on invalid email or password, and returns `{ token, user }`.
  - `GET /api/auth/me` and reusable `authenticate` middleware verify `Authorization: Bearer <token>` using HS256 strictly (no hardcoded fallback secret), reload the current user from MongoDB (rejecting deleted users), and attach the safe profile to `req.user`.
  - Reusable `requireRole(...roles)` middleware returns `401` when unauthenticated and `403` when the authenticated role lacks permission.
  - Standalone CLI script `server/src/scripts/createAdmin.js` provisions admin accounts from environment variables without exposing a public admin signup route or silently promoting existing fan accounts.
- **Testing (`server/tests/health.test.js`, `server/tests/auth.test.js`):** Vitest 5 + Supertest tests cover `/api/health` without any database, and auth/RBAC integration flows against an isolated `mongodb-memory-server` instance (never modifying Atlas).

### Implemented Request Flow

```mermaid
flowchart LR
    Browser["Browser (React + Vite)"]
    ViteProxy["Vite Dev Proxy (/api, /ws)"]
    ExpressApp["Express HTTP Server (server/src/app.js)"]
    Health["GET /api/health"]
    Static["Static Assets (client/dist, prod only)"]
    DB["MongoDB Atlas (krikbuzz_live)"]

    Browser -->|"dev: /api/health"| ViteProxy
    ViteProxy -->|"http://localhost:5000"| ExpressApp
    Browser -->|"prod: / and /api/health"| ExpressApp
    ExpressApp --> Health
    ExpressApp --> Static
    ExpressApp -->|"connect + ping on startup"| DB
```

### Containerization (Multi-Stage Docker)

A root-level multi-stage `Dockerfile` (paired with `.dockerignore`) packages the npm workspace monorepo without altering directory layout:

- **Stage 1 (`builder`, `node:24-bookworm-slim`):** Sets `MONGOMS_DISABLE_POSTINSTALL=1`, copies root `package.json`, `package-lock.json`, `client/package.json`, and `server/package.json`, runs `npm ci --include=dev`, copies `client/` and `server/src/`, runs `npm run build`, and verifies `client/dist/index.html`.
- **Stage 2 (`production`, `node:24-bookworm-slim`):** Copies the same workspace manifests and lockfile, runs `npm ci --omit=dev`, verifies `bcrypt` and `cross-env`, copies `server/src` and built `client/dist` owned by `node:node`, switches to the non-root `node` user, sets `NODE_ENV=production` and default `PORT=8080`, exposes port `8080`, and runs `npm start`.
- **Secret isolation:** `.dockerignore` excludes `.env`, `.env.*`, `node_modules`, `.git`, build outputs, logs, IDE settings, `.deployinn.json`, and temp files so no credentials enter the image. Runtime secrets (`MONGODB_URI`, `JWT_SECRET`, `CLIENT_URL`, optional custom `PORT`) are injected when starting the container.

### Cricket Scoring Engine (`server/src/services/cricket/`)

The deterministic scoring engine is completely decoupled from Express, MongoDB, WebSockets, timers, AI, and randomness:

- `constants.js`: Supported delivery types (`dot`, `runs`, `wicket`, `wide`, `no_ball`), dismissal types (`bowled`, `caught`), and match/innings statuses.
- `matchConfig.js`: Centralized default `T5` configuration (`matchId: 'demo'`, 5 overs/innings, 6 legal balls/over, 2 innings, 11 players/team, max 10 wickets), fictional rosters for **Mumbai Mavericks (`MUM`)** and **Delhi Strikers (`DEL`)** with stable IDs and 5-bowler rotations, plus `resolveMatchConfig()`.
- `calculations.js`: Integer-ball `formatOvers()`, `calculateRunRate()`, `calculateRequiredRunRate()`, `calculateStrikeRate()`, `calculateEconomyRate()`, and `getNextBowlerId()` (prevents consecutive overs by the same bowler).
- `validators.js`: Rejects invalid, contradictory, or rule-violating delivery payloads (including dismissals on a no-ball or free hit).
- `scoringEngine.js`: Pure, non-mutating `createInitialMatchState()`, `applyDelivery()`, and `getMatchResult()` using `structuredClone`. Preserves pre-transition delivery identities (`inningsNumber`, `overNumber`, `batterId`, `bowlerId`), exposes `completedOverRuns` (including extras) before resetting current-over state, omits global sequence numbers (reserved for DB/simulator persistence), and bounds match state to `currentOverDeliveries` + `lastCompletedOver` (no unbounded history array).

### Persistent Match & Delivery Layer (`Match`, `Ball`, `matchPersistence.js`)

- **`Match` (`server/src/models/Match.js`):** Holds the singleton live match state (`matchId: 'demo'`, unique index), `cycleId` (starts at `1`), `lastSeq` (starts at `0`), `configVersion`, `status`, timestamps, and authoritative scoring-engine `state` (`minimize: false`).
- **`Ball` (`server/src/models/Ball.js`):** Stores compact per-delivery records (measured `477 B` normal, `569 B` wicket, `572 B` with ~95-char commentary) with reserved optional `commentary` and zero embedded full match state.
- **Indexes:** `Match { matchId: 1 }` (unique), `Ball { matchId: 1, seq: 1 }` (unique, serves ascending replay queries), and `Ball { matchId: 1, cycleId: 1, inningsNumber: 1, overNumber: 1, seq: 1 }` (serves cycle/innings/over queries).
- **Transaction & sequence strategy:** `persistDelivery()` wraps reading `Match`, running pure `applyDelivery()`, incrementing `lastSeq` monotonically (including illegal deliveries and across cycle boundaries), guarded `findOneAndUpdate({ _id, cycleId, lastSeq })`, and `Ball.create()` inside `session.withTransaction()` with `majority` read/write concern and zero external side effects. Concurrent writers serialize via MongoDB `WriteConflict` retries; failed writes roll back cleanly with zero sequence gaps.
- **Cycle lifecycle:** `startNextCycle()` atomically increments `cycleId`, preserves `matchId` and `lastSeq`, keeps all previous `Ball` documents intact, and rejects premature/duplicate resets.
- **Replay:** `getBallsSince(matchId, since, { maxSeq })` returns ascending `seq > since` deliveries across cycles without truncation and rejects invalid/negative/non-integer bounds.
- **Lossless Hot/Archive Storage (`BallArchive`, `ballArchive.js`):** Keeps the current (`N`) and immediately previous (`N - 1`) cycles hot in `Ball`. On `startNextCycle()`, eligible older cycles (`<= N - 2`) are atomically verified (continuity + round-trip decompression), compressed via async `node:zlib` (`gzip-json-v1`, keeping full readable JSON + exact timestamps + commentary), inserted into `BallArchive` (unique `{matchId, cycleId}`, `{matchId, firstSeq}`, `{matchId, lastSeq}`), and deleted from `Ball` in a separate bounded transaction (`maxCycles = 2`) so archival errors never block simulation. `getBallsSince()` reads `BallArchive` and hot `Ball` sequentially inside a snapshot transaction (race-free against concurrent archival); `iterateBallsSince()` streams batches in constant memory. `attachBallCommentary()` safely updates hot balls or recompresses the covering archive for delayed AI commentary. Measured 41-day projection (`1,416,960` balls, no WiredTiger assumption): **`56.5 MiB`** (no commentary), **`83.7 MiB`** (short commentary), **`106.2 MiB`** (111-char unique LLM commentary). No TTL/auto-deletion.
- **Scaling & Simulator Ownership (`SimulatorLease`, `simulatorLease.js`, `matchSimulator.js`):** A MongoDB-backed lease with explicit `expiresAt` checks and monotonic `fencingToken` prevents simultaneous writes when dev/deployed instances share Atlas. `persistDelivery()` validates the active lease inside the same transaction so stale owners cannot commit. The drift-aware `MatchSimulator` starts only from `server.js` (never on `app.js` import), runs at `2500ms` (`<= 3000ms` enforced in production), triggers background archival off the delivery critical path, and emits post-commit `'delivery'` / `'cycleStarted'` events for future WebSocket and AI integration.
- **Match REST APIs (`matchRoutes.js`, `matchController.js`, `matchSerializers.js`):** Public `GET /api/matches`, snapshot-consistent `GET /api/matches/:id`, backpressure-aware streaming `GET /api/matches/:id/balls?since=<seq>` (captures `upperSeq` up front, uses `iterateBallsSince()`, no long-running DB transaction, stops cleanly on `res.on('close')`), and admin-only `POST /api/matches/:id/simulate` sharing the same serialized transactional pipeline.
- **Native WebSocket Gateway (`wsServer.js`, `messages.js`):** Attaches `ws` on `/ws?matchId=demo&since=<seq>` to `http.createServer(app)` (same port, Helmet CSP `connect-src 'self' ws: wss:`, public viewing including clients without `Origin`). Subscribes to post-commit simulator events, serializes once per ball, guarantees top-level `type: "ball"` without clobbering `ball.type`, uses a race-free register-before-boundary replay/buffer/gap-recovery handoff across hot and archived storage, runs `25s` ping/pong heartbeats, isolates slow clients (`bufferedAmount > 1 MB` or pending buffer > `500` → retryable close `1013`), and shuts down cleanly (`1001`). Room fan-out is currently single-instance in memory; `broadcastToMatch()` provides the seam for future Redis Pub/Sub horizontal scaling.

## 2. Planned Full-System Architecture (Future Tasks)

The target architecture below illustrates how upcoming modules will integrate cleanly into the existing structure:

```mermaid
flowchart TD
    Clients["Web/Mobile Clients (50+ concurrent)"]
    subgraph Edge["Single Origin / Proxy"]
        HTTP["REST API (/api/*)"]
        WS["WebSocket Gateway (/ws via ws)"]
    end

    subgraph Backend["Node.js + Express + HTTP Server"]
        Auth["Auth Module (JWT + bcrypt)"]
        MatchAPI["Match, Predictions & Leaderboard API"]
        Sim["Automated Cricket Simulator"]
        WSManager["WS Connection & Recovery Manager"]
        AIService["AI Service (Commentary & Ask the Match)"]
    end

    subgraph Data["Persistence & External Services"]
        Mongo["MongoDB Atlas (Mongoose)"]
        Redis["Redis Pub/Sub (Horizontal Scaling)"]
        Groq["Groq API (LLM Inference)"]
    end

    Clients -->|"REST"| HTTP
    Clients <-->|"Real-time events (<1s)"| WS
    HTTP --> Auth
    HTTP --> MatchAPI
    HTTP --> AIService
    WS <--> WSManager
    Sim -->|"Ball-by-ball events"| Mongo
    Sim -->|"Publish delivery event"| Redis
    Redis -->|"Fan-out across nodes"| WSManager
    WSManager -->|"Sequence-based replay"| Mongo
    Auth --> Mongo
    MatchAPI --> Mongo
    AIService --> Mongo
    AIService --> Groq
```

## 3. Technology Choices & Trade-offs

| Choice | Reason | Trade-off |
| --- | --- | --- |
| **npm Workspaces (single repo)** | Keeps client and server together with one `npm install` and shared root scripts for a solo competition workflow. | Less isolation than completely separate repos, but much faster iteration. |
| **React + Vite (JavaScript ES Modules)** | Fast HMR, minimal boilerplate, interview-friendly readability, and clean SPA build served by Express. | No built-in SSR or compile-time type checking (intentionally avoided per project rules). |
| **Tailwind CSS v4 (`@tailwindcss/vite`)** | Utility-first styling with zero PostCSS config files and consistent dark navy/emerald design tokens. | Class names can become verbose on complex components if not extracted thoughtfully. |
| **Express + `http.createServer` (app/server split)** | Keeps HTTP server ready for native `ws` attachment while letting Supertest import `app.js` cleanly without opening ports. | Slightly more initial wiring than calling `app.listen()` directly. |
| **Native `ws` (planned) instead of Socket.IO** | Lightweight, low-overhead WebSocket framing ideal for predictable `<1s` delivery and custom sequence-based replay. | Reconnection backoff, heartbeats, and room broadcasting must be written explicitly. |
| **Mongoose + MongoDB Atlas** | Flexible document schema suited for matches, ball-by-ball deliveries, predictions, and chat messages. | Requires careful indexing for sequence replay and leaderboard queries. |
| **Redis Pub/Sub (planned)** | Decouples match event producers from WebSocket server instances for horizontal scaling. | Adds an extra infrastructure dependency when scaling beyond one process. |
| **Groq API (planned)** | Low-latency LLM inference suitable for near-real-time cricket commentary and Q&A. | External API dependency; requires graceful fallbacks and rate-limit handling. |
| **Vitest + Supertest** | Fast ESM-native test runner with clean HTTP assertions without starting persistent servers. | Focused on integration/unit tests; browser E2E testing would require a separate tool if needed later. |

## 4. Feature Boundary Summary

- **Implemented now:** Project structure, root scripts, env templates, Express HTTP server, `GET /api/health` (`{"status":"ok"}`), reusable MongoDB Atlas connection (`krikbuzz_live`) verified via ping with lifecycle events and production enforcement, backend authentication (`signup`, `login`, `me`) with bcrypt + HS256 JWT, `fan`/`admin` RBAC middleware, CLI admin creation script, frontend design system, upgraded `layout/Navbar` with accessible profile dropdown, `/login` and `/signup` pages, `AuthContext`/`useAuth` with `sessionStorage` session restoration, complete responsive Match Centre dashboard UI wired live by default via `useLiveMatch` (`GET /api/matches/demo` + dynamic same-origin `/ws?matchId=demo&since=<seq>`, exponential backoff + jitter, `online`/`offline`/`visibilitychange` recovery, gap backfill, bounded 200-ball buffer, factual auto-feed commentary, honest coming-soon states for Predictions/AI/Chat/Leaderboard; dev-only `?preview=mock` opt-in), error/404 handling, graceful `SIGINT`/`SIGTERM` shutdown, Vite `/api` and `/ws` proxy, production multi-stage Docker build, deterministic pure cricket scoring engine (`server/src/services/cricket/`), persistent `Match` & `Ball` models with transactional `matchPersistence.js`, lossless `BallArchive` gzip storage, continuous `MatchSimulator` with MongoDB ownership lease & delivery generator, match REST APIs (`/api/matches`, `/api/matches/:id`, `/api/matches/:id/balls`, admin `/api/matches/:id/simulate`), native `ws` WebSocket gateway (`/ws`) carrying authoritative `matchState` on live broadcasts, and Vitest 5/Supertest tests (including `MongoMemoryReplSet` transaction tests).
- **Not yet implemented:** Real predictions persistence/scoring, leaderboard backend, fan chat persistence/broadcast, Groq AI commentary, Ask the Match LLM backend, Redis Pub/Sub.

## 5. Production WebSocket Verification & Known Limitations

Production URL: **https://krikbuzz-live-2.deployinn.com**

Reusable scripts:
- Isolated local loopback benchmark: `server/src/scripts/verifyWebSocketLoad.js --local`
- Read-only remote/production verification (**Task 18.2 phase-separated methodology**): `server/src/scripts/verifyProductionWebSocket.js --url <https://host> --match demo --clients 50 --deliveries 30 --disconnect 10 --gap 5 --post-reconnect 3`

### Measurement Methodology (Task 18.2)

`verifyProductionWebSocket.js` isolates **7 phases** so handshake, historical replay, and steady-state fan-out never contaminate one another:

1. **Connection handshake:** TCP/TLS/WSS `openMs` (`min`, `avg`, `p50`, `p95`, `p99`, `max`), success/failure counts.
2. **Initial replay & catch-up:** Waits until every active client reaches a common sequence boundary (`commonBoundarySeq`) before arming steady-state measurement; validates integrity on all catch-up frames while excluding them from live latency/spread metrics.
3. **Steady-state live deliveries (`>= 30` consecutive, default `30`):** Tracks only pure live broadcasts (`hasMatchState === true`) strictly after `commonBoundarySeq` received by all expected clients. Reports per-delivery first-to-last spread, per-client receipt offsets (no synthetic samples; actual earliest receiver is `0.00 ms`), `p50`/`p95`/`p99`/`max`, count exceeding `1000 ms` spread, consecutive delivery intervals (`> 3000 ms` count), and payload bytes by message type (`ball_live`, `ball_replay`, etc.).
4. **Intentional disconnect:** Closes `10` clients cleanly and records each client's `lastSeqAtDisconnect`.
5. **Reconnect handshake:** Separately measures TCP/TLS/WSS `openMs` for the reconnecting clients after the missed-delivery gap.
6. **Missed-delivery replay:** Measures `replayAfterOpenMs` strictly from socket `open` to receipt of the boundary sequence (also reports combined `totalRecoveryIncludingHandshakeMs` for comparison against Task 12.3).
7. **Post-reconnect live deliveries:** Verifies `100%` contiguous ordered delivery (all missed balls strictly before live balls) and measures spread across both staying and reconnected clients.

Fails (`status: 'FAIL'` / `'INCOMPLETE'`, exit code `1`) if any expected client, delivery, replay, or integrity check is missing or incomplete. Explicitly distinguishes fan-out spread from server-side post-commit latency — spread and unsynchronized cross-clock timestamps **never** by themselves prove M3's 1-second target.

### Task 18.3 Live Payload Optimization (P1 — Verified Locally, Pending Production Redeploy)

Prior to P1, the corrected Task 18.2 production run confirmed `50/50` connected, `1,500/1,500` received, `0` missing/duplicate/out-of-order, `10/10` reconnect recovery, max delivery interval `2,533.58 ms`, average live payload **`10,477 B`** (max **`16,484 B`**), fan-out spread avg **`680.69 ms`** / P95 **`1,261.49 ms`** / max **`1,287.60 ms`**, and **`6/30`** deliveries exceeding `1,000 ms` spread.

**Protocol behavior (`server/src/websocket/messages.js`, `client/src/hooks/useLiveMatch.js`):**
- **Ordinary live balls (`stateScope: "partial"`):** Omit static `teams`, `config`, and `completedInnings`, and trim untouched `"yet_to_bat"` / unused players via `compactCurrentInnings()`. Full `currentOverDeliveries`, extras, rates, and chase metadata remain authoritative.
- **Transition balls (`stateScope: "full"`):** Innings completion, opening delivery of innings 2, match completion, and `cycle_started` include complete `matchState`.
- **Replay balls:** Omit `stateScope`, `matchState`, and `currentInnings`.
- **Client merge:** `useLiveMatch.js` merges `partial` updates strictly within the matching `cycleId`, `currentInningsNumber`, and required base state (calling `GET /api/matches/:id` once only if base state is missing or crossed a cycle/innings boundary — never on every ball).
- **Verifier compatibility:** `verifyProductionWebSocket.js` treats both `stateScope: "full"` and `"partial"` as live frames and frames without state as replay.

**Measured Before vs. After (Isolated Local Benchmarks, Single JSON Serialization):**

| Sample / Metric | Before (Task 18.1 / 18.2) | After (Task 18.3) | Reduction |
| --- | --- | --- | --- |
| `seq 1` (inn 1, partial) | `7,013 B` (`350.7 KB ×50`) | `2,781 B` (`139.1 KB ×50`) | **−60.3%** |
| `seq 18` (inn 1, partial) | `7,453 B` (`372.7 KB ×50`) | `3,765 B` (`188.3 KB ×50`) | **−49.5%** |
| `seq 45` (inn 2, partial) | `13,616 B` (`680.8 KB ×50`) | `3,894 B` (`194.7 KB ×50`) | **−71.4%** |
| 50-client `ball_live` p50 / avg / p95 | `7,624` / `8,520` / `12,244 B` | `3,909` / `4,333` / `5,385 B` | **−48.7% / −49.1% / −56.0%** |
| Innings transition (`stateScope: "full"`) | `12,476 B` | `12,476 B` (transition balls only) | Unchanged |
| `ball_replay` avg | `839.4 B` | `838.5 B` | Unchanged |

Local 50-client verification (`PASS`): `30/30` live deliveries, `0` missing/dup/out-of-order, `0 > 1000 ms` spread (avg `7.23 ms`, p95 `12.04 ms`, max `12.90 ms`), `10/10` reconnect recovery (replay after open avg `58.17 ms`), post-reconnect inn 2 spread avg `6.05 ms` / max `6.78 ms` (down from `13.32` / `15.23 ms` locally). **Production M3 compliance is not claimed from local measurements; re-verify remotely after deploying.**

### Local Loopback vs. Production WAN/TLS Results (`2026-12-22`, Historical Task 12.3 Baseline)

| Metric | Task 10 Local Loopback (`50` clients) | Task 12.3 Production (`50` clients, `since=1744`) |
| --- | --- | --- |
| Connection success | `50 / 50` (`0` failures) | `50 / 50` (`0` failures; handshake avg `2477.31 ms`, max `3346.29 ms`) |
| Phase 1 live messages | `1,000 / 1,000` | `1,050 / 1,050` (`seq 1745..1765`, `21` deliveries) |
| Missing / Duplicate / Out-of-order | `0 / 0 / 0` | `0 / 0 / 0` |
| Unexpected drops | `0` | `0` (all `60/60` test sockets closed cleanly) |
| Reconnect replay (`10` clients, `5` gap + `3` live) | `10 / 10` (`100%`, avg `119.22 ms`) | `10 / 10` (`100%`, `0` missing/dup/out-of-order; avg `2132.03 ms`, max `2294.38 ms`) |
| Delivery intervals (clock-independent) | ~`2500 ms` target (`0 > 3000 ms` in 30s simulator check) | min `2291.87 ms` · avg `2553.53 ms` · max **`3743.88 ms`** (`1 / 20 > 3000 ms`) |
| Fan-out spread (clock-independent) | Post-commit → receipt avg `2.97 ms`, P95 `6.27 ms`, max `13.92 ms` | Relative arrival spread avg `393.95 ms`, P95 `1702.01 ms`, P99 `1903.92 ms`, max `3072.08 ms` |
| Cross-clock delta (`clientEpoch - msg.timestamp`) | Shared local clock (exact) | min `1535 ms` · avg `2119.1 ms` · P95 `3493 ms` · P99 `6095 ms` · max `7301 ms` *(not server latency)* |

### Known Limitations & Measurement Caveats

1. **Cross-clock latency limitation:** Because the remote production server and local verification machine do not share a synchronized clock, `clientEpoch - Date.parse(msg.timestamp)` includes a `~1.5 s` baseline offset (clock skew + one-way network latency). True server-side post-commit-to-socket latency is not claimed from remote tests.
2. **Fan-out spread & handshake/replay overlap:** During the 50-client test, `seq 1745` committed within the `3.4 s` handshake window after `GET /api/matches/demo` returned `lastSeq=1744`, so it was delivered via replay (`hasMatchState: false`) as sockets opened over a `~1.79 s` spread (`1556.9–3346.29 ms`). That overlap, combined with TLS/reverse-proxy egress queueing for 50 sockets sharing one client IP, inflates the observed fan-out spread compared to loopback.
3. **Observed `3.74 s` max delivery interval:** `1` of `20` consecutive intervals in production measured `3743.88 ms` (`avg 2553.53 ms`), reflecting transient remote DB/proxy/network jitter or over/innings transition overhead.
4. **REST baseline RTT:** Individual HTTPS requests took `1.28–2.21 s` from the test location (`GET /api/health` returned `200 {"status":"ok"}` both before and after the 50-client run).
5. **Single-instance fan-out:** WebSocket rooms currently reside in memory on one Node.js instance; horizontal scaling requires Redis Pub/Sub wired through the existing `broadcastToMatch()` seam.

## 6. Prediction Data Model & Scoring Foundation (Task 13.1)

Implemented foundation (routes, settlement, and leaderboard APIs follow in subsequent tasks):

- **Model (`server/src/models/Prediction.js`):** Stores `matchId`, `cycleId`, `userId` (`ref: 'User'`), 1-based integer `innings` and `over`, `bucket` (`"0-5" | "6-10" | "11+"`), `status` (`"pending" | "settled" | "void"`), `actualRuns`, `actualBucket`, `points` (`0 | 3 | 10`, default `0`), `settledAt`, and Mongoose `timestamps`. A `pre('validate')` hook enforces lifecycle consistency across `pending`, `settled` (bucket matches `actualRuns` and points match `calculatePredictionPoints`), and `void`.
- **Indexes (non-redundant):**
  1. `{ matchId: 1, cycleId: 1, innings: 1, over: 1, userId: 1 }` (`unique: true`) — enforces one prediction per user/over/cycle/match and rejects concurrent duplicates with MongoDB error `11000`.
  2. `{ matchId: 1, cycleId: 1, innings: 1, over: 1, status: 1 }` — supports batch settlement queries for pending predictions on completed overs.
  3. `{ matchId: 1, status: 1, userId: 1, points: 1 }` — supports covered leaderboard point aggregations per match.
- **Pure scoring (`server/src/services/predictions/predictionScoring.js`):** `getBucketForRuns(runs)` maps `0–5 → "0-5"`, `6–10 → "6-10"`, `11+ → "11+"` (rejecting non-integer/negative values); `calculatePredictionPoints(predictedBucket, actualBucket)` awards `10` (exact), `3` (adjacent), or `0` (otherwise).
- **Input validation (`server/src/services/predictions/predictionValidation.js`):** `validatePredictionInput(input, matchConfig)` validates strict integer `innings` and `over` bounds against match config plus exact bucket strings, returning only `{ innings, over, bucket }` and never trusting client-supplied `userId`, `cycleId`, `matchId`, `status`, or scoring fields.
- **Submission & read APIs (Task 13.2, `predictionService.js`, `predictionController.js`, `matchRoutes.js`):**
  - `POST /api/matches/:id/predictions` (`authenticate`, `requireRole('fan', 'admin')`) — accepts `{ innings, over, bucket }`, derives `userId` from auth and `cycleId` from MongoDB `Match`, returns `201` with `{ prediction, eligibility }` (or `400`/`401`/`403`/`404`/`409`).
  - `GET /api/matches/:id/predictions/me` (`authenticate`, `requireRole('fan', 'admin')`) — returns only the authenticated user's current-cycle predictions plus authoritative `eligibility`.
  - **Eligibility & locking:** Checks `currentOverDeliveries.length > 0` (including wides and no-balls, never solely `legalBalls`). Allows unstarted `over` (`{ innings, currentOver }`), or `currentOver + 1` once the current over starts (if within `oversPerInnings`); rejects past, started, completed-match, unavailable future, and duplicate overs with `409`.
  - **Concurrency safety (`Match.predictionGuard`):** A read-only `Match` lookup inside a WiredTiger transaction cannot conflict with concurrent `persistDelivery()` or `startNextCycle()` writes. `submitPrediction()` performs `$inc: { predictionGuard: 1 }` filtered by `{ _id, cycleId, lastSeq, status: 'in_progress' }` inside the same transaction as `Prediction.create()`, forcing a real write-write conflict against match advancement (`predictionGuard` is internal and never exposed in serializers).
- **Automatic scoring & settlement (Task 13.3, `predictionSettlement.js`):**
  - **Eligibility refinement:** Once the final over of innings 1 starts, `getPredictionEligibility()` opens `{ innings: 2, over: 1 }` immediately so fans have no dead prediction window before innings 2 begins. First-delivery locking (including wides and no-balls) remains unchanged.
  - **Idempotent bulk settlement:** `settleOverPredictions()` executes at most 3 indexed `Prediction.updateMany()` queries (one per bucket `"0-5"`, `"6-10"`, `"11+"`) strictly filtered by `{ matchId, cycleId, innings, over, bucket, status: 'pending' }` — zero per-user queries and impossible to award duplicate points on retries, concurrent calls, or restarts.
  - **Partial-over implementation decision:** Because the competition specification does not explicitly define scoring when an innings ends mid-over (all-out or successful early chase), this implementation settles the *started* partial over using its actual accumulated `overRuns` (including wides and no-balls) and voids any *never-started* overs (`over >= ball.overNumber + 1`) with `status: 'void'` and `0` points.
  - **Non-blocking execution & recovery:** Both `MatchSimulator` and admin `POST /api/matches/:id/simulate` emit the WebSocket ball broadcast **first** and then run settlement off the broadcast critical path. Transient errors flip `needsSettlementRecovery = true` so subsequent ticks retry automatically, and `recoverPendingPredictions()` runs on server startup and cycle transitions (checking both hot `Ball` and archived `BallArchive` records) so no completed over remains stuck `pending` across crashes or restarts.
- **Live leaderboard & real-time notifications (Task 14, `leaderboardService.js`, `wsServer.js`, `useLeaderboard.js`):**
  - **Public API:** `GET /api/matches/:id/leaderboard` aggregates `status: 'settled'` predictions cumulatively across all cycles of `matchId` using the covered index `{ matchId, status, userId, points }`, joins only `User.name` via `$lookup`, and never exposes emails, passwords, or tokens (`404` for unknown match, `[]` when empty).
  - **Deterministic tie-breaking:** `totalPoints` desc → `correctCount` desc (exact `10`-pt picks) → `predictionCount` asc (fewer picks) → `name` asc → `userId` asc.
  - **Room notifications:** `predictionSettlement.js` emits `onPredictionsSettled()` strictly when `settledCount > 0 || voidedCount > 0` (covering simulator, admin simulate, and recovery). `wsServer.js` emits lightweight public `predictions_settled` (`{ matchId, cycleId, innings, over }`, never private predictions) and recomputes `leaderboard_update` **once per batch** only when `settledCount > 0`, protected by a monotonic generation counter and snapshot `version` against stale overwrites. Ball broadcasts remain completely decoupled.
  - **Frontend sync:** `usePredictions` refreshes immediately on `predictions_settled` (retaining bounded fallback retries), and `useLeaderboard` merges version-guarded `leaderboard_update` snapshots and refreshes once on reconnect.

## 7. Persistent Fan Chat, AI Moderation & Real-Time Delivery (Tasks 15.1–15.4)

Complete M5 implementation with isolated mocked-AI verification (live Cloudflare Workers AI connectivity should be verified manually with `node server/src/scripts/verifyCloudflareAI.js`):

- **Model (`server/src/models/ChatMessage.js`):** Compact immutable document storing `matchId`, `userId` (`ref: 'User'`), trimmed `text` (`1–300` chars), and server-assigned `createdAt` (no `updatedAt`, no `__v`, and **no TTL index** — messages persist across restarts).
- **Index:** Compound `{ matchId: 1, createdAt: -1, _id: -1 }` enables deterministic latest-N queries per match (even when timestamps collide) without in-memory full-collection sorts.
- **Validation (`server/src/services/chat/chatValidation.js`):** `validateChatMessageInput()` requires a non-empty trimmed string up to `MAX_CHAT_MESSAGE_LENGTH` (`300` characters) and strips any client-supplied `userId`, `matchId`, `name`, `role`, or `createdAt`.
- **Service (`server/src/services/chat/chatService.js`):** `createChatMessage()` persists approved messages with authoritative DB user identity and server timestamp (verifying match existence with `404`) and emits post-persistence `onChatMessageCreated()` events safely (listener errors never fail HTTP `201`). `getRecentChatMessages()` retrieves the latest `50` messages (capped `1–100`) in chronological order (oldest → newest) via a single indexed aggregation joining only `User.name` (`'Fan'` fallback if deleted) — zero per-message queries and zero email/password/role leakage.
- **Shared Cloudflare AI client (`server/src/services/ai/cloudflareClient.js`):** Reusable native `fetch` client targeting `POST https://api.cloudflare.com/client/v4/accounts/{ACCOUNT_ID}/ai/run/{MODEL}` (default `@cf/ibm-granite/granite-4.0-h-micro`, configured via optional `CLOUDFLARE_ACCOUNT_ID`, `CLOUDFLARE_API_TOKEN`, `CLOUDFLARE_AI_MODEL` in runtime env). Enforces regex format checks, bounded `AbortController` timeouts, sanitized `503` error codes (`aiReason`) without logging tokens/headers/raw bodies, numeric token-usage normalization, and no paid fallback.
- **AI moderation (`server/src/services/chat/chatModeration.js`):** Wraps sanitized untrusted text inside `<untrusted_message>` delimiters (stripping closing-tag injection), evaluates English/Hindi/Hinglish content without sending user identity/email, requests `max_tokens: 8` / `temperature: 0`, and accepts only strict `ALLOW` or `BLOCK`. Returns HTTP `422` for `BLOCK` (never persisted/broadcast) and fails closed with HTTP `503` on provider errors, timeouts, missing credentials, or non-strict outputs.
- **REST API & rate limiting (`chatController.js`, `chatRateLimiter.js`, `matchRoutes.js`):**
  - `GET /api/matches/:id/chat` (public) returns `{ messages }` (latest `50`, chronological, `404` for unknown match).
  - `POST /api/matches/:id/chat` (Bearer auth) follows the exact ordered pipeline: **Authentication (`401`) → Validation (`400`) → Match existence (`404`) → Rolling `5/10s` rate limit (`429` + `Retry-After`) → AI moderation (`422` / `503`) → Persistence (`201`) → WebSocket `chat_message` broadcast**. Invalid requests and unknown matches never burn user quota, and rate-limited requests never call AI moderation.
  - **Rolling-window algorithm:** `SlidingWindowRateLimiter` stores accepted timestamps per `userId` in an in-memory `Map`, pruning entries `<= now - 10_000`. Checking and pushing occur synchronously (no `await` in between), so concurrent bursts on one Node.js process cannot bypass the `5 / 10s` cap. `Retry-After` is `Math.ceil((oldestActive + windowMs - now) / 1000)`. Memory is bounded via expired-key cleanup + LRU eviction at `10,000` keys.
- **Real-time WebSocket & frontend (`wsServer.js`, `useChat.js`, `FanChat.jsx`):** `wsServer.js` subscribes to `onChatMessageCreated()` and broadcasts `chat_message` once per match room (`{ type: 'chat_message', matchId, timestamp, message: { id, userId, name, text, createdAt } }`) without affecting ball `seq` or broadcasts. `useChat` (mounted once in `MatchCentrePage.jsx`) loads initial `50` messages, merges live events with ID dedup (`100`-msg cap), refreshes once on reconnect, preserves drafts across errors, and drives `422` alerts, live `429` `Retry-After` countdowns, `503` notices, own-message highlighting, and smart auto-scroll with `"N new messages · Jump to latest"`.
- **Known limitations:** In-memory rate-limit state and WebSocket rooms are per Node.js process (multi-instance deployments require Redis for both behind existing interfaces) and rate-limit counters reset on restart. Automated tests mock Cloudflare responses; live provider moderation latency and Hindi/Hinglish accuracy require manual execution of `node server/src/scripts/verifyCloudflareAI.js`.

## 8. Non-Blocking AI Commentary (Task 16 — M6a)

- **Asynchronous flow:** `persistDelivery()` → commit → `emitDelivery()` (WS `ball` broadcast immediately, zero AI wait) → fire-and-forget `commentaryWorker.schedule(committed)` (supports simulator and admin `POST /api/matches/:id/simulate`) → `CommentaryJob` upsert → bounded worker calls `generateBallCommentary()` → `attachBallCommentary(matchId, seq, text, { onlyIfEmpty: true })` → delete completed `CommentaryJob` → emit `onCommentaryCreated()` → WS `commentary` event (`{ type: 'commentary', matchId, cycleId, seq, commentary }`).
- **AI-generated sentence templates & caching (`CommentaryCache.js`, `commentaryCache.js`, `commentaryService.js`):** Uses targeted few-shot examples (`BASE_KEY_SPECS`) to generate complete cricket sentence templates cached under **11 reusable base keys** (`dot`, `runs_1..6`, `wicket_bowled`, `wicket_caught`, `wide`, `no_ball_0`, `no_ball_runs`) with `COMMENTARY_CACHE_VERSION = 'v7'`. `renderCommentaryTemplate()` performs authoritative server-side substitution using allowlisted placeholders (`{batter}`, `{bowler}`, `{fielder}`, `{batRuns}`, `{extraRuns}`, `{totalRuns}`) plus deterministic free-hit suffixes (`(Free hit.)`, `Free hit next.`, `Free hit continues.`), covering all **28 reachable T5 signatures** (live `v6` achieved `28/28` coverage, `0` timeouts, `22.23` initial neurons, `28/28` cache hits).
- **Reliability & grounding:** `validateCommentaryTemplate()` enforces balanced/allowlisted/required placeholders, rejects standalone fluff/predictions/no-ball causes (`overstep`, `front foot`, `height`), baseball terminology, invented player counts (`"3 batsmen score"`), redundant wording (`"hits a four for four"`), malformed numeric placeholders (`"to {extraRuns}"`), physical-action hallucinations, multiple boundaries, reversed dismissal attribution, and outcome mismatches. Two narrow grammatical preposition normalizations run before validation and caching: `runs_4`-only `"{batter} hits a four for {bowler}."` → `"off {bowler}."`, and `wicket_caught`-only `"{batter} caught {fielder}!"` → `"caught by {fielder}!"`. Commentary uses a `20s` timeout (chat moderation stays `8s`), `timeoutAttempts` metrics, bounded retries, deferred `5m` recovery for uncovered keys, and per-match cached player-name maps in `CommentaryWorker`. Every ball persists its own `Ball.commentary` and emits its own WS `commentary` event; deterministic fallback text is never saved or badged as AI.
- **Concurrency, retries & restart safety (`commentaryWorker.js`, `CommentaryJob.js`):** Explicit `start()` gate prevents background activity in tests. Synchronous `schedulingKeys` + `inFlightKeys` deduplicate jobs; bounded concurrency (`2`), queue cap (`100`), exponential backoff (`2s`, `6s`, `15s`, `30s`, max `2` retries before marking `status: 'failed'`). Only deliveries with persisted `CommentaryJob` records recover on restart (zero pre-feature backfill). Hot `Ball` and compressed `BallArchive` updates never overwrite existing commentary and never store deterministic fallback text as AI.
- **WebSocket & frontend (`wsServer.js`, `useLiveMatch.js`, `CommentaryFeed.jsx`):** `commentary` events never modify `lastSeq`, trigger ball animations, or interfere with gap recovery. Clients display factual descriptions immediately and swap in persisted AI text inline with a violet **`AI`** badge when matched on `(matchId, cycleId, seq)`, ignoring stale cycles.
- **Limitations:** Real Cloudflare token counts, latency, and commentary quality are unverified until `verifyAICommentary.js` is run manually. Worker metrics and in-memory queue are per Node.js process (multi-instance scaling relies on atomic `CommentaryJob` / `onlyIfEmpty` guards plus future Redis Pub/Sub). Ask the Match (M6b) is documented in Section 9 below.

## 9. Ask the Match (Task 17 — M6b)

- **Endpoint & contract:** Public `POST /api/matches/:id/ask` accepts `{ "question": "..." }` (`1–300` chars) and returns exact JSON `{ "answer": "..." }` (`400` invalid payload, `404` unknown match).
- **LLM intent + deterministic DB facts (`askMatchService.js`, `askController.js`):** Wraps untrusted input in `<untrusted_question>` tags, refuses obvious prompt-injection/prediction/off-topic queries before calling Cloudflare, asks `@cf/ibm-granite/granite-4.0-h-micro` strictly for JSON `{ intent, player, innings }` (`15` allowlisted intents + `unsupported`, `max_tokens: 48`, `temperature: 0`, `10s` timeout), and computes **100%** of numbers, player names, ties, overs, run rates, boundaries, extras, recent deliveries, and results deterministically from live MongoDB `Match` + latest `12` current-cycle `Ball` records. Malformed/fabricated model outputs or provider timeouts safely fall back to conservative deterministic keyword classification without inventing data or returning 500s.
- **Frontend (`AskMatch.jsx`, `api.js`, `EngagementPanel.jsx`, `MatchCentrePage.jsx`):** Removes live coming-soon copy, enables input, submission, and suggestion chips (`Who is the top scorer?`, `Who took the most wickets?`, `How many runs are needed?`, `Current score & run rate`, `Extras & boundaries`), shows loading/error/answer states across desktop and mobile full-screen layouts, disables input only while offline, and preserves dev `?preview=mock`.
- **Limitations:** Real Cloudflare intent-classification accuracy requires manual execution of `node server/src/scripts/verifyAskMatch.js`. Currently answers single-turn questions scoped to the current match cycle (no multi-turn conversation memory or cross-cycle historical analytics).
