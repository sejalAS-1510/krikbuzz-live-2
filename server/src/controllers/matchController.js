import { once } from 'node:events';
import mongoose from 'mongoose';
import Match from '../models/Match.js';
import Ball from '../models/Ball.js';
import { AppError } from '../utils/AppError.js';
import {
  parseSinceParam,
  serializeBall,
  serializeMatchSnapshot,
  serializeMatchSummary,
} from '../utils/matchSerializers.js';
import { generateDeliveryOutcome } from '../services/deliveryGenerator.js';
import {
  DEMO_MATCH_ID,
  getCurrentMatch,
  iterateBallsSince,
  persistDelivery,
  startNextCycle,
} from '../services/matchPersistence.js';
import { demoSimulator } from '../services/matchSimulator.js';
import { commentaryWorker } from '../services/ai/commentaryWorker.js';
import {
  getMatchInningsSummaries,
  inningsSummaryWorker,
} from '../services/ai/inningsSummaryService.js';
import { wicketPushService } from '../services/push/wicketPushService.js';
import { settlePredictionsForDelivery } from '../services/predictions/predictionSettlement.js';

const REPLAY_BATCH_SIZE = 100;

const writeChunk = async (res, chunk) => {
  if (res.destroyed || res.writableEnded) {
    return false;
  }

  const ok = res.write(chunk);
  if (!ok && !res.destroyed && !res.writableEnded) {
    await Promise.race([
      once(res, 'drain'),
      once(res, 'close'),
    ]);
  }
  return !res.destroyed && !res.writableEnded;
};

/**
 * GET /api/matches
 * Public endpoint returning all available matches (including demo).
 */
export const listMatches = async (_req, res, next) => {
  try {
    const matches = await Match.find({}).sort({ matchId: 1 }).lean();
    res.status(200).json({
      matches: matches.map(serializeMatchSummary),
    });
  } catch (error) {
    next(error);
  }
};

/**
 * GET /api/matches/:id
 * Public snapshot endpoint returning authoritative match state and current-cycle
 * deliveries read consistently from the same point-in-time snapshot.
 */
export const getMatchSnapshot = async (req, res, next) => {
  const matchId = (req.params.id || '').trim();
  const session = await mongoose.startSession();
  let matchDoc = null;
  let recentBalls = [];

  try {
    await session.withTransaction(
      async () => {
        matchDoc = null;
        recentBalls = [];

        matchDoc = await Match.findOne({ matchId }).session(session).lean();
        if (!matchDoc) {
          throw new AppError(`Match "${matchId}" not found`, 404);
        }

        // Sequential read on the same replica-set snapshot session
        recentBalls = await Ball.find({
          matchId,
          cycleId: matchDoc.cycleId,
          seq: { $lte: matchDoc.lastSeq },
        })
          .sort({ seq: 1 })
          .session(session)
          .lean();
      },
      { readConcern: { level: 'snapshot' } }
    );

    res.status(200).json(serializeMatchSnapshot(matchDoc, recentBalls));
  } catch (error) {
    next(error);
  } finally {
    await session.endSession();
  }
};

/**
 * GET /api/matches/:id/balls?since=<seq>
 * Public ordered replay endpoint returning {"balls":[...]}.
 * Captures a stable upperSeq at request start, streams batches via the async
 * iterator with backpressure, avoids holding a long-running transaction across
 * the HTTP response, and stops cleanly on client disconnect.
 */
