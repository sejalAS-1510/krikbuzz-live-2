import mongoose from 'mongoose';

const positiveInt = {
  type: Number,
  required: true,
  min: 1,
  validate: {
    validator: Number.isInteger,
    message: '{PATH} must be an integer',
  },
};

/**
 * Persisted bounded-recovery record for deliveries awaiting asynchronous AI
 * commentary. Completed jobs are deleted once Ball.commentary is durably
 * stored so MongoDB Atlas storage stays minimal.
 *
 * Pre-existing historical deliveries without a job record are never backfilled.
 */
const commentaryJobSchema = new mongoose.Schema(
  {
    matchId: {
      type: String,
      required: true,
      trim: true,
    },
    cycleId: positiveInt,
    seq: positiveInt,
    status: {
      type: String,
      required: true,
      enum: ['pending', 'failed'],
      default: 'pending',
    },
    attempts: {
      type: Number,
      required: true,
      min: 0,
      default: 0,
      validate: {
        validator: Number.isInteger,
        message: 'attempts must be an integer',
      },
    },
    nextAttemptAt: {
      type: Date,
      required: true,
      default: Date.now,
    },
    lastErrorReason: {
      type: String,
      default: null,
      maxlength: 64,
    },
  },
  {
    timestamps: true,
    versionKey: false,
  }
);

// Guarantees at most one pending/failed job per delivery
commentaryJobSchema.index({ matchId: 1, seq: 1 }, { unique: true });

// Powers bounded restart and backoff-retry polling
commentaryJobSchema.index({ status: 1, nextAttemptAt: 1, seq: 1 });

const CommentaryJob =
  mongoose.models.CommentaryJob || mongoose.model('CommentaryJob', commentaryJobSchema);

export default CommentaryJob;
