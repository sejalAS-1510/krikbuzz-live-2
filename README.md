# Krikbuzz Live

A mobile-first, real-time cricket match centre built for **India AI Open Round 2**.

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
| Live scoreboard & ball-by-ball feed | Not started |
| Automated cricket simulator | Not started |
| WebSocket server (`ws`) & missed-delivery recovery | Not started |
| Predictions & leaderboard | Not started |
| Fan chat | Not started |
| AI commentary & Ask the Match (Groq) | Not started |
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
