import { EventEmitter } from 'node:events';
import { env } from '../../config/env.js';
import Ball from '../../models/Ball.js';
import BallArchive from '../../models/BallArchive.js';
import CommentaryJob from '../../models/CommentaryJob.js';
import Match from '../../models/Match.js';
import { attachBallCommentary, decodeArchiveDocument } from '../ballArchive.js';
import { getCloudflareConfig } from './cloudflareClient.js';
import { commentaryCacheService } from './commentaryCache.js';
import { generateBallCommentary } from './commentaryService.js';

const DEFAULT_MAX_QUEUE_SIZE = 100;
const DEFAULT_RECOVERY_BATCH = 10;
const DEFAULT_RECOVERY_INTERVAL_MS = 10_000;
const BACKOFF_MS = [2_000, 6_000, 15_000, 30_000];

const computeBackoffMs = (attempt) =>
  BACKOFF_MS[Math.min(Math.max(0, attempt - 1), BACKOFF_MS.length - 1)];

const sanitizeReason = (error) => {
  const raw = error?.aiReason || error?.reason || error?.name || 'generation_failed';
  return String(raw).replace(/[^a-zA-Z0-9_:-]/g, '').slice(0, 64) || 'generation_failed';
};

const loadBallBySeq = async (matchId, seq) => {
  const hotBall = await Ball.findOne({ matchId, seq }).lean();
  if (hotBall) {
    return hotBall;
  }

  const archiveDoc = await BallArchive.findOne({
    matchId,
    firstSeq: { $lte: seq },
    lastSeq: { $gte: seq },
  }).lean();
  if (!archiveDoc) {
    return null;
  }

  const decoded = await decodeArchiveDocument(archiveDoc);
  return decoded.find((b) => b.seq === seq) || null;
};

/**
 * Bounded, non-blocking asynchronous worker for per-ball AI commentary.
 *
 * Guarantees:
 * - Never awaited in scoring transactions, simulator ticks, or ball broadcasts.
 * - Deduplicates active jobs by `${matchId}:${seq}` and atomically persists via
 *   `attachBallCommentary(..., { onlyIfEmpty: true })` so retries or out-of-order
 *   responses never overwrite valid commentary or unrelated deliveries.
 * - Bounds RAM usage (`maxQueueSize`) and concurrency (`maxConcurrency`).
 * - Persists pending/retry jobs in `CommentaryJob` for bounded restart recovery
 *   without backfilling historical pre-feature deliveries.
 */
export class CommentaryWorker extends EventEmitter {
  constructor({
    enabled = env.aiCommentaryEnabled,
    maxConcurrency = env.aiCommentaryConcurrency,
    maxRetries = env.aiCommentaryMaxRetries,
    timeoutMs = env.aiCommentaryTimeoutMs,
    maxQueueSize = DEFAULT_MAX_QUEUE_SIZE,
    recoveryIntervalMs = DEFAULT_RECOVERY_INTERVAL_MS,
    generator = undefined,
    cacheService = undefined,
    isConfigured = () => getCloudflareConfig().configured,
    attachFn = attachBallCommentary,
    backoffFn = computeBackoffMs,
  } = {}) {
    super();
    this.enabled = enabled;
    this.maxConcurrency = maxConcurrency;
    this.maxRetries = maxRetries;
    this.timeoutMs = timeoutMs;
    this.maxQueueSize = maxQueueSize;
    this.recoveryIntervalMs = recoveryIntervalMs;
    // Use semantic cache by default when no custom direct generator is injected
    this.cacheService = cacheService ?? (generator ? null : commentaryCacheService);
    this.generator = generator ?? generateBallCommentary;
    this.isConfigured = isConfigured;
    this.attachFn = attachFn;
    this.backoffFn = backoffFn;

    this.queue = [];
    this.inFlightKeys = new Set();
    this.schedulingKeys = new Set();
    this.activeWorkers = 0;
    this.activePromises = new Set();
    this.recoveryTimer = null;
    this.recovering = false;
    this.started = false;
    this.stopped = false;
    this.playerNameMaps = new Map();

    this.metrics = {
      generated: 0,
      failed: 0,
      skipped: 0,
      promptTokens: 0,
      completionTokens: 0,
      estimatedNeurons: 0,
    };
  }

  onCommentary(listener) {
    this.on('commentary', listener);
    return () => this.off('commentary', listener);
  }

  emitCommentary(payload) {
    for (const listener of this.listeners('commentary')) {
      try {
        listener(payload);
      } catch (error) {
        console.warn('[Commentary] Listener error:', sanitizeReason(error));
      }
    }
  }

  canRun() {
    return this.enabled && this.started && !this.stopped && this.isConfigured();
  }

