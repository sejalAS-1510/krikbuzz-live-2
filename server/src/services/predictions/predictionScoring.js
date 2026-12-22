export const PREDICTION_BUCKETS = Object.freeze(['0-5', '6-10', '11+']);

export const PREDICTION_STATUS = Object.freeze({
  PENDING: 'pending',
  SETTLED: 'settled',
  VOID: 'void',
});

export const PREDICTION_POINTS = Object.freeze({
  EXACT: 10,
  ADJACENT: 3,
  MISS: 0,
});

const BUCKET_INDEX = Object.freeze({
  '0-5': 0,
  '6-10': 1,
  '11+': 2,
});

export const isValidBucket = (bucket) =>
  typeof bucket === 'string' && Object.prototype.hasOwnProperty.call(BUCKET_INDEX, bucket);

/**
 * Maps an over's total runs (including extras) to its competition prediction bucket.
 * Rejects non-integer, negative, or non-numeric values.
 */
export const getBucketForRuns = (runs) => {
  if (typeof runs !== 'number' || !Number.isInteger(runs) || runs < 0) {
    throw new Error(`Invalid runs value (${String(runs)}): must be a non-negative integer.`);
  }

  if (runs <= 5) return '0-5';
  if (runs <= 10) return '6-10';
  return '11+';
};

/**
 * Scores a prediction against the actual over bucket:
 * - Exact match: 10 points
 * - Adjacent bucket: 3 points
 * - Otherwise: 0 points
 * Rejects invalid bucket strings.
 */
export const calculatePredictionPoints = (predictedBucket, actualBucket) => {
  if (!isValidBucket(predictedBucket)) {
    throw new Error(
      `Invalid predictedBucket (${String(predictedBucket)}). Expected one of: ${PREDICTION_BUCKETS.join(', ')}.`
    );
  }

  if (!isValidBucket(actualBucket)) {
    throw new Error(
      `Invalid actualBucket (${String(actualBucket)}). Expected one of: ${PREDICTION_BUCKETS.join(', ')}.`
    );
  }

  const distance = Math.abs(BUCKET_INDEX[predictedBucket] - BUCKET_INDEX[actualBucket]);
  if (distance === 0) return PREDICTION_POINTS.EXACT;
  if (distance === 1) return PREDICTION_POINTS.ADJACENT;
  return PREDICTION_POINTS.MISS;
};
