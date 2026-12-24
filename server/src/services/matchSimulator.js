import crypto from 'node:crypto';
import { EventEmitter } from 'node:events';
import { generateDeliveryOutcome } from './deliveryGenerator.js';
import {
  DEMO_MATCH_ID,
  archiveEligibleCycles,
  getCurrentMatch,
  getOrCreateDemoMatch,
  persistDelivery,
  startNextCycle,
} from './matchPersistence.js';
import {
  DEFAULT_LEASE_DURATION_MS,
  acquireOrRenewLease,
  releaseLease,
} from './simulatorLease.js';
import {
  recoverPendingPredictions,
  settlePredictionsForDelivery,
} from './predictions/predictionSettlement.js';
import { commentaryWorker } from './ai/commentaryWorker.js';
import { inningsSummaryWorker } from './ai/inningsSummaryService.js';
import { wicketPushService } from './push/wicketPushService.js';

const DEFAULT_INTERVAL_MS = 2500;
const ERROR_RETRY_MS = 2000;

const sanitizeMessage = (error) =>
  (error?.message || 'Unknown simulator error').replace(
    /mongodb(?:\+srv)?:\/\/\S+/gi,
    '[REDACTED_MONGODB_URI]'
  );

/**
 * Continuous drift-aware cricket match simulator with MongoDB-backed lease
 * ownership and a post-commit EventEmitter interface for future WebSocket
 * broadcasting and asynchronous AI commentary.
 */
export class MatchSimulator extends EventEmitter {
  constructor({
    matchId = DEMO_MATCH_ID,
    intervalMs = DEFAULT_INTERVAL_MS,
    leaseDurationMs = Math.max(intervalMs * 4, DEFAULT_LEASE_DURATION_MS),
    ownerId = crypto.randomUUID(),
    rng = Math.random,
    weights = undefined,
    deliveryGenerator = generateDeliveryOutcome,
    diagnostics = null,
  } = {}) {
    super();
    this.matchId = matchId;
    this.intervalMs = intervalMs;
    this.leaseDurationMs = leaseDurationMs;
    this.leaseKey = `simulator:${matchId}`;
    this.ownerId = ownerId;
    this.rng = rng;
    this.weights = weights;
    this.deliveryGenerator = deliveryGenerator;
    this.diagnostics = diagnostics;

    this.running = false;
    this.timer = null;
    this.nextTargetTime = 0;
    this.inFlightTick = null;
    this.inFlightArchive = null;
    this.inFlightSettlement = null;
    this.needsSettlementRecovery = false;
    this.activeLease = null;
  }

  onDelivery(listener) {
    this.on('delivery', listener);
    return () => this.off('delivery', listener);
  }

  onCycleStarted(listener) {
    this.on('cycleStarted', listener);
    return () => this.off('cycleStarted', listener);
  }

  emitDelivery(eventPayload) {
    for (const listener of this.listeners('delivery')) {
      try {
        listener(eventPayload);
      } catch (listenerError) {
        console.warn('[Simulator] Delivery listener error:', sanitizeMessage(listenerError));
      }
    }
  }

  emitCycleStarted(matchDoc) {
    for (const listener of this.listeners('cycleStarted')) {
      try {
        listener(matchDoc);
      } catch (listenerError) {
        console.warn('[Simulator] Cycle listener error:', sanitizeMessage(listenerError));
      }
    }
  }

  triggerBackgroundSettlement(committed = null) {
    const ball = committed?.ball || committed?.delivery;
    const shouldSettleBall = Boolean(ball && (ball.isOverComplete || ball.isInningsComplete));

    if (!shouldSettleBall && !this.needsSettlementRecovery) {
      return;
    }

    if (this.inFlightSettlement) {
      this.needsSettlementRecovery = true;
      return;
    }

    const work = shouldSettleBall && !this.needsSettlementRecovery
      ? settlePredictionsForDelivery(committed)
      : recoverPendingPredictions(this.matchId);

    this.needsSettlementRecovery = false;
    this.inFlightSettlement = work
      .catch((error) => {
        this.needsSettlementRecovery = true;
        console.warn('[Simulator] Deferred prediction settlement failed:', sanitizeMessage(error));
      })
      .finally(() => {
        this.inFlightSettlement = null;
      });
  }

  triggerBackgroundArchive() {
    if (this.inFlightArchive) {
      return;
    }

    this.inFlightArchive = archiveEligibleCycles(this.matchId)
      .catch((error) => {
        console.warn('[Simulator] Deferred archive failed:', sanitizeMessage(error));
      })
      .finally(() => {
        this.inFlightArchive = null;
      });
  }

  /**
   * Starts the drift-aware simulator loop. Safe against duplicate calls.
   */
  start() {
    if (this.running) {
      return false;
    }

    this.running = true;
    this.nextTargetTime = Date.now();
    this.#scheduleNext(0);
    return true;
  }

  #scheduleNext(delayMs) {
    if (!this.running) {
      return;
    }
    if (this.timer) {
      clearTimeout(this.timer);
    }

