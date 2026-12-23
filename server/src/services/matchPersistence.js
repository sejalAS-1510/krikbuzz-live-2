import mongoose from 'mongoose';
import Match from '../models/Match.js';
import Ball from '../models/Ball.js';
import BallArchive from '../models/BallArchive.js';
import { AppError } from '../utils/AppError.js';
import {
  DEFAULT_MAX_CYCLES_PER_PASS,
  archiveCompletedCycle,
  archiveEligibleCycles,
  attachBallCommentary,
  decodeArchiveDocument,
} from './ballArchive.js';
import {
  MATCH_STATUS,
  applyDelivery,
  createInitialMatchState,
} from './cricket/index.js';
import { assertLeaseHeldInSession } from './simulatorLease.js';

export {
  archiveCompletedCycle,
  archiveEligibleCycles,
  attachBallCommentary,
};

export const DEMO_MATCH_ID = 'demo';
export const CURRENT_CONFIG_VERSION = 1;

const normalizeMatchId = (matchId) => {
  if (typeof matchId !== 'string' || matchId.trim().length === 0) {
    throw new AppError('matchId must be a non-empty string.', 400);
  }
  return matchId.trim();
};

const assertNonNegativeInteger = (value, fieldName) => {
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 0) {
    throw new AppError(`${fieldName} must be a non-negative integer.`, 400);
  }
};

const isDuplicateKeyError = (error) =>
  error?.code === 11000 || error?.cause?.code === 11000;

/**
 * Ensures the singleton public demo match document exists without overwriting
 * existing state across restarts or concurrent initialization requests.
 */
export const getOrCreateDemoMatch = async (configOverrides = {}) => {
  const initialState = createInitialMatchState({
    ...configOverrides,
    matchId: DEMO_MATCH_ID,
  });

  try {
    const match = await Match.findOneAndUpdate(
      { matchId: DEMO_MATCH_ID },
      {
        $setOnInsert: {
          matchId: DEMO_MATCH_ID,
          cycleId: 1,
          lastSeq: 0,
          configVersion: CURRENT_CONFIG_VERSION,
          status: initialState.status,
          state: initialState,
        },
      },
      {
        upsert: true,
        returnDocument: 'after',
        runValidators: true,
      }
    ).lean();

    return match;
  } catch (error) {
    // Under concurrent first-time initialization, a duplicate key error means
    // another request created the document first; return that authoritative doc.
    if (isDuplicateKeyError(error)) {
      const existing = await Match.findOne({ matchId: DEMO_MATCH_ID }).lean();
      if (existing) {
        return existing;
      }
    }
    throw error;
  }
};

/**
 * Returns the authoritative current match document or null if not found.
 */
export const getCurrentMatch = async (matchId = DEMO_MATCH_ID) => {
  const normalizedId = normalizeMatchId(matchId);
  return Match.findOne({ matchId: normalizedId }).lean();
};

/**
 * Atomically applies a deterministic delivery outcome using the pure scoring
 * engine, increments match.lastSeq, persists the compact Ball document, and
 * updates Match.state inside a single MongoDB transaction.
 *
 * Note: Distributed simulator ownership across multiple Node.js instances will
 * require separate leader-election/lease coordination in a future task.
 */
