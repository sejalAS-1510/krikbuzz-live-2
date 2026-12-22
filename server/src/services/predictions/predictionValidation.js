import { AppError } from '../../utils/AppError.js';
import { DEFAULT_MATCH_CONFIG } from '../cricket/matchConfig.js';
import { isValidBucket, PREDICTION_BUCKETS } from './predictionScoring.js';

/**
 * Validates and sanitizes client input for POST /api/matches/:id/predictions.
 * Expected payload: { "innings": 1, "over": 3, "bucket": "6-10" }
 * Never trusts client-supplied identity, cycle, status, or scoring fields.
 */
export const validatePredictionInput = (input, matchConfig = DEFAULT_MATCH_CONFIG) => {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    throw new AppError('Prediction payload must be a JSON object', 400);
  }

  const totalInnings = matchConfig?.totalInnings;
  const oversPerInnings = matchConfig?.oversPerInnings;
  if (
    !Number.isInteger(totalInnings) ||
    totalInnings < 1 ||
    !Number.isInteger(oversPerInnings) ||
    oversPerInnings < 1
  ) {
    throw new AppError('Invalid match configuration for prediction validation', 500);
  }

  const { innings, over, bucket } = input;

  if (typeof innings !== 'number' || !Number.isInteger(innings) || innings < 1 || innings > totalInnings) {
    throw new AppError(
      `innings must be an integer between 1 and ${totalInnings}`,
      400
    );
  }

  if (typeof over !== 'number' || !Number.isInteger(over) || over < 1 || over > oversPerInnings) {
    throw new AppError(
      `over must be an integer between 1 and ${oversPerInnings}`,
      400
    );
  }

  if (!isValidBucket(bucket)) {
    throw new AppError(
      `bucket must be exactly one of: ${PREDICTION_BUCKETS.join(', ')}`,
      400
    );
  }

  // Return strictly sanitized fields; ignore any client-supplied userId, cycleId, points, etc.
  return {
    innings,
    over,
    bucket,
  };
};
