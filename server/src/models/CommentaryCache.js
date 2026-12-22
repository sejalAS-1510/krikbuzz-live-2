import mongoose from 'mongoose';

export const MAX_CACHED_VARIATIONS = 5;

/**
 * Persistent semantic cache of genuinely LLM-generated, strictly validated
 * commentary variations keyed by canonical delivery signature and prompt/validator
 * version. Never stores deterministic fallback text or unvalidated outputs.
 */
const commentaryCacheSchema = new mongoose.Schema(
  {
    signature: {
      type: String,
      required: true,
      trim: true,
      maxlength: 120,
    },
    version: {
      type: String,
      required: true,
      trim: true,
      maxlength: 32,
    },
    variations: {
      type: [String],
      default: [],
      validate: {
        validator(arr) {
          return (
            Array.isArray(arr) &&
            arr.length <= MAX_CACHED_VARIATIONS &&
            arr.every((v) => typeof v === 'string' && v.trim().length > 0 && v.length <= 160)
          );
        },
        message: 'variations must contain up to 5 non-empty strings (max 160 chars each)',
      },
    },
    targetSize: {
      type: Number,
      required: true,
      min: 1,
      max: MAX_CACHED_VARIATIONS,
      default: 3,
      validate: {
        validator: Number.isInteger,
        message: 'targetSize must be an integer',
      },
    },
    generationAttempts: {
      type: Number,
      required: true,
      min: 0,
      default: 0,
      validate: {
        validator: Number.isInteger,
        message: 'generationAttempts must be an integer',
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
    lastUsedIndex: {
      type: Number,
      required: true,
      default: -1,
      validate: {
        validator: Number.isInteger,
        message: 'lastUsedIndex must be an integer',
      },
    },
    totalHits: {
      type: Number,
      required: true,
      min: 0,
      default: 0,
    },
    totalPromptTokens: {
      type: Number,
      required: true,
      min: 0,
      default: 0,
    },
    totalCompletionTokens: {
      type: Number,
      required: true,
      min: 0,
      default: 0,
    },
  },
  {
    timestamps: true,
    versionKey: false,
  }
);

// One persisted variation pool per canonical delivery signature + version
commentaryCacheSchema.index({ signature: 1, version: 1 }, { unique: true });

// Supports bounded diagnostics / refresh scans
commentaryCacheSchema.index({ version: 1, nextAttemptAt: 1 });

const CommentaryCache =
  mongoose.models.CommentaryCache || mongoose.model('CommentaryCache', commentaryCacheSchema);

export default CommentaryCache;