export const getMatchBalls = async (req, res, next) => {
  let clientClosed = false;
  const onClose = () => {
    if (!res.writableEnded) {
      clientClosed = true;
    }
  };
  res.on('close', onClose);

  try {
    const matchId = (req.params.id || '').trim();
    const since = parseSinceParam(req.query.since);

    const matchDoc = await Match.findOne({ matchId }).select('matchId lastSeq').lean();
    if (!matchDoc) {
      throw new AppError(`Match "${matchId}" not found`, 404);
    }

    const upperSeq = matchDoc.lastSeq;
    if (since >= upperSeq) {
      res.status(200).json({ balls: [] });
      return;
    }

    res.status(200);
    res.setHeader('Content-Type', 'application/json; charset=utf-8');

    const started = await writeChunk(res, '{"balls":[');
    if (!started || clientClosed) {
      return;
    }

    let first = true;
    for await (const batch of iterateBallsSince(matchId, since, {
      maxSeq: upperSeq,
      batchSize: REPLAY_BATCH_SIZE,
    })) {
      if (clientClosed || res.destroyed) {
        return;
      }

      let chunk = '';
      for (const ball of batch) {
        if (!first) {
          chunk += ',';
        }
        chunk += JSON.stringify(serializeBall(ball));
        first = false;
      }

      const canContinue = await writeChunk(res, chunk);
      if (!canContinue || clientClosed) {
        return;
      }
    }

    if (!clientClosed && !res.destroyed && !res.writableEnded) {
      res.end(']}');
    }
  } catch (error) {
    if (!res.headersSent) {
      next(error);
    } else if (!res.destroyed) {
      res.destroy(error);
    }
  } finally {
    res.off('close', onClose);
  }
};

/**
 * GET /api/matches/:id/summaries
 * Public endpoint returning persisted AI innings summaries for the current cycle
 * plus the most recent completed previous-cycle 2nd-innings summary.
 */
export const getMatchSummaries = async (req, res, next) => {
  try {
    const matchId = (req.params.id || '').trim();
    const data = await getMatchInningsSummaries(matchId);
    if (!data) {
      throw new AppError(`Match "${matchId}" not found`, 404);
    }
    res.status(200).json(data);
  } catch (error) {
    next(error);
  }
};

/**
 * POST /api/matches/:id/simulate
 * Admin-only endpoint triggering one valid next delivery through the same
 * serialized transactional persistence pipeline as the continuous simulator.
 * Ignores any arbitrary score/sequence fields in the request body.
 */
export const simulateNextDelivery = async (req, res, next) => {
  try {
    const matchId = (req.params.id || '').trim();
    const maxAttempts = 4;

    for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
      let matchDoc = await getCurrentMatch(matchId);
      if (!matchDoc) {
        throw new AppError(`Match "${matchId}" not found`, 404);
      }

      if (matchDoc.status === 'completed' || matchDoc.state?.status === 'completed') {
        try {
          matchDoc = await startNextCycle(matchId, { autoArchive: false });
          if (matchId === DEMO_MATCH_ID) {
            demoSimulator.emitCycleStarted(matchDoc);
            demoSimulator.triggerBackgroundArchive();
          }
        } catch (cycleError) {
          if (cycleError?.statusCode === 409 && attempt < maxAttempts) {
            continue;
          }
          throw cycleError;
        }
      }

      const outcome = generateDeliveryOutcome(matchDoc.state);

      try {
        const committed = await persistDelivery(matchId, outcome);
        if (matchId === DEMO_MATCH_ID) {
          demoSimulator.emitDelivery(committed);
        }

        // Schedule non-blocking AI commentary, innings summary & wicket push alerts after ball broadcast
        commentaryWorker.schedule(committed);
        inningsSummaryWorker.schedule(committed);
        wicketPushService.schedule(committed);

        // Settle predictions after emitting WebSocket delivery so broadcasts are never delayed
        if (committed.ball?.isOverComplete || committed.ball?.isInningsComplete) {
          try {
            await settlePredictionsForDelivery(committed);
          } catch (settlementError) {
            if (matchId === DEMO_MATCH_ID) {
              demoSimulator.needsSettlementRecovery = true;
            }
            console.warn(
              '[Predictions] Admin-triggered settlement deferred:',
              settlementError?.message || 'Unknown error'
            );
          }
        }

        res.status(200).json({
          delivery: serializeBall(committed.ball),
          match: serializeMatchSummary(committed.match),
        });
        return;
      } catch (writeError) {
        const msg = writeError?.message || '';
        const isRetryableRace =
          writeError?.statusCode === 409 ||
          /completed|free hit/i.test(msg);
        if (isRetryableRace && attempt < maxAttempts) {
          continue;
        }
        throw writeError;
      }
    }

    throw new AppError('Unable to simulate delivery due to concurrent updates; please retry.', 409);
  } catch (error) {
    next(error);
  }
};
