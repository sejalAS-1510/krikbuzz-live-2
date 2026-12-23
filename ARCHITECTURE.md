# Architecture — Krikbuzz Live

This document describes the **implemented production architecture** of Krikbuzz Live for India AI Open Round 2. It is structured as a concise engineering walkthrough covering runtime components, data models, concurrency guarantees, AI grounding, performance trade-offs, and scaling limits.

---

## 1. High-Level System Architecture

```mermaid
flowchart TD
    Clients["Web & Mobile Browsers (React 19 + Vite + Tailwind v4)"]

    subgraph Edge["Single Origin / DeployInn Reverse Proxy"]
        HTTP["REST API (/api/*) & Static SPA (client/dist)"]
        WS["Native WebSocket Gateway (/ws via ws)"]
    end

    subgraph Server["Node.js 24 + Express + http.createServer"]
        Auth["Auth & RBAC (bcrypt + HS256 JWT)"]
        MatchAPI["Match, Replay, Prediction, Chat & Ask Controllers"]
        Sim["MatchSimulator (drift-aware, 2500ms)"]
        Engine["Pure Cricket Scoring Engine (T5)"]
        WSHub["Room Fan-out, Replay Handoff & Heartbeat"]
        Settle["Async Prediction Settlement & Leaderboard"]
        CommWorker["Async CommentaryWorker & Template Cache (v7)"]
        ModService["Chat Moderation & Rolling 5/10s Limiter"]
        AskService["Ask the Match Intent Parser + DB Answers"]
    end

    subgraph Data["External & Persistence Services"]
        Mongo["MongoDB Atlas Replica Set (krikbuzz_live)"]
        CF["Cloudflare Workers AI (@cf/ibm-granite/granite-4.0-h-micro)"]
    end

    Clients -->|"HTTPS REST"| HTTP
    Clients <-->|"WSS /ws?matchId=demo&since=seq"| WS
    HTTP --> Auth
    HTTP --> MatchAPI
    WS <--> WSHub
    Sim -->|"deterministic outcomes"| Engine
    Sim -->|"transactional persistDelivery()"| Mongo
    Sim -->|"post-commit ball event"| WSHub
    Sim -->|"fire-and-forget"| CommWorker
    Sim -->|"post-broadcast"| Settle
    MatchAPI --> Mongo
    MatchAPI --> ModService
    MatchAPI --> AskService
    ModService --> CF
    AskService --> CF
    CommWorker --> CF
    CommWorker --> Mongo
    CommWorker -->|"commentary event"| WSHub
    Settle --> Mongo
    Settle -->|"predictions_settled / leaderboard_update"| WSHub
    WSHub -->|"snapshot replay"| Mongo
```

- **Single deployment unit:** Express (`server/src/app.js`) serves `/api/*` and the built React SPA (`client/dist`) while `server/src/server.js` wraps it in `http.createServer(app)` and attaches the native `ws` gateway on `/ws` using the same port.
- **Test isolation:** `app.js` never opens a port or starts simulator/commentary timers on import, letting Supertest and `MongoMemoryReplSet` run cleanly against the real Express routes.

---

## 2. Database Models & Indexes (`server/src/models/`)

MongoDB Atlas (`krikbuzz_live`, replica set required for multi-document transactions) hosts **9 collections** with intentional non-redundant indexes and **no TTL deletion** on match history, predictions, or chat:

| Model | Purpose | Key Indexes | Retention / Growth |
| --- | --- | --- | --- |
| `User` | Accounts (`name`, lowercase `email`, `password` with `select: false`, `role`: `'fan' \| 'admin'`) | `{ email: 1 }` unique | 1 doc per registered user |
| `Match` | Singleton authoritative match snapshot (`matchId: 'demo'`, `cycleId`, `lastSeq`, `predictionGuard`, bounded `state`) | `{ matchId: 1 }` unique | 1 doc per match (~12–15 KB) |
| `Ball` | Individual hot delivery records with monotonic `seq` and optional `commentary` | `{ matchId: 1, seq: 1 }` unique; `{ matchId: 1, cycleId: 1, inningsNumber: 1, overNumber: 1, seq: 1 }` | Bounded to **2 cycles** (current + immediately previous) |
| `BallArchive` | Gzip-compressed (`gzip-json-v1`) completed cycles preserving every field, exact timestamp, and commentary | `{ matchId: 1, cycleId: 1 }` unique; `{ matchId: 1, lastSeq: 1 }` unique; `{ matchId: 1, firstSeq: 1 }` unique | 1 doc per archived cycle (~4.5–5.5 KB BSON avg with commentary) |
| `SimulatorLease` | Distributed simulator ownership lock with explicit `expiresAt` and monotonic `fencingToken` | `{ leaseKey: 1 }` unique | 1 doc (`simulator:demo`) |
| `Prediction` | User over-run bucket picks (`"0-5"`, `"6-10"`, `"11+"`), status (`pending`/`settled`/`void`), points | `{ matchId: 1, cycleId: 1, innings: 1, over: 1, userId: 1 }` unique; `{ matchId: 1, cycleId: 1, innings: 1, over: 1, status: 1 }`; `{ matchId: 1, status: 1, userId: 1, points: 1 }` | Persistent user activity |
| `ChatMessage` | Immutable fan messages (`text` max 300 chars, server `createdAt`, `userId` ref) | `{ matchId: 1, createdAt: -1, _id: -1 }` | Persistent user activity |
| `CommentaryCache` | Validated LLM sentence templates per base key & version (`v7`), max 5 variations | `{ signature: 1, version: 1 }` unique; `{ version: 1, nextAttemptAt: 1 }` | Bounded (`11` base keys per version, `< 30 KB`) |
| `CommentaryJob` | Pending/retry queue for non-blocking AI commentary restart recovery | `{ matchId: 1, seq: 1 }` unique; `{ status: 1, nextAttemptAt: 1, seq: 1 }` | Deleted on completion (`~0` steady-state) |

---

## 3. Authentication & Server-Side RBAC

- **Password hashing:** `bcrypt` with 12 salt rounds; `password` uses `select: false` and is stripped via `toSafeUser()`.
- **JWT handling (`utils/jwt.js`):** HS256-only signing and verification (`JWT_SECRET` required in production, no hardcoded fallback).
- **Public signup (`POST /api/auth/signup`):** Always assigns `role: 'fan'`, ignoring any client-supplied `role`. Duplicate emails (case-insensitive) return `409` via MongoDB unique index.
- **Authorization (`middleware/auth.js`):** `authenticate` extracts `Authorization: Bearer <token>`, verifies signature/expiry, reloads the user from MongoDB (rejecting deleted users with `401`), and attaches DB-authoritative `{ id, name, email, role }`. `requireRole('admin')` protects `POST /api/matches/:id/simulate` (`401` unauthenticated, `403` fan).
- **Admin provisioning:** Handled exclusively through the manual CLI script `server/src/scripts/createAdmin.js` (`npm run create-admin`). It refuses duplicate admins or silent promotion of existing fan accounts.
- **Client session:** `AuthContext` stores only the JWT in `sessionStorage`, verifies via `GET /api/auth/me` on mount, clears tokens on `401`, and retains tokens with a retry banner during transient network errors.

---

## 4. Cricket Scoring Engine, Simulator & Transactional Persistence

### Pure Scoring Engine (`server/src/services/cricket/`)
Decoupled from Express, MongoDB, WebSockets, timers, AI, and randomness:
- Default T5 format: `matchId: 'demo'`, 5 overs/innings, 6 legal balls/over, 2 innings, 11 players/team (`MUM` vs `DEL`), 5-bowler rotation preventing consecutive overs.
- Outcomes: `dot`, `runs` (`1`, `2`, `3`, `4`, `6`), `wicket` (`bowled`/`caught`, optional `fielderId`), `wide`, `no_ball` (`batRuns`: `0, 1, 2, 3, 4, 6`).
- Pure `applyDelivery()` uses `structuredClone` (never mutates input), stores overs strictly as integer `legalBalls`, handles free hits (persisting across illegal deliveries, disallowing dismissals), rotates strike on odd runs and over ends, preserves pre-transition identities + `completedOverRuns`, and bounds `state` to `currentOverDeliveries` + `lastCompletedOver`.

