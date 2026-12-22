import mongoose from 'mongoose';
import Match from '../../models/Match.js';
import Prediction from '../../models/Prediction.js';
import { AppError } from '../../utils/AppError.js';
import { MATCH_STATUS } from '../cricket/constants.js';
import { PREDICTION_POINTS, PREDICTION_STATUS } from './predictionScoring.js';
import { validatePredictionInput } from './predictionValidation.js';

const isDuplicateKeyError = (error) =>
  error?.code === 11000 || error?.cause?.code === 11000;

export const serializePrediction = (doc) => ({
  id: doc._id.toString(),
  matchId: doc.matchId,
  cycleId: doc.cycleId,
  innings: doc.innings,
  over: doc.over,
  bucket: doc.bucket,
  status: doc.status,
  actualRuns: doc.actualRuns ?? null,
  actualBucket: doc.actualBucket ?? null,
  points: doc.points ?? 0,
  settledAt: doc.settledAt instanceof Date ? doc.settledAt.toISOString() : doc.settledAt ?? null,
  createdAt: doc.createdAt instanceof Date ? doc.createdAt.toISOString() : doc.createdAt,
  updatedAt: doc.updatedAt instanceof Date ? doc.updatedAt.toISOString() : doc.updatedAt,
});

/**
 * Computes authoritative upcoming-over prediction eligibility from the Match state.
 * Uses `currentOverDeliveries.length > 0` (which includes wides and no-balls) —
 * never relies solely on `legalBalls`.
 */
export const getPredictionEligibility = (matchDoc) => {
  const state = matchDoc?.state;
  const innings = state?.currentInnings;
  const oversPerInnings = state?.config?.oversPerInnings;

  if (
    !matchDoc ||
    matchDoc.status === MATCH_STATUS.COMPLETED ||
    state?.status === MATCH_STATUS.COMPLETED ||
    !innings
  ) {
    return {
      available: false,
      reason: 'match_completed',
      innings: null,
      over: null,
      currentInningsNumber: innings?.inningsNumber ?? null,
      currentOverNumber: innings?.currentOverNumber ?? null,
      currentOverStarted: false,
    };
  }

  const currentInningsNumber = innings.inningsNumber;
  const currentOverNumber = innings.currentOverNumber;
  const deliveriesInCurrentOver = Array.isArray(innings.currentOverDeliveries)
    ? innings.currentOverDeliveries.length
    : 0;
  const currentOverStarted = deliveriesInCurrentOver > 0;

  if (!currentOverStarted) {
    return {
      available: true,
      reason: null,
      innings: currentInningsNumber,
      over: currentOverNumber,
      currentInningsNumber,
      currentOverNumber,
      currentOverStarted: false,
    };
  }

  const nextOver = currentOverNumber + 1;
  if (Number.isInteger(oversPerInnings) && nextOver <= oversPerInnings) {
    return {
      available: true,
      reason: null,
      innings: currentInningsNumber,
      over: nextOver,
      currentInningsNumber,
      currentOverNumber,
      currentOverStarted: true,
    };
  }

  // During the final over of innings 1 (once started), allow predictions for innings 2 over 1
  const totalInnings = state?.config?.totalInnings ?? 2;
  if (currentInningsNumber < totalInnings) {
    return {
      available: true,
      reason: null,
      innings: currentInningsNumber + 1,
      over: 1,
      currentInningsNumber,
      currentOverNumber,
      currentOverStarted: true,
    };
  }

  return {
    available: false,
    reason: 'final_over_in_progress',
    innings: null,
    over: null,
    currentInningsNumber,
    currentOverNumber,
    currentOverStarted: true,
  };
};

const getIneligibilityMessage = (requested, eligibility) => {
  if (!eligibility.available) {
    if (eligibility.reason === 'match_completed') {
      return 'Predictions are closed because this match has completed.';
    }
    return 'The current innings is in its final over; wait for the next innings to predict.';
  }

  if (
    requested.innings < eligibility.currentInningsNumber ||
    (requested.innings === eligibility.currentInningsNumber &&
      requested.over < eligibility.currentOverNumber)
  ) {
    return 'That over has already been completed and is locked.';
  }

  if (
    requested.innings === eligibility.currentInningsNumber &&
    requested.over === eligibility.currentOverNumber &&
    eligibility.currentOverStarted
  ) {
    return 'That over has already started and is locked.';
  }

  return `Only the next upcoming over (innings ${eligibility.innings}, over ${eligibility.over}) is eligible for prediction.`;
};

