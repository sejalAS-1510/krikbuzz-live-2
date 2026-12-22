import mongoose from 'mongoose';

const simulatorLeaseSchema = new mongoose.Schema(
  {
    leaseKey: {
      type: String,
      required: true,
      trim: true,
    },
    ownerId: {
      type: String,
      required: true,
      trim: true,
    },
    fencingToken: {
      type: Number,
      required: true,
      default: 1,
      min: 1,
      validate: {
        validator: Number.isInteger,
        message: 'fencingToken must be an integer',
      },
    },
    expiresAt: {
      type: Date,
      required: true,
    },
    updatedAt: {
      type: Date,
      required: true,
      default: Date.now,
    },
  },
  {
    versionKey: false,
  }
);

simulatorLeaseSchema.index({ leaseKey: 1 }, { unique: true });

const SimulatorLease =
  mongoose.models.SimulatorLease || mongoose.model('SimulatorLease', simulatorLeaseSchema);

export default SimulatorLease;