### Transactional Delivery & Sequencing (`matchPersistence.js`)
- `persistDelivery()` executes inside a single MongoDB transaction (`majority` read/write concern, zero external side effects):
  1. Validates active `SimulatorLease` fencing token (prevents stale instances from writing).
  2. Reads `Match`, runs pure `applyDelivery()`, increments `lastSeq` monotonically (including wides/no-balls and across innings/cycles).
  3. Updates `Match` with optimistic guard `{ _id, cycleId, lastSeq }`.
  4. Inserts compact `Ball` document.
- Only **after** commit does `MatchSimulator` emit `'delivery'` to the WebSocket gateway, schedule AI commentary, and trigger prediction settlement.
- `startNextCycle()` atomically increments `cycleId` after match completion while keeping `matchId` and `lastSeq` monotonic.

### Hot Ball Storage & Compressed Archives (`ballArchive.js`)
- Keeps the current (`N`) and immediately previous (`N - 1`) cycles hot in `Ball`.
- Older completed cycles (`<= N - 2`) are verified for contiguous sequence integrity, compressed with async `node:zlib` (`gzip-json-v1`), round-trip verified, inserted into `BallArchive`, and deleted from `Ball` atomically (bounded to `maxCycles = 2` per pass, outside the cycle transition transaction so failures never stop simulation).
- `getBallsSince()` and `iterateBallsSince()` read `BallArchive` and hot `Ball` sequentially inside snapshot transactions (`readConcern: 'snapshot'`), preventing duplicates or gaps during concurrent archival.
- `attachBallCommentary(..., { onlyIfEmpty: true })` updates hot balls or safely recompresses the covering archive without overwriting existing AI commentary.

---

## 5. WebSocket Fan-out, Compact Payloads & Reconnect Recovery

Endpoint: **`/ws?matchId=<id>&since=<seq>`** (native `ws`, same HTTP port, public unauthenticated viewing, `since` defaults to `0`).

### Compact State Scopes (`server/src/websocket/messages.js`)
Every ball message preserves top-level `type: "ball"` (never clobbered by `ball.type`), increasing integer `seq`, `matchId`, `cycleId`, `inningsNumber`, `overNumber`, `timestamp`, `ball`, and `scoreboard`.

- **Ordinary live delivery (`stateScope: "partial"`):** Omits static `teams`, `config`, and `completedInnings`, and trims untouched `"yet_to_bat"` / unused players via `compactCurrentInnings()`. Cuts average live payload in production from **`10,477 B` → `4,044 B` (−61.4%)**.
- **Transition delivery (`stateScope: "full"`):** Innings completion, opening ball of innings 2, match completion, and `cycle_started` include complete authoritative `matchState`.
- **Historical replay (`matchDoc === null`):** Omits `stateScope`, `matchState`, and `currentInnings`.
- **Client merging (`client/src/hooks/useLiveMatch.js`):** Merges `partial` updates only when `cycleId`, `currentInningsNumber`, and required base state match; triggers a single `GET /api/matches/:id` snapshot only when missing/mismatched (never per ball).

### Race-Free Replay & Single-Serialization Broadcast (`wsServer.js`)
1. Registers each socket in `rooms.get(matchId)` in `'replaying'` mode **before** reading `Match.lastSeq`.
2. Streams missed balls via `iterateBallsSince(matchId, since, { maxSeq: upperSeq })`.
3. Buffers arriving live deliveries in `pendingBuffer` (`max 500`), drains/deduplicates overlapping sequences, backfills any gaps from MongoDB, and switches synchronously to `'live'` once empty.
4. `broadcastBall()` serializes each live message **once** per delivery and reuses the string across the room with zero DB queries.
5. `25s` ping/pong heartbeats terminate dead sockets; empty rooms are pruned immediately; `bufferedAmount > 1 MB` closes slow clients with retryable code `1013`.
6. Other room events (`commentary`, `chat_message`, `predictions_settled`, `leaderboard_update`, `cycle_started`) never alter `ball.seq`.

---

## 6. Predictions, Settlement & Live Leaderboard

