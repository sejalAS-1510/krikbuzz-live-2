import mongoose from 'mongoose';

const pushSubscriptionSchema = new mongoose.Schema(
  {
    userId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      required: true,
    },
    matchId: {
      type: String,
      required: true,
      trim: true,
      default: 'demo',
    },
    endpoint: {
      type: String,
      required: true,
      trim: true,
      maxlength: 2048,
    },
    keys: {
      p256dh: {
        type: String,
        required: true,
        trim: true,
        maxlength: 256,
      },
      auth: {
        type: String,
        required: true,
        trim: true,
        maxlength: 128,
      },
    },
  },
  {
    timestamps: true,
    versionKey: false,
  }
);

// Prevent duplicate subscriptions per user, match, and browser endpoint while
// preserving multi-device support and strict cross-user ownership isolation.
pushSubscriptionSchema.index({ userId: 1, matchId: 1, endpoint: 1 }, { unique: true });

// Supports efficient lookup of subscribers when a wicket commits for a match
pushSubscriptionSchema.index({ matchId: 1, userId: 1 });

// Supports fast automatic cleanup of expired (404 / 410) push endpoints
pushSubscriptionSchema.index({ endpoint: 1 });

const PushSubscription =
  mongoose.models.PushSubscription ||
  mongoose.model('PushSubscription', pushSubscriptionSchema);

export default PushSubscription;
