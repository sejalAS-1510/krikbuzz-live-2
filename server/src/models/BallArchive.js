import mongoose from 'mongoose';

export const ARCHIVE_ENCODING = 'gzip-json-v1';

const positiveInt = {
  type: Number,
  required: true,
  min: 1,
  validate: {
    validator: Number.isInteger,
    message: '{PATH} must be an integer',
  },
};

const ballArchiveSchema = new mongoose.Schema(
  {
    matchId: {
      type: String,
      required: true,
      trim: true,
    },
    cycleId: positiveInt,
    firstSeq: positiveInt,
    lastSeq: positiveInt,
    count: positiveInt,
    encoding: {
      type: String,
      required: true,
      enum: [ARCHIVE_ENCODING],
      default: ARCHIVE_ENCODING,
    },
    payload: {
      type: Buffer,
      required: true,
      validate: {
        validator(value) {
          if (Buffer.isBuffer(value) || value instanceof Uint8Array) {
            return value.byteLength > 0;
          }
          if (value && value._bsontype === 'Binary') {
            const len = typeof value.length === 'function' ? value.length() : value.buffer?.byteLength;
            return typeof len === 'number' && len > 0;
          }
          return false;
        },
        message: 'payload must be a non-empty binary buffer',
      },
    },
    createdAt: {
      type: Date,
      required: true,
      default: Date.now,
    },
  },
  {
    versionKey: false,
  }
);

ballArchiveSchema.pre('validate', function validateSequenceRange() {
  if (this.lastSeq < this.firstSeq) {
    this.invalidate('lastSeq', 'lastSeq must be greater than or equal to firstSeq');
  } else if (this.lastSeq - this.firstSeq + 1 !== this.count) {
    this.invalidate('count', 'count must match lastSeq - firstSeq + 1');
  }
});

// Enforces one archive document per completed cycle
ballArchiveSchema.index({ matchId: 1, cycleId: 1 }, { unique: true });

// Enforces non-overlapping archive ranges and powers replay queries (lastSeq > since)
ballArchiveSchema.index({ matchId: 1, lastSeq: 1 }, { unique: true });
ballArchiveSchema.index({ matchId: 1, firstSeq: 1 }, { unique: true });

const BallArchive = mongoose.models.BallArchive || mongoose.model('BallArchive', ballArchiveSchema);

export default BallArchive;