- **Validation & locking (`predictionService.js`):** Accepts `{ innings, over, bucket }` (`"0-5"`, `"6-10"`, `"11+"`), derives `userId` from JWT and `cycleId` from MongoDB. Locking checks `currentOverDeliveries.length > 0` (including wides and no-balls, never solely `legalBalls`). Once the final over of innings 1 starts, `{ innings: 2, over: 1 }` opens immediately.
- **Race safety:** `submitPrediction()` performs `$inc: { predictionGuard: 1 }` on `Match` filtered by `{ _id, cycleId, lastSeq, status: 'in_progress' }` inside the same transaction as `Prediction.create()`, forcing a real WiredTiger write-write conflict against simultaneous deliveries or cycle transitions.
- **Idempotent settlement (`predictionSettlement.js`):** Runs post-broadcast via at most 3 bucket-scoped `updateMany` queries strictly filtered by `status: 'pending'` (exact = `10`, adjacent = `3`, miss = `0`). Partial overs ending mid-over (all-out / early chase) settle on actual accumulated `overRuns`; never-started overs are marked `void` (`0` pts). `recoverPendingPredictions()` runs on startup and cycle transitions across both hot and archived storage.
- **Leaderboard (`leaderboardService.js`):** Public `GET /api/matches/:id/leaderboard` aggregates settled predictions across all cycles of `matchId` using the covered index, projects only `User.name` via `$lookup`, and tie-breaks deterministically: `totalPoints desc → correctCount desc → predictionCount asc → name asc → userId asc`. After settlement changes state, `wsServer.js` broadcasts lightweight `predictions_settled` (no private records) and recomputes `leaderboard_update` **once per batch** with a monotonic generation guard.

---

## 7. Fan Chat, Moderation & Rolling Rate Limiter

Ordered pipeline on `POST /api/matches/:id/chat`:
1. **Authentication (`401`)** — Bearer JWT verified from DB.
2. **Validation (`400`)** — trimmed non-empty string, max `300` chars; strips spoofed identity/timestamp fields.
3. **Match check (`404`)** — verifies match exists before consuming quota.
4. **Rolling rate limiter (`429` + `Retry-After`)** — synchronous in-memory `SlidingWindowRateLimiter` (`5` messages / `10s` per user, bounded `10,000`-key LRU eviction). Enforced *before* AI moderation so throttled bursts never spend provider quota.
5. **AI moderation (`422` / `503`)** — `chatModeration.js` wraps untrusted text in `<untrusted_message>` delimiters (stripping closing-tag injection), evaluates English/Hindi/Hinglish via Cloudflare Workers AI (`max_tokens: 32`, `temperature: 0`, `8s` timeout), and accepts only strict `ALLOW` or `BLOCK`. Abuse returns `422` (never persisted/broadcast); errors/timeouts fail closed with `503`.
6. **Persistence (`201`) & WS broadcast** — stores `ChatMessage` (no TTL), emits `chat_message` once per match room. Broadcast errors never fail HTTP `201`.

---

## 8. AI Commentary & Ask the Match

Both features reuse the shared native-`fetch` client `server/src/services/ai/cloudflareClient.js` targeting `@cf/ibm-granite/granite-4.0-h-micro` with strict `AbortController` timeouts, sanitized `503` errors, and zero credential logging.

### Non-Blocking AI Commentary (`commentaryService.js`, `commentaryCache.js`, `commentaryWorker.js`)
- Generates **complete AI cricket sentence templates** (targeted few-shot prompts per base key) cached under **11 reusable base keys** (`COMMENTARY_CACHE_VERSION = 'v7'`, target `3` / max `5` validated variations) covering all **28 reachable T5 signatures**.
- Placeholder allowlist (`{batter}`, `{bowler}`, `{fielder}`, `{batRuns}`, `{extraRuns}`, `{totalRuns}`) and strict validation reject predictions, invented actions/player counts, baseball terminology, malformed placeholders, and reversed dismissals. Two narrow grammatical normalizations run before validation/caching (`runs_4`: `"for {bowler}"` → `"off {bowler}"`; `wicket_caught`: `"caught {fielder}"` → `"caught by {fielder}"`). Free-hit context is appended deterministically.
- `CommentaryWorker` runs strictly fire-and-forget after `emitDelivery()` with bounded concurrency (`2`), queue cap (`100`), `20s` timeout, exponential backoff retries, deferred `5m` recovery for transient errors, and persisted `CommentaryJob` restart recovery (deleted upon completion). Deterministic fallback text is never persisted or labeled as AI.
- After warm-up (`22.23` neurons measured in `v6`), steady-state commentary consumes **`0` Cloudflare neurons/day**.

