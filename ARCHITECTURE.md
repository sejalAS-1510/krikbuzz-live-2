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

- **Implemented now:** Project structure, root scripts, env templates, Express HTTP server, `GET /api/health` (`{"status":"ok"}`), reusable MongoDB Atlas connection (`krikbuzz_live`) verified via ping with lifecycle events and production enforcement, backend authentication (`signup`, `login`, `me`) with bcrypt + HS256 JWT, `fan`/`admin` RBAC middleware, CLI admin creation script, frontend design system, responsive `Navbar`, `/`, `/login`, and `/signup` pages, `AuthContext`/`useAuth` with `sessionStorage` session restoration, error/404 handling, graceful `SIGINT`/`SIGTERM` shutdown, Vite `/api` and `/ws` proxy, Vitest 5/Supertest tests (including isolated `mongodb-memory-server` auth tests), production build & static serving.
- **Not yet implemented:** Live cricket match dashboard, cricket match schemas/models, cricket simulator, WebSocket server, replay/recovery, predictions, leaderboard, fan chat, Groq AI commentary, Ask the Match, Redis Pub/Sub.