export const persistDelivery = async (matchId, outcome, options = {}) => {
  const normalizedId = normalizeMatchId(matchId);
  const { lease = null } = options || {};
  const session = await mongoose.startSession();
  let committedResult = null;

  try {
    await session.withTransaction(
      async () => {
        committedResult = null;

        // Fencing guard: stale simulator owners cannot commit after losing ownership
        if (lease) {
          const leaseStillValid = await assertLeaseHeldInSession(lease, session);
          if (!leaseStillValid) {
            throw new AppError('Simulator ownership lease lost; delivery aborted.', 409);
          }
        }

        const matchDoc = await Match.findOne({ matchId: normalizedId }).session(session);
        if (!matchDoc) {
          throw new AppError(`Match "${normalizedId}" not found.`, 404);
        }

        // Pure scoring computation (no external side effects)
        const { state: nextState, delivery } = applyDelivery(matchDoc.state, outcome);
        const nextSeq = matchDoc.lastSeq + 1;

        // Optimistic concurrency guard prevents applying deliveries to stale state
        const updatedMatch = await Match.findOneAndUpdate(
          {
            _id: matchDoc._id,
            cycleId: matchDoc.cycleId,
            lastSeq: matchDoc.lastSeq,
          },
          {
            $set: {
              state: nextState,
              status: nextState.status,
              lastSeq: nextSeq,
            },
          },
          {
            session,
            returnDocument: 'after',
            runValidators: true,
          }
        );

        if (!updatedMatch) {
          throw new AppError('Concurrent match update conflict; delivery aborted.', 409);
        }

        const ballPayload = {
          matchId: normalizedId,
          cycleId: matchDoc.cycleId,
          seq: nextSeq,
          inningsNumber: delivery.inningsNumber,
          overNumber: delivery.overNumber,
          type: delivery.type,
          isLegalDelivery: delivery.isLegalDelivery,
          batterId: delivery.batterId,
          bowlerId: delivery.bowlerId,
          batRuns: delivery.batRuns,
          extraRuns: delivery.extraRuns,
          totalRuns: delivery.totalRuns,
          isWicket: delivery.isWicket,
          dismissal: delivery.dismissal,
          isFreeHit: delivery.isFreeHit,
          grantsFreeHit: delivery.grantsFreeHit,
          scoreAfter: delivery.scoreAfter,
          wicketsAfter: delivery.wicketsAfter,
          legalBallsAfter: delivery.legalBallsAfter,
          oversAfter: delivery.oversAfter,
          runRateAfter: delivery.runRateAfter,
          overRuns: delivery.overRuns,
          completedOverRuns: delivery.completedOverRuns,
          isOverComplete: delivery.isOverComplete,
          isInningsComplete: delivery.isInningsComplete,
          isMatchComplete: delivery.isMatchComplete,
          commentary: null,
          timestamp: new Date(),
        };

        const [createdBall] = await Ball.create([ballPayload], { session });

        committedResult = {
          match: updatedMatch.toObject(),
          ball: createdBall.toObject(),
          delivery: {
            ...delivery,
            cycleId: matchDoc.cycleId,
            seq: nextSeq,
            timestamp: createdBall.timestamp,
          },
        };
      },
      {
        readConcern: { level: 'majority' },
        writeConcern: { w: 'majority' },
      }
    );

    if (!committedResult) {
      throw new AppError('Delivery transaction did not produce a committed result.', 500);
    }

    return committedResult;
  } finally {
    await session.endSession();
  }
};

/**
 * Retrieves deliveries strictly after `since` (optionally bounded by `options.maxSeq`)
 * ordered ascending by `seq`, seamlessly merging archived and hot deliveries within
 * a single snapshot transaction so concurrent archival can never drop or duplicate a ball.
 */