### Ask the Match (`askMatchService.js`, `askController.js`)
- Public `POST /api/matches/:id/ask` returns exact `{ "answer": "..." }`.
- Prompt-injection-isolated `<untrusted_question>` classification requests strict JSON `{ intent, player, innings }` across 15 allowlisted intents + `unsupported` (`max_tokens: 48`, `temperature: 0`, `10s` timeout).
- Obvious speculative/off-topic/injection queries (`"Who will win?"`, `"Will Mumbai win?"`, weather, career history, secrets) are refused before calling Cloudflare. Unambiguous chase queries are rescued deterministically even if the LLM over-refuses them.
- **100%** of numbers, player names, ties, overs, run rates, boundaries, extras, recent deliveries, and match results are computed deterministically from live MongoDB `Match` + latest `12` current-cycle `Ball` records. Malformed model outputs or provider timeouts safely fall back to deterministic classification without inventing stats or returning `500`.

---

## 9. Accessibility, Responsive Design & Client Resilience

- **Single responsive layout tree:** Desktop (`>= 1024px`) renders a `65fr / 35fr` dashboard; mobile (`< 1024px`) uses fixed `MobileBottomNav` (`Live`, `Scorecard`, `Predict`, `Chat`, `Ask AI`) synced with `?tab=` so switching destinations keeps **one persistent WebSocket connection**.
- **Verified viewports:** Zero horizontal overflow and zero duplicate IDs across `320×568`, `360×800`, `375×667`, `390×844`, `412×915`, `768×1024`, `1024×768`, and `1440×900`.
- **Keyboard & screen-reader basics:** One semantic `<h1>` per active view (`sr-only` match heading on `MatchScoreboard`, visible `<h1>` on mobile sub-tabs and page-level `ErrorState`); no continuous `aria-live` spam on the ball-by-ball situation line; `ArrowLeft`/`ArrowRight`/`Home`/`End` + roving `tabindex` + `tabpanel` relationships on all 3 tablists; 4-arrow + `Space` roving `radiogroup` without auto-submit in `PredictionCard`; focus trap & `Escape` restoration on `LeaderboardModal` and desktop profile dropdown; `40–44px` mobile hit targets; `<caption class="sr-only">` + `th[scope="col"]` on scorecard tables; `prefers-reduced-motion: reduce` overrides.
- **Failure UX:** Dedicated loading skeletons, empty states, retryable error states, offline/reconnecting banners, inline chat `422`/`429` countdown/`503` banners, and Ask AI non-blocking draft preservation (clears immediately on submit, restores on error only if empty).

---

## 10. Failure Handling & Restart Recovery

- **Process restarts:** `Match` + `lastSeq` persist in Atlas; simulator resumes seamlessly via `SimulatorLease` failover; `recoverPendingPredictions()` settles/voids missed overs across hot and archived storage on startup; `CommentaryJob` resumes bounded pending AI jobs; `archiveEligibleCycles()` retries failed archival cycles without blocking deliveries.
- **Graceful shutdown (`SIGINT`/`SIGTERM`):** Stops HTTP server, waits for in-flight simulator tick/archive/settlement, releases `SimulatorLease`, stops `CommentaryWorker`, closes WebSocket clients (`1001`), and disconnects MongoDB inside a `10s` hard timeout.
- **External AI outages:** Chat moderation fails closed (`503`), Ask AI falls back to deterministic keyword parsing, and Commentary Worker backs off/retries — scoreboard, auth, predictions, and WebSockets remain completely unaffected.

---

## 11. WebSocket Performance Verification

Production URL: **`https://krikbuzz-live-2.deployinn.com`**

