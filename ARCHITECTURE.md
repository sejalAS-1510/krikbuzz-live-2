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