export const getBallsSince = async (matchId, since = 0, options = {}) => {
  const normalizedId = normalizeMatchId(matchId);
  assertNonNegativeInteger(since, 'since');

  let maxSeq = null;
  if (options && options.maxSeq !== undefined && options.maxSeq !== null) {
    assertNonNegativeInteger(options.maxSeq, 'maxSeq');
    maxSeq = options.maxSeq;
    if (maxSeq <= since) {
      return [];
    }
  }

  const session = await mongoose.startSession();
  let merged = [];

  try {
    await session.withTransaction(
      async () => {
        merged = [];

        const archiveQuery = {
          matchId: normalizedId,
          lastSeq: { $gt: since },
        };
        if (maxSeq !== null) {
          archiveQuery.firstSeq = { $lte: maxSeq };
        }

        const hotQuery = {
          matchId: normalizedId,
          seq: { $gt: since },
        };
        if (maxSeq !== null) {
          hotQuery.seq.$lte = maxSeq;
        }

        // Execute queries sequentially: replica-set transactions disallow parallel ops on one session
        const archives = await BallArchive.find(archiveQuery)
          .sort({ firstSeq: 1 })
          .session(session)
          .lean();
        const hotBalls = await Ball.find(hotQuery).sort({ seq: 1 }).session(session).lean();

        const bySeq = new Map();

        for (const archive of archives) {
          const decoded = await decodeArchiveDocument(archive);
          for (const ball of decoded) {
            if (ball.seq > since && (maxSeq === null || ball.seq <= maxSeq)) {
              if (bySeq.has(ball.seq)) {
                throw new AppError(
                  `Duplicate delivery sequence ${ball.seq} detected across archives.`,
                  500
                );
              }
              bySeq.set(ball.seq, ball);
            }
          }
        }

        for (const ball of hotBalls) {
          if (ball.seq > since && (maxSeq === null || ball.seq <= maxSeq)) {
            if (bySeq.has(ball.seq)) {
              throw new AppError(
                `Duplicate delivery sequence ${ball.seq} detected between archive and hot storage.`,
                500
              );
            }
            bySeq.set(ball.seq, ball);
          }
        }

        merged = [...bySeq.values()].sort((a, b) => a.seq - b.seq);
      },
      {
        readConcern: { level: 'snapshot' },
      }
    );

    return merged;
  } finally {
    await session.endSession();
  }
};

/**
 * Memory-efficient batched async iterator for large historical HTTP or WebSocket
 * replays. Yields arrays of up to `batchSize` normalized balls in strictly
 * ascending `seq` order while holding at most one cycle in memory at a time.
 */
export async function* iterateBallsSince(matchId, since = 0, options = {}) {
  const normalizedId = normalizeMatchId(matchId);
  assertNonNegativeInteger(since, 'since');

  let maxSeq = null;
  if (options && options.maxSeq !== undefined && options.maxSeq !== null) {
    assertNonNegativeInteger(options.maxSeq, 'maxSeq');
    maxSeq = options.maxSeq;
    if (maxSeq <= since) {
      return;
    }
  }

  const batchSize = options?.batchSize === undefined ? 50 : options.batchSize;
  if (typeof batchSize !== 'number' || !Number.isInteger(batchSize) || batchSize < 1) {
    throw new AppError('batchSize must be a positive integer.', 400);
  }

  let cursor = since;

  while (maxSeq === null || cursor < maxSeq) {
    const session = await mongoose.startSession();
    let stepResult = null;

    try {
      await session.withTransaction(
        async () => {
          stepResult = null;

          const archiveQuery = {
            matchId: normalizedId,
            lastSeq: { $gt: cursor },
          };
          if (maxSeq !== null) {
            archiveQuery.firstSeq = { $lte: maxSeq };
          }

          const hotQuery = {
            matchId: normalizedId,
            seq: { $gt: cursor },
          };
          if (maxSeq !== null) {
            hotQuery.seq.$lte = maxSeq;
          }

          // Execute queries sequentially: replica-set transactions disallow parallel ops on one session.
          // Query hot Ball storage first; if it already covers the contiguous prefix right after
          // `cursor`, skip the BallArchive lookup entirely (saves 1 query per hot reconnect batch).
          const hotChunk = await Ball.find(hotQuery)
            .sort({ seq: 1 })
            .limit(batchSize)
            .session(session)
            .lean();

          if (hotChunk.length > 0 && hotChunk[0].seq === cursor + 1) {
            let end = 1;
            while (end < hotChunk.length && hotChunk[end].seq === hotChunk[end - 1].seq + 1) {
              end += 1;
            }
            stepResult = {
              kind: 'hot',
              balls: end === hotChunk.length ? hotChunk : hotChunk.slice(0, end),
            };
            return;
          }

          const nextArchive = await BallArchive.findOne(archiveQuery)
            .sort({ firstSeq: 1 })
            .session(session)
            .lean();

          const firstHotSeq = hotChunk.length > 0 ? hotChunk[0].seq : null;

          // Choose whichever source starts earliest after cursor
          if (nextArchive && (firstHotSeq === null || nextArchive.firstSeq < firstHotSeq)) {
            stepResult = { kind: 'archive', archive: nextArchive };
          } else if (hotChunk.length > 0) {
            stepResult = { kind: 'hot', balls: hotChunk };
          } else {
            stepResult = { kind: 'done' };
          }
        },
        { readConcern: { level: 'snapshot' } }
      );
    } finally {
      await session.endSession();
    }

    if (!stepResult || stepResult.kind === 'done') {
      return;
    }

    if (stepResult.kind === 'archive') {
      const decoded = await decodeArchiveDocument(stepResult.archive);
      const filtered = decoded.filter(
        (b) => b.seq > cursor && (maxSeq === null || b.seq <= maxSeq)
      );

      for (let i = 0; i < filtered.length; i += batchSize) {
        const slice = filtered.slice(i, i + batchSize);
        if (slice.length > 0) {
          cursor = slice[slice.length - 1].seq;
          yield slice;
        }
      }
    } else {
      cursor = stepResult.balls[stepResult.balls.length - 1].seq;
      yield stepResult.balls;
    }
  }
}