| Metric | Local Loopback (`50` clients, post-P1) | Task 12.3 Production (pre-P1, `20` balls) | Task 18.2 Production (pre-P1, `30` balls) | **Task 18.4 Production (latest, post-P1)** |
| --- | --- | --- | --- | --- |
| Connection success | `50/50` | `50/50` | `50/50` | **`50/50`** |
| Steady-state messages | `1,500/1,500` | `1,050/1,050` *(incl. overlap)* | `1,500/1,500` | **`1,500/1,500`** |
| Missing / Dup / Out-of-order | `0 / 0 / 0` | `0 / 0 / 0` | `0 / 0 / 0` | **`0 / 0 / 0`** |
| Reconnect recovery (`10` clients, `5`-ball gap) | `10/10` (avg `58.17 ms` post-open) | `10/10` | `10/10` | **`10/10` exact ordered** |
| Avg live payload | `4,333 B` | *(not measured)* | `10,477 B` (max `16,484 B`) | **`4,044 B`** *(prior post-P1 run)* |
| Avg fan-out spread | `7.23 ms` | `393.95 ms` | `680.69 ms` | **`286.25 ms`** |
| P95 / Max fan-out spread | `12.04` / `12.90 ms` | `1,702.01` / `3,072.08 ms` | `1,261.49` / `1,287.60 ms` | **`433.12` / `1,322.12 ms`** |
| Deliveries `> 1,000 ms` spread | `0 / 30` | *(overlap-affected)* | `6 / 30` | **`1 / 30` steady-state · `1 / 3` post-reconnect** |

**Important measurement distinction:**
- **Local loopback latency** shares one clock and measures true post-commit-to-socket receipt (`~14–21 ms` p50, `~53 ms` max at `2500ms` cadence).
- **Remote fan-out spread** measures first-to-last client arrival delta on one local machine (clock-independent), showing real improvement after payload optimization (`680.69 → 286.25 ms` avg, `1,261.49 → 433.12 ms` P95), with no significant client event-loop stalls.
- **True server-to-client latency** cannot be claimed solely from remote spread or unsynchronized cross-clock `clientEpoch - msg.timestamp` deltas. **Guaranteed 100% sub-second production delivery is not claimed.**

**Targeted critical-path optimizations (2026-12-23):**
- **`MatchSimulator.#runTick()` read-first lookup:** Reads existing match state via `getCurrentMatch()` (`.lean()`) and invokes `getOrCreateDemoMatch()` only when the document does not exist, eliminating one redundant `findOneAndUpdate` upsert write, schema validation, and full `createInitialMatchState()` allocation per tick (local 30-ball benchmark: `findAndModify:matches` `60 → 30`, −50%).
- **`iterateBallsSince()` hot-first replay fast path:** Queries hot `Ball` storage first inside the snapshot transaction and skips `BallArchive.findOne` whenever hot records cover the contiguous prefix starting at `cursor + 1` (local 10-client × 5-ball replay benchmark: `find:ballarchives` `10 → 0`, total DB commands `50 → 40`, −20%; replay time `45.84 → 31.91 ms`).
- **Broadcast-loop hygiene & opt-in diagnostics:** Removed `[...room]` shallow `Set` clones in `wsServer.js` (`ws` already enforces `TCP_NODELAY` via `socket.setNoDelay()`, cork/uncork per frame, and `perMessageDeflate: false`), and added `server/src/websocket/deliveryDiagnostics.js` (disabled by default, bounded monotonic timings, no public endpoint, no sensitive data; `sendCallbackMs` explicitly distinguished from remote client receipt).
- **Compact transition payloads (`stateScope: "transition"`, Task 24.2):** Replaced oversized `stateScope: "full"` broadcasts (e.g. production `18,863 B` match-completion burst caused by duplicating `completedInnings[1]` alongside `currentInnings`, static `teams`/`config`, `completedInnings[0].currentOverDeliveries`, and untouched players). End of innings 1 sends `completedInningsDelta` (`currentOverDeliveries: []`, participated players only) + compacted `currentInnings`; ball 1 of innings 2 uses `partial`; match completion sends final innings once in `currentInnings` (preserving Final Over deliveries); `cycle_started` sends compacted `currentInnings`. Local identical-fixture reductions: end of inn 1 `11,627 → 4,231 B` (−63.6%), inn 2 ball 1 `11,825 → 2,739 B` (−76.8%), match complete `17,644 → 4,241 B` (−76.0%), `cycle_started` `5,498 → 1,269 B` (−76.9%). Clients automatically refresh `GET /api/matches/:id` if static base state or prior completed innings are missing.

