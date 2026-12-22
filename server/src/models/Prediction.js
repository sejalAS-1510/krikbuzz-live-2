import mongoose from 'mongoose';
import {
  calculatePredictionPoints,
  getBucketForRuns,
  PREDICTION_BUCKETS,
  PREDICTION_POINTS,
  PREDICTION_STATUS,
} from '../services/predictions/predictionScoring.js';

const positiveInt = {
  type: Number,
  required: true,
  min: 1,
  validate: {
    validator: Number.isInteger,
    message: '{PATH} must be an integer',
  },
};

const predictionSchema = new mongoose.Schema(
  {
    matchId: {
      type: String,
      required: [true, 'matchId is required'],
      trim: true,
    },
    cycleId: positiveInt,
    userId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      required: [true, 'userId is required'],
    },
    innings: positiveInt,
    over: positiveInt,
    bucket: {
      type: String,
      required: [true, 'bucket is required'],
      enum: PREDICTION_BUCKETS,
    },
    status: {
      type: String,
      required: true,
      enum: Object.values(PREDICTION_STATUS),
      default: PREDICTION_STATUS.PENDING,
    },
    actualRuns: {
      type: Number,
      default: null,
      validate: {
        validator(value) {
          return value === null || (typeof value === 'number' && Number.isInteger(value) && value >= 0);
        },
        message: 'actualRuns must be null or a non-negative integer',
      },
    },
    actualBucket: {
      type: String,
      default: null,
      enum: [...PREDICTION_BUCKETS, null],
    },
    points: {
      type: Number,
      required: true,
      default: PREDICTION_POINTS.MISS,
      enum: Object.values(PREDICTION_POINTS),
    },
    settledAt: {
      type: Date,
      default: null,
    },
  },
  {
    timestamps: true,
    versionKey: false,
  }
);

// Enforce lifecycle consistency between status, actual outcome, points, and settledAt
predictionSchema.pre('validate', function validatePredictionState() {
  if (this.status === PREDICTION_STATUS.PENDING) {
    if (
      this.actualRuns !== null ||
      this.actualBucket !== null ||
      this.points !== PREDICTION_POINTS.MISS ||
      this.settledAt !== null
    ) {
      this.invalidate(
        'status',
        'Pending predictions must have null actualRuns/actualBucket/settledAt and 0 points'
      );
    }
    return;
  }

  if (this.status === PREDICTION_STATUS.VOID) {
    if (
      this.actualRuns !== null ||
      this.actualBucket !== null ||
      this.points !== PREDICTION_POINTS.MISS ||
      !(this.settledAt instanceof Date) ||
      Number.isNaN(this.settledAt.getTime())
    ) {
      this.invalidate(
        'status',
        'Void predictions must have null actualRuns/actualBucket, 0 points, and a valid settledAt date'
      );
    }
    return;
  }

  if (this.status === PREDICTION_STATUS.SETTLED) {
    if (
      typeof this.actualRuns !== 'number' ||
      !Number.isInteger(this.actualRuns) ||
      this.actualRuns < 0 ||
      this.actualBucket === null ||
      !(this.settledAt instanceof Date) ||
      Number.isNaN(this.settledAt.getTime())
    ) {
      this.invalidate(
        'status',
        'Settled predictions require non-negative integer actualRuns, actualBucket, and settledAt date'
      );
      return;
    }

    const expectedBucket = getBucketForRuns(this.actualRuns);
    if (this.actualBucket !== expectedBucket) {
      this.invalidate(
        'actualBucket',
        `actualBucket (${this.actualBucket}) does not match actualRuns (${this.actualRuns} -> ${expectedBucket})`
      );
      return;
    }

    if (PREDICTION_BUCKETS.includes(this.bucket)) {
      const expectedPoints = calculatePredictionPoints(this.bucket, this.actualBucket);
      if (this.points !== expectedPoints) {
        this.invalidate(
          'points',
          `points (${this.points}) does not match expected score (${expectedPoints}) for ${this.bucket} vs ${this.actualBucket}`
        );
      }
    }
  }
});

// 1. Unique constraint preventing duplicate and concurrent predictions per user/over/cycle/match
predictionSchema.index(
  { matchId: 1, cycleId: 1, innings: 1, over: 1, userId: 1 },
  { unique: true }
);

// 2. Supports batch settlement lookup for pending predictions of a completed over
predictionSchema.index({ matchId: 1, cycleId: 1, innings: 1, over: 1, status: 1 });

// 3. Supports covered leaderboard aggregation of settled points per user per match
predictionSchema.index({ matchId: 1, status: 1, userId: 1, points: 1 });

const Prediction = mongoose.models.Prediction || mongoose.model('Prediction', predictionSchema);

export default Prediction;
