import Match from '../models/Match.js';
import PushSubscription from '../models/PushSubscription.js';
import { AppError } from '../utils/AppError.js';
import {
  validatePushMatchId,
  validatePushSubscribePayload,
  validatePushUnsubscribePayload,
} from '../services/push/pushValidation.js';
import { wicketPushService } from '../services/push/wicketPushService.js';

const setNoStore = (res) => {
  res.setHeader('Cache-Control', 'no-store');
};

/**
 * GET /api/push/public-key
 * Public endpoint returning ONLY the VAPID public key (never private keys).
 */
export const getPushPublicKey = (_req, res) => {
  setNoStore(res);
  res.status(200).json(wicketPushService.getPublicKeyInfo());
};

/**
 * GET /api/push/status?matchId=demo
 * Authenticated summary of whether the current user has any active device
 * subscription for the requested match (never exposes endpoints or keys).
 */
export const getPushStatus = async (req, res, next) => {
  try {
    setNoStore(res);
    const matchId = validatePushMatchId(req.query.matchId ?? 'demo');
    const info = wicketPushService.getPublicKeyInfo();
    const count = await PushSubscription.countDocuments({
      userId: req.user.id,
      matchId,
    });
    res.status(200).json({
      configured: info.enabled,
      subscribed: count > 0,
      matchId,
    });
  } catch (error) {
    next(error);
  }
};

/**
 * POST /api/push/subscriptions
 * Authenticated endpoint saving/updating a browser PushSubscription scoped strictly
 * to the authenticated user and validated trusted push-service endpoint.
 */
export const subscribePush = async (req, res, next) => {
  try {
    setNoStore(res);
    const info = wicketPushService.getPublicKeyInfo();
    if (!info.enabled) {
      throw new AppError('Push notifications are not configured on this server.', 503);
    }

    const { matchId, endpoint, keys } = validatePushSubscribePayload(req.body);
    const matchExists = await Match.findOne({ matchId }).select('matchId').lean();
    if (!matchExists) {
      throw new AppError(`Match "${matchId}" not found.`, 404);
    }

    try {
      await PushSubscription.findOneAndUpdate(
        { userId: req.user.id, matchId, endpoint },
        {
          $set: { keys },
          $setOnInsert: { userId: req.user.id, matchId, endpoint },
        },
        { upsert: true, returnDocument: 'after', runValidators: true }
      );
    } catch (err) {
      // Benign concurrent duplicate upsert race for the same user/device
      if (err?.code !== 11000) {
        throw err;
      }
    }

    res.status(201).json({ subscribed: true, matchId });
  } catch (error) {
    next(error);
  }
};

/**
 * DELETE /api/push/subscriptions
 * Authenticated endpoint removing ONLY the calling user's own matching endpoint.
 */
export const unsubscribePush = async (req, res, next) => {
  try {
    setNoStore(res);
    const { matchId, endpoint } = validatePushUnsubscribePayload(req.body);
    const result = await PushSubscription.deleteOne({
      userId: req.user.id,
      matchId,
      endpoint,
    });
    res.status(200).json({
      unsubscribed: true,
      removed: result.deletedCount === 1,
      matchId,
    });
  } catch (error) {
    next(error);
  }
};