---

## 12. Storage Projection Through 31 January 2027 (39 Days from 2026-12-23)

| Collection | Basis | Daily Rate | Projected Total (39 Days) |
| --- | --- | --- | --- |
| `Match` + `SimulatorLease` + `CommentaryCache` | Bounded by schema | `0` | **`< 50 KB`** |
| `Ball` (hot, max 2 cycles) | Bounded retention | `0` steady | **`~80 KB` + indexes** |
| `BallArchive` (`gzip-json-v1`, no commentary) | **Measured** (41-day benchmark: `56.5 MiB`) | `~1.38 MiB/day` | **`~53.7 MiB`** |
| `BallArchive` (`gzip-json-v1`, short commentary) | **Measured** (41-day benchmark: `83.7 MiB`) | `~2.04 MiB/day` | **`~79.6 MiB`** |
| `BallArchive` (`gzip-json-v1`, 111-char unique commentary) | **Measured** (41-day benchmark: `106.2 MiB`) | `~2.59 MiB/day` | **`~101.0 MiB`** |
| `Prediction` (no TTL, intentional) | **Estimated** (`~400 B`/doc incl. indexes; 50 fans × 30 overs/day) | `~0.60 MiB/day` | **`~23 MiB`** *(assumption)* |
| `ChatMessage` (no TTL, intentional) | **Estimated** (`~280 B`/doc incl. index; 500 msgs/day) | `~0.14 MiB/day` | **`~5.3 MiB`** *(assumption)* |
| **Combined Atlas M0 (no WiredTiger compression assumed)** | Measured + estimated | **`~3.3 MiB/day`** | **`~129 MiB / 512 MiB` (~`25%`)** |

---

## 13. Engineering Trade-offs

| Choice | Reason | Trade-off |
| --- | --- | --- |
| **npm workspaces single repo + single origin** | Simple CI/Docker build, zero CORS complexity in prod, fast solo iteration. | Tighter deploy coupling than separate repos. |
| **Native `ws` over Socket.IO** | Tiny framing overhead, exact `/ws` contract, predictable sequence replay. | Manual heartbeats, room map, backoff, and gap recovery. |
| **Two-mode WS payloads (`partial`/`full`)** | Slashed average payload by `61.4%` without fragile per-field JSON patch complexity. | Clients sync once via REST if joining mid-innings without base state. |
| **Gzip cycle archives (`BallArchive`)** | Lossless, readable JSON history fitting 41+ days comfortably inside Atlas M0 without TTL deletion. | Replays/commentary updates on archived cycles require gunzip/re-gzip. |
| **Cloudflare AI template cache (`v7`)** | Keeps commentary effectively `0` neurons/day after warm-up while using real LLM wording. | Less per-ball phrasing spontaneity than uncached generation. |
| **LLM intent + deterministic DB answers** | Eliminates hallucinated stats for Ask the Match. | Supports structured match intents rather than open-ended essay generation. |

---

## 14. What Breaks First at 100,000 Concurrent Fans & Proposed Horizontal Scaling

In order of likely failure on the current single-instance architecture:

1. **Single Node.js process egress bandwidth & file descriptors / TLS termination:** Pushing `~4 KB/ball` every `2.5s` to `100,000` sockets equals **`~400 MB/s` (`~3.2 Gbps`)** burst egress per delivery — far exceeding one container/proxy.
2. **In-memory WebSocket rooms (`wsServer.js`):** Rooms live inside one process's heap; scaling horizontally breaks broadcasts unless events are distributed across instances.
3. **MongoDB Atlas M0 connection & read throughput:** Simultaneous reconnect storms (`100k` `Match.findOne` + snapshot replay transactions) and `leaderboard_update` aggregations will immediately exhaust M0 connections and IOPS.
4. **In-memory chat rate limiter (`chatRateLimiter.js`):** Per-process windows fail to enforce `5/10s` consistently once traffic splits across multiple nodes (and reset on restart).
5. **Cloudflare Workers AI daily quota:** `10,000` neurons/day supports ~`16k–25k` chat/Ask calls/day, not massive concurrent fan chat volume.

