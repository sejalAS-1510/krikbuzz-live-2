import mongoose from 'mongoose';
import { MATCH_STATUS } from '../services/cricket/constants.js';

const matchSchema = new mongoose.Schema(
  {
    matchId: {
      type: String,
      required: [true, 'matchId is required'],
      trim: true,
      default: 'demo',
    },
    cycleId: {
      type: Number,
      required: [true, 'cycleId is required'],
      default: 1,
      min: [1, 'cycleId must be at least 1'],
      validate: {
        validator: Number.isInteger,
        message: 'cycleId must be an integer',
      },
    },
    lastSeq: {
      type: Number,
      required: [true, 'lastSeq is required'],
      default: 0,
      min: [0, 'lastSeq must be non-negative'],
      validate: {
        validator: Number.isInteger,
        message: 'lastSeq must be an integer',
      },
    },
    configVersion: {
      type: Number,
      required: [true, 'configVersion is required'],
      default: 1,
      min: [1, 'configVersion must be at least 1'],
      validate: {
        validator: Number.isInteger,
        message: 'configVersion must be an integer',
      },
    },
    status: {
      type: String,
      required: [true, 'status is required'],
      enum: Object.values(MATCH_STATUS),
      default: MATCH_STATUS.IN_PROGRESS,
    },
    // Internal monotonic guard incremented during prediction writes to force a
    // real WiredTiger write-write conflict against concurrent delivery/cycle updates.
    predictionGuard: {
      type: Number,
      default: 0,
      min: 0,
      validate: {
        validator: Number.isInteger,
        message: 'predictionGuard must be an integer',
      },
    },
    // Authoritative scoring-engine snapshot (bounded: no unbounded delivery history)
    state: {
      type: mongoose.Schema.Types.Mixed,
      required: [true, 'state is required'],
      validate: {
        validator(value) {
          return Boolean(
            value &&
              typeof value === 'object' &&
              !Array.isArray(value) &&
              value.currentInnings &&
              value.config
          );
        },
        message: 'state must be a valid scoring-engine match state object',
      },
    },
  },
  {
    timestamps: true,
    minimize: false,
    versionKey: false,
  }
);

matchSchema.index({ matchId: 1 }, { unique: true });

const Match = mongoose.models.Match || mongoose.model('Match', matchSchema);

export default Match;
