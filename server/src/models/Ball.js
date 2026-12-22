import mongoose from 'mongoose';
import { DELIVERY_TYPES, DISMISSAL_TYPES } from '../services/cricket/constants.js';

const nonNegativeInt = {
  type: Number,
  required: true,
  min: 0,
  validate: {
    validator: Number.isInteger,
    message: '{PATH} must be an integer',
  },
};

const positiveInt = {
  type: Number,
  required: true,
  min: 1,
  validate: {
    validator: Number.isInteger,
    message: '{PATH} must be an integer',
  },
};

const dismissalSchema = new mongoose.Schema(
  {
    type: {
      type: String,
      required: true,
      enum: Object.values(DISMISSAL_TYPES),
    },
    batterId: {
      type: String,
      required: true,
      trim: true,
    },
    bowlerId: {
      type: String,
      required: true,
      trim: true,
    },
    fielderId: {
      type: String,
      default: null,
      trim: true,
    },
  },
  { _id: false }
);

const ballSchema = new mongoose.Schema(
  {
    matchId: {
      type: String,
      required: true,
      trim: true,
    },
    cycleId: positiveInt,
    seq: positiveInt,
    inningsNumber: {
      type: Number,
      required: true,
      enum: [1, 2],
    },
    overNumber: positiveInt,
    type: {
      type: String,
      required: true,
      enum: Object.values(DELIVERY_TYPES),
    },
    isLegalDelivery: {
      type: Boolean,
      required: true,
    },
    batterId: {
      type: String,
      required: true,
      trim: true,
    },
    bowlerId: {
      type: String,
      required: true,
      trim: true,
    },
    batRuns: nonNegativeInt,
    extraRuns: nonNegativeInt,
    totalRuns: nonNegativeInt,
    isWicket: {
      type: Boolean,
      required: true,
    },
    dismissal: {
      type: dismissalSchema,
      default: null,
    },
    isFreeHit: {
      type: Boolean,
      required: true,
      default: false,
    },
    grantsFreeHit: {
      type: Boolean,
      required: true,
      default: false,
    },
    scoreAfter: nonNegativeInt,
    wicketsAfter: nonNegativeInt,
    legalBallsAfter: nonNegativeInt,
    oversAfter: {
      type: String,
      required: true,
      trim: true,
    },
    runRateAfter: {
      type: Number,
      required: true,
      min: 0,
    },
    overRuns: nonNegativeInt,
    completedOverRuns: {
      type: Number,
      default: null,
      validate: {
        validator(value) {
          return value === null || (Number.isInteger(value) && value >= 0);
        },
        message: 'completedOverRuns must be null or a non-negative integer',
      },
    },
    isOverComplete: {
      type: Boolean,
      required: true,
    },
    isInningsComplete: {
      type: Boolean,
      required: true,
    },
    isMatchComplete: {
      type: Boolean,
      required: true,
    },
    // Reserved optional field for future AI commentary
    commentary: {
      type: String,
      default: null,
      trim: true,
      maxlength: 500,
    },
    timestamp: {
      type: Date,
      required: true,
      default: Date.now,
    },
  },
  {
    versionKey: false,
  }
);

// Enforces unique monotonic sequence per match and powers replay queries (seq > since)
ballSchema.index({ matchId: 1, seq: 1 }, { unique: true });

// Supports cycle, innings, and over-based analytical and prediction queries
ballSchema.index({ matchId: 1, cycleId: 1, inningsNumber: 1, overNumber: 1, seq: 1 });

const Ball = mongoose.models.Ball || mongoose.model('Ball', ballSchema);

export default Ball;