  start() {
    this.stopped = false;
    if (!this.enabled || !this.isConfigured()) {
      this.started = false;
      return false;
    }
    this.started = true;

    if (!this.recoveryTimer && this.recoveryIntervalMs > 0) {
      this.recoveryTimer = setInterval(() => {
        void this.recoverPendingJobs({ limit: DEFAULT_RECOVERY_BATCH });
      }, this.recoveryIntervalMs);
      if (typeof this.recoveryTimer.unref === 'function') {
        this.recoveryTimer.unref();
      }
    }

    return true;
  }

  /**
   * Fire-and-forget entry point invoked strictly AFTER a delivery commits
   * and the ball WebSocket event has already been emitted.
   */
  schedule(committed) {
    const ball = committed?.ball;
    if (!ball || !ball.matchId || !Number.isInteger(ball.seq)) {
      return false;
    }
    if (!this.canRun()) {
      return false;
    }

    const key = `${ball.matchId}:${ball.seq}`;
    if (ball.commentary || this.inFlightKeys.has(key) || this.schedulingKeys.has(key)) {
      return false;
    }

    // Reserve synchronously to eliminate duplicate schedule races before DB upsert completes
    this.schedulingKeys.add(key);
    void this.#persistJobAndEnqueue(ball).finally(() => {
      this.schedulingKeys.delete(key);
    });
    return true;
  }

  async #persistJobAndEnqueue(ball) {
    const key = `${ball.matchId}:${ball.seq}`;
    try {
      await CommentaryJob.findOneAndUpdate(
        { matchId: ball.matchId, seq: ball.seq },
        {
          $setOnInsert: {
            matchId: ball.matchId,
            cycleId: ball.cycleId,
            seq: ball.seq,
            status: 'pending',
            attempts: 0,
            nextAttemptAt: new Date(),
          },
        },
        { upsert: true, returnDocument: 'after' }
      );
    } catch (error) {
      // Duplicate key races are benign
      if (error?.code !== 11000) {
        console.warn('[Commentary] Job enqueue warning:', sanitizeReason(error));
        return;
      }
    }

    if (this.stopped || this.inFlightKeys.has(key)) {
      return;
    }

    if (this.queue.length >= this.maxQueueSize) {
      // Keep job persisted as pending in MongoDB; bounded recovery picks it up later
      return;
    }

    this.inFlightKeys.add(key);
    this.queue.push({ matchId: ball.matchId, cycleId: ball.cycleId, seq: ball.seq, ball });
    this.#drain();
  }

  #drain() {
    while (
      !this.stopped &&
      this.activeWorkers < this.maxConcurrency &&
      this.queue.length > 0
    ) {
      const task = this.queue.shift();
      this.activeWorkers += 1;
      const promise = this.#processTask(task).finally(() => {
        this.activeWorkers -= 1;
        this.activePromises.delete(promise);
        this.inFlightKeys.delete(`${task.matchId}:${task.seq}`);
        this.#drain();
      });
      this.activePromises.add(promise);
    }
  }

  async #resolvePlayerNames(matchId, ball) {
    let map = this.playerNameMaps.get(matchId);
    if (!map) {
      const matchDoc = await Match.findOne({ matchId }).select('state.teams').lean();
      map = {};
      for (const team of Object.values(matchDoc?.state?.teams || {})) {
        for (const player of team.players || []) {
          map[player.id] = player.name;
        }
      }
      if (Object.keys(map).length > 0) {
        this.playerNameMaps.set(matchId, map);
      }
    }
    return {
      batter: (ball?.batterId && map[ball.batterId]) || 'the batter',
      bowler: (ball?.bowlerId && map[ball.bowlerId]) || 'the bowler',
      fielder: (ball?.dismissal?.fielderId && map[ball.dismissal.fielderId]) || 'the fielder',
    };
  }

  async #processTask({ matchId, cycleId, seq, ball: providedBall }) {
    try {
      const ball = providedBall || (await loadBallBySeq(matchId, seq));
      if (!ball) {
        await CommentaryJob.deleteOne({ matchId, seq });
        this.metrics.skipped += 1;
        return;
      }

      if (ball.commentary) {
        await CommentaryJob.deleteOne({ matchId, seq });
        this.metrics.skipped += 1;
        return;
      }

      const job = await CommentaryJob.findOneAndUpdate(
        { matchId, seq, status: 'pending' },
        { $inc: { attempts: 1 } },
        { returnDocument: 'after' }
      ).lean();

      if (!job) {
        // Already completed/failed or handled elsewhere
        return;
      }

      let generated;
      try {
        const playerNames = this.cacheService
          ? await this.#resolvePlayerNames(matchId, ball)
          : {};
        const opts = {
          timeoutMs: this.timeoutMs,
          retryReason: job.attempts > 1 ? job.lastErrorReason : null,
          playerNames,
        };
        generated = this.cacheService
          ? await this.cacheService.getOrFillVariation(ball, opts)
          : await this.generator(ball, opts);
      } catch (error) {
        await this.#handleFailure(matchId, seq, job.attempts, sanitizeReason(error));
        return;
      }

      if (generated?.usage) {
        this.metrics.promptTokens += generated.usage.promptTokens || 0;
        this.metrics.completionTokens += generated.usage.completionTokens || 0;
      }
      if (Number.isFinite(generated?.estimatedNeurons)) {
        this.metrics.estimatedNeurons = Number(
          (this.metrics.estimatedNeurons + generated.estimatedNeurons).toFixed(6)
        );
      }

      if (!generated?.valid || !generated?.commentary) {
        await this.#handleFailure(
          matchId,
          seq,
          job.attempts,
          sanitizeReason({ reason: generated?.reason || 'invalid_commentary' })
        );
        return;
      }

      const attached = await this.attachFn(matchId, seq, generated.commentary, {
        onlyIfEmpty: true,
      });

      await CommentaryJob.deleteOne({ matchId, seq });

      if (attached?.updated) {
        this.metrics.generated += 1;
        this.emitCommentary({
          matchId,
          cycleId: attached.cycleId ?? ball.cycleId ?? cycleId,
          seq,
          commentary: attached.commentary,
        });
      } else {
        this.metrics.skipped += 1;
      }
    } catch (error) {
      console.warn('[Commentary] Worker error:', sanitizeReason(error));
    }
  }

  async #handleFailure(matchId, seq, attempts, reason) {
    this.metrics.failed += 1;
    const exhausted = attempts > this.maxRetries;

    if (exhausted) {
      await CommentaryJob.updateOne(
        { matchId, seq },
        {
          $set: {
            status: 'failed',
            lastErrorReason: reason,
          },
        }
      );
      return;
    }

    const delayMs = this.backoffFn(attempts);
    await CommentaryJob.updateOne(
      { matchId, seq },
      {
        $set: {
          status: 'pending',
          lastErrorReason: reason,
          nextAttemptAt: new Date(Date.now() + delayMs),
        },
      }
    );
  }

  /**
   * Picks up a bounded batch of persisted due `pending` jobs (restart recovery
   * and retry backoff) without ever querying historical pre-feature deliveries.
   */
  async recoverPendingJobs({ limit = DEFAULT_RECOVERY_BATCH } = {}) {
    if (!this.canRun() || this.recovering) {
      return 0;
    }

    const availableSlots = Math.max(0, this.maxQueueSize - this.queue.length);
    const take = Math.min(limit, availableSlots);
    if (take <= 0) {
      return 0;
    }

    this.recovering = true;
    let enqueued = 0;

    try {
      const jobs = await CommentaryJob.find({
        status: 'pending',
        nextAttemptAt: { $lte: new Date() },
      })
        .sort({ nextAttemptAt: 1, seq: 1 })
        .limit(take)
        .lean();

      for (const job of jobs) {
        const key = `${job.matchId}:${job.seq}`;
        if (this.inFlightKeys.has(key)) {
          continue;
        }
        this.inFlightKeys.add(key);
        this.queue.push({
          matchId: job.matchId,
          cycleId: job.cycleId,
          seq: job.seq,
          ball: null,
        });
        enqueued += 1;
      }

      if (enqueued > 0) {
        this.#drain();
      }
    } catch (error) {
      console.warn('[Commentary] Recovery warning:', sanitizeReason(error));
    } finally {
      this.recovering = false;
    }

    return enqueued;
  }

  getMetrics() {
    return {
      ...this.metrics,
      queueSize: this.queue.length,
      inFlight: this.inFlightKeys.size,
      activeWorkers: this.activeWorkers,
      cache: this.cacheService ? this.cacheService.getMetrics() : null,
    };
  }

  async stop({ graceMs = 3000 } = {}) {
    this.started = false;
    this.stopped = true;
    if (this.recoveryTimer) {
      clearInterval(this.recoveryTimer);
      this.recoveryTimer = null;
    }
    this.queue.length = 0;
    this.schedulingKeys.clear();

    if (this.activePromises.size > 0) {
      let timer = null;
      await Promise.race([
        Promise.allSettled([...this.activePromises]),
        new Promise((resolve) => {
          timer = setTimeout(resolve, graceMs);
          if (typeof timer.unref === 'function') {
            timer.unref();
          }
        }),
      ]);
      if (timer) clearTimeout(timer);
    }

    if (this.cacheService?.waitForBackgroundFills) {
      await this.cacheService.waitForBackgroundFills(Math.min(1000, graceMs));
    }
  }
}

export const commentaryWorker = new CommentaryWorker();
export const onCommentaryCreated = (listener) => commentaryWorker.onCommentary(listener);