/**
 * Atomically submits a single prediction for the next eligible over.
 *
 * Concurrency guarantee:
 * A read-only Match lookup inside a MongoDB transaction does NOT conflict with
 * concurrent `persistDelivery()` or `startNextCycle()` writes in WiredTiger.
 * Incrementing `Match.predictionGuard` with `{ _id, cycleId, lastSeq, status }`
 * forces a real write-write conflict against any concurrent match advancement:
 * - If a delivery commits first, this transaction retries or aborts with 409 so
 *   a prediction can never slip onto an already-started over.
 * - If the prediction commits first, `persistDelivery()` retries cleanly with
 *   no lost deliveries or sequence gaps.
 */
export const submitPrediction = async ({ matchId, userId, input }) => {
  if (typeof matchId !== 'string' || !matchId.trim()) {
    throw new AppError('Invalid match ID', 400);
  }
  const normalizedMatchId = matchId.trim();

  if (!mongoose.Types.ObjectId.isValid(userId)) {
    throw new AppError('Authentication required', 401);
  }

  const session = await mongoose.startSession();
  let committed = null;

  try {
    await session.withTransaction(
      async () => {
        committed = null;

        const matchDoc = await Match.findOne({ matchId: normalizedMatchId }).session(session);
        if (!matchDoc) {
          throw new AppError(`Match "${normalizedMatchId}" not found`, 404);
        }

        if (
          matchDoc.status === MATCH_STATUS.COMPLETED ||
          matchDoc.state?.status === MATCH_STATUS.COMPLETED
        ) {
          throw new AppError('Predictions are closed because this match has completed.', 409);
        }

        const sanitized = validatePredictionInput(input, matchDoc.state.config);
        const eligibility = getPredictionEligibility(matchDoc);

        if (
          !eligibility.available ||
          sanitized.innings !== eligibility.innings ||
          sanitized.over !== eligibility.over
        ) {
          throw new AppError(getIneligibilityMessage(sanitized, eligibility), 409);
        }

        // Force a real WiredTiger write-write conflict against match advancement
        const guardedMatch = await Match.findOneAndUpdate(
          {
            _id: matchDoc._id,
            cycleId: matchDoc.cycleId,
            lastSeq: matchDoc.lastSeq,
            status: MATCH_STATUS.IN_PROGRESS,
          },
          {
            $inc: { predictionGuard: 1 },
          },
          {
            session,
            returnDocument: 'after',
          }
        );

        if (!guardedMatch) {
          throw new AppError(
            'Match state changed while locking your prediction; please retry.',
            409
          );
        }

        try {
          const [created] = await Prediction.create(
            [
              {
                matchId: normalizedMatchId,
                cycleId: matchDoc.cycleId,
                userId,
                innings: sanitized.innings,
                over: sanitized.over,
                bucket: sanitized.bucket,
                status: PREDICTION_STATUS.PENDING,
                actualRuns: null,
                actualBucket: null,
                points: PREDICTION_POINTS.MISS,
                settledAt: null,
              },
            ],
            { session }
          );

          committed = {
            prediction: serializePrediction(created),
            eligibility,
          };
        } catch (err) {
          if (isDuplicateKeyError(err)) {
            throw new AppError('You have already submitted a prediction for this over.', 409);
          }
          throw err;
        }
      },
      {
        readConcern: { level: 'majority' },
        writeConcern: { w: 'majority' },
      }
    );

    if (!committed) {
      throw new AppError('Prediction transaction did not commit.', 500);
    }

    return committed;
  } finally {
    await session.endSession();
  }
};

/**
 * Returns the authenticated user's current-cycle predictions for a match along
 * with authoritative upcoming-over eligibility. Never exposes other users' picks.
 */
export const getUserMatchPredictions = async ({ matchId, userId }) => {
  if (typeof matchId !== 'string' || !matchId.trim()) {
    throw new AppError('Invalid match ID', 400);
  }
  const normalizedMatchId = matchId.trim();

  if (!mongoose.Types.ObjectId.isValid(userId)) {
    throw new AppError('Authentication required', 401);
  }

  const matchDoc = await Match.findOne({ matchId: normalizedMatchId }).lean();
  if (!matchDoc) {
    throw new AppError(`Match "${normalizedMatchId}" not found`, 404);
  }

  const predictions = await Prediction.find({
    matchId: normalizedMatchId,
    cycleId: matchDoc.cycleId,
    userId,
  })
    .sort({ innings: 1, over: 1 })
    .lean();

  return {
    matchId: normalizedMatchId,
    cycleId: matchDoc.cycleId,
    matchStatus: matchDoc.status,
    eligibility: getPredictionEligibility(matchDoc),
    predictions: predictions.map(serializePrediction),
  };
};
