import mongoose from 'mongoose';

const positiveInt = {
  type: Number,
  required: true,
  min: 1,
  validate: {
    validator: Number.isInteger,
    message: '{PATH} must be a positive integer',
  },
};

const inningsSummarySchema = new mongoose.Schema(
  {
    matchId: {
      type: String,
      required: true,
      trim: true,
    },
    cycleId: positiveInt,
    inningsNumber: {
      type: Number,
      required: true,
      enum: [1, 2],
    },
    status: {
      type: String,
      required: true,
      enum: ['pending', 'ready', 'failed'],
      default: 'pending',
    },
    summary: {
      type: String,
      default: null,
      trim: true,
      maxlength: 320,
    },
    highlights: {
      type: [String],
      default: [],
      validate: {
        validator(arr) {
          if (this.status === 'ready') {
            return Array.isArray(arr) && arr.length === 3 && arr.every((s) => typeof s === 'string' && s.trim().length > 0);
          }
          return Array.isArray(arr) && arr.length <= 3;
        },
        message: 'Ready innings summaries must contain exactly 3 non-empty highlights',
      },
    },
    model: {
      type: String,
      default: null,
      trim: true,
    },
    usage: {
      promptTokens: { type: Number, default: null },
      completionTokens: { type: Number, default: null },
      totalTokens: { type: Number, default: null },
    },
    estimatedNeurons: {
      type: Number,
      default: null,
    },
    attempts: {
      type: Number,
      default: 0,
      min: 0,
    },
    lastErrorReason: {
      type: String,
      default: null,
      maxlength: 80,
    },
    generatedAt: {
      type: Date,
      default: null,
    },
  },
  {
    timestamps: true,
    versionKey: false,
  }
);

// Guarantees strictly one summary per match, cycle, and innings
inningsSummarySchema.index({ matchId: 1, cycleId: 1, inningsNumber: 1 }, { unique: true });

// Supports fast retrieval of current + immediately previous completed cycle summaries
inningsSummarySchema.index({ matchId: 1, status: 1, cycleId: -1, inningsNumber: -1 });

const InningsSummary =
  mongoose.models.InningsSummary || mongoose.model('InningsSummary', inningsSummarySchema);

export default InningsSummary;