    const safeDelay = Math.max(0, Math.round(delayMs));
    this.timer = setTimeout(() => {
      this.timer = null;
      this.inFlightTick = this.#runTick()
        .catch((error) => {
          console.warn('[Simulator] Tick error:', sanitizeMessage(error));
          return { delayOverrideMs: ERROR_RETRY_MS };
        })
        .then((tickResult) => {
          this.inFlightTick = null;
          if (!this.running) {
            return;
          }

          if (tickResult?.delayOverrideMs) {
            this.nextTargetTime = Date.now() + tickResult.delayOverrideMs;
            this.#scheduleNext(tickResult.delayOverrideMs);
            return;
          }

          const now = Date.now();
          this.nextTargetTime += this.intervalMs;
          if (this.nextTargetTime <= now) {
            // Avoid burst catch-up if event loop or DB stalled; keep steady cadence
            this.nextTargetTime = now + this.intervalMs;
          }
          this.#scheduleNext(this.nextTargetTime - now);
        });
    }, safeDelay);

    if (typeof this.timer.unref === 'function') {
      this.timer.unref();
    }
  }

  async #runTick() {
    if (!this.running) {
      return {};
    }

    const tickStartMs = this.diagnostics ? this.diagnostics.now() : 0;

    const leaseOutcome = await acquireOrRenewLease({
      leaseKey: this.leaseKey,
      ownerId: this.ownerId,
      durationMs: this.leaseDurationMs,
    });

    if (!leaseOutcome.acquired) {
      this.activeLease = null;
      return { skipped: 'lease_held_by_other' };
    }

    this.activeLease = leaseOutcome.lease;

    // Fast path: avoid per-tick full initial-state allocation and upsert write once match exists
    let matchDoc = await getCurrentMatch(this.matchId);
    if (!matchDoc && this.matchId === DEMO_MATCH_ID) {
      matchDoc = await getOrCreateDemoMatch();
    }

    if (!matchDoc) {
      return { skipped: 'match_not_found' };
    }

    if (matchDoc.status === 'completed' || matchDoc.state?.status === 'completed') {
      matchDoc = await startNextCycle(this.matchId, { autoArchive: false });
      this.emitCycleStarted(matchDoc);
      // Recover any missed settlements from the previous cycle and archive off the critical path
      this.needsSettlementRecovery = true;
      this.triggerBackgroundSettlement(null);
      this.triggerBackgroundArchive();
    }

    const outcome = this.deliveryGenerator(matchDoc.state, {
      rng: this.rng,
      weights: this.weights,
    });

    if (this.diagnostics) {
      this.diagnostics.recordTickPrep(this.diagnostics.now() - tickStartMs);
    }

    try {
      const persistStartMs = this.diagnostics ? this.diagnostics.now() : 0;
      const committed = await persistDelivery(this.matchId, outcome, {
        lease: {
          leaseKey: this.activeLease.leaseKey,
          ownerId: this.activeLease.ownerId,
          fencingToken: this.activeLease.fencingToken,
        },
      });
      if (this.diagnostics) {
        const commitEndMs = this.diagnostics.now();
        this.diagnostics.recordPersistence(commitEndMs - persistStartMs);
        this.diagnostics.markCommitted(committed.ball.seq, commitEndMs);
      }

      this.emitDelivery(committed);
      // Schedule non-blocking AI commentary, innings summary & wicket push alerts after ball broadcast
      commentaryWorker.schedule(committed);
      inningsSummaryWorker.schedule(committed);
      wicketPushService.schedule(committed);
      // Settle completed overs / void unstarted overs off the WebSocket broadcast path
      this.triggerBackgroundSettlement(committed);
      return { committed };
    } catch (error) {
      // If an admin triggered a delivery concurrently and finished the match, or
      // if ownership changed, retry smoothly on the next scheduled tick.
      if (error?.statusCode === 409) {
        if (/lease lost/i.test(error.message)) {
          this.activeLease = null;
        }
        return { skipped: 'conflict', delayOverrideMs: Math.min(250, this.intervalMs) };
      }
      if (/completed/i.test(error?.message || '')) {
        return { skipped: 'completed_race', delayOverrideMs: Math.min(250, this.intervalMs) };
      }
      throw error;
    }
  }

  /**
   * Executes one immediate tick directly (useful for deterministic unit tests
   * and manual verification without waiting on timers).
   */
  async runSingleTick() {
    if (this.inFlightTick) {
      await this.inFlightTick;
    }
    const previousRunning = this.running;
    this.running = true;
    try {
      return await this.#runTick();
    } finally {
      this.running = previousRunning;
    }
  }

  async stop() {
    this.running = false;
    if (this.timer) {
      clearTimeout(this.timer);
      this.timer = null;
    }

    if (this.inFlightTick) {
      try {
        await this.inFlightTick;
      } catch {
        // Error already handled inside tick runner
      }
    }

    if (this.inFlightArchive) {
      try {
        await this.inFlightArchive;
      } catch {
        // Deferred archive errors leave hot docs intact for future retry
      }
    }

    if (this.inFlightSettlement) {
      try {
        await this.inFlightSettlement;
      } catch {
        // Pending predictions remain intact for startup recovery
      }
    }

    if (this.activeLease) {
      try {
        await releaseLease({
          leaseKey: this.leaseKey,
          ownerId: this.ownerId,
        });
      } catch (error) {
        console.warn('[Simulator] Lease release warning:', sanitizeMessage(error));
      }
      this.activeLease = null;
    }
  }
}

export const demoSimulator = new MatchSimulator({
  matchId: DEMO_MATCH_ID,
});