/**
 * Explicitly starts the next match cycle after the current cycle has completed.
 * Preserves historical Ball documents, increments cycleId, keeps matchId and
 * lastSeq monotonic, and rejects premature or duplicate resets.
 *
 * After committing the cycle transition, attempts bounded archival of completed
 * cycles older than the previous cycle. Archival errors are caught and logged
 * so they never permanently block future match simulation; pending cycles are
 * retried on subsequent transitions or explicit archiveEligibleCycles() calls.
 */
export const startNextCycle = async (matchId = DEMO_MATCH_ID, configOverrides = {}) => {
  const normalizedId = normalizeMatchId(matchId);
  const { autoArchive = true, ...matchConfigOverrides } = configOverrides || {};
  const session = await mongoose.startSession();
  let committedMatch = null;

  try {
    await session.withTransaction(
      async () => {
        committedMatch = null;

        const matchDoc = await Match.findOne({ matchId: normalizedId }).session(session);
        if (!matchDoc) {
          throw new AppError(`Match "${normalizedId}" not found.`, 404);
        }

        if (
          matchDoc.status !== MATCH_STATUS.COMPLETED ||
          matchDoc.state?.status !== MATCH_STATUS.COMPLETED
        ) {
          throw new AppError('Cannot start next cycle: current match is not completed.', 409);
        }

        const freshState = createInitialMatchState({
          ...matchConfigOverrides,
          matchId: normalizedId,
        });
        const nextCycleId = matchDoc.cycleId + 1;

        const updatedMatch = await Match.findOneAndUpdate(
          {
            _id: matchDoc._id,
            cycleId: matchDoc.cycleId,
            status: MATCH_STATUS.COMPLETED,
          },
          {
            $set: {
              cycleId: nextCycleId,
              status: freshState.status,
              state: freshState,
            },
          },
          {
            session,
            returnDocument: 'after',
            runValidators: true,
          }
        );

        if (!updatedMatch) {
          throw new AppError('Match cycle reset conflicted with another update.', 409);
        }

        committedMatch = updatedMatch.toObject();
      },
      {
        readConcern: { level: 'majority' },
        writeConcern: { w: 'majority' },
      }
    );

    if (!committedMatch) {
      throw new AppError('Cycle reset transaction did not commit.', 500);
    }
  } finally {
    await session.endSession();
  }

  // Run bounded archival outside the cycle transition transaction so failures
  // never block match simulation and leave hot Ball records intact for retry.
  if (autoArchive) {
    try {
      await archiveEligibleCycles(normalizedId, {
        maxCycles: DEFAULT_MAX_CYCLES_PER_PASS,
      });
    } catch (archiveError) {
      console.warn(
        `[Archive] Deferred archival for match "${normalizedId}": ${archiveError.message}`
      );
    }
  }

  return committedMatch;
};