- **Proposed Future Scaling Path (Not Implemented):**
  - Place **Redis Pub/Sub** behind the existing `broadcastToMatch()` seam so a single simulator producer publishes committed balls once and `N` stateless WebSocket pods fan out to local rooms.
  - Replace `SlidingWindowRateLimiter` with a **Redis sorted-set Lua script** behind the existing `consume(key)` interface.
  - Coalesce/cache identical replay ranges `(matchId, fromSeq, toSeq)` and read-heavy snapshots/leaderboards briefly in Redis to shield MongoDB.
  - Move off Atlas M0 to a dedicated cluster with read replicas, add server-side post-commit broadcast metrics, and upgrade AI inference to a paid/autoscaled tier.

---

## 15. Offline Scorecard PWA Architecture (Bonus)

- **Manifest & Icons:** `client/public/manifest.webmanifest` (`display: "standalone"`, `#080D17` theme) with logo-matched `192×192`, `512×512`, `maskable 512×512`, and `180×180` PNG icons under `client/public/icons/`.
- **Build-Time Service Worker (`client/sw.js` + `client/vite.config.js`):** Emits `client/dist/sw.js` with a SHA-256 content-hashed `krikbuzz-shell-<hash>` cache listing HTML, hashed JS/CSS bundles, local Inter `.woff2` fonts, manifest, and icons. Registered in production only (`updateViaCache: 'none'`).
  - Navigation (`mode === 'navigate'`): network-first with cached `/index.html` fallback (supports offline refresh and direct `/?tab=scorecard`).
  - Static assets (`/assets/*`, `/icons/*`, `/manifest.webmanifest`): cache-first; only `res.ok && res.type === 'basic'` stored.
  - Strictly bypasses non-`GET`, `/api/*`, `/ws`, cross-origin, and `Authorization` requests. Outdated `krikbuzz-shell-*` caches are deleted on `activate`.
- **Bounded IndexedDB Scorecard Store (`client/src/utils/offlineScorecard.js`):** Single record (`latest:<matchId>`) in `krikbuzz-offline` / `scorecards`. Validates full reconstructed match state (never saves raw `partial`/`transition` WS frames), enforces monotonic `(cycleId, lastSeq)` writes, and strictly allowlists public scorecard fields only (zero tokens, emails, user records, chat, predictions, or AI prompts).
- **Reconnection:** Returning online from an offline snapshot triggers `useLiveMatch.initialize()` to fetch the authoritative REST snapshot (catching up across missed innings or complete cycle rollovers), replaces stale IndexedDB data, clears the offline banner, and attaches a single WebSocket stream. Online-only actions (predictions, chat, Ask AI) are disabled while offline without queuing.

---

## 16. Voice Ask the Match (Bonus)

- **Modules:** `client/src/utils/voiceSpeech.js` (feature detection, `en-IN` default, error mapping, cricket-aware TTS formatter), `client/src/hooks/useVoiceAsk.js` (recognition/synthesis lifecycle, single-dispatch final guard, cleanup on unmount/tab-hide/offline), and `client/src/components/ai/AskMatch.jsx` (mic, listening pill, cancel, Speak/Stop controls).
- **Data flow & privacy:** Activates `SpeechRecognition` / `webkitSpeechRecognition` only after explicit click. Stores zero audio and transmits zero raw audio to the backend — only finalized transcript text reaches `POST /api/matches/:id/ask`. Note that browser recognition may use the vendor's cloud service (not guaranteed local-only).
- **Pronunciation & UX:** Speaks answers via `speechSynthesis` **only** for voice-submitted questions (`"84/2"` → `"84 for 2"`, `"3.4 overs"` → `"3 point 4 overs"`, `"CRR"`/`"RRR"`/`"SR"`/`"WD"`/`"NB"`), leaving the displayed authoritative text untouched. Manual typing and suggestion chips never auto-speak. Unsupported browsers (e.g., Firefox) degrade cleanly to manual typing.
- **PWA cache inclusion:** Built frontend assets are hashed automatically into `client/dist/sw.js` by `krikbuzzPwaPlugin`.
