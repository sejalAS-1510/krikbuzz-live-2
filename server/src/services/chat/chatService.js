import { EventEmitter } from 'node:events';
import mongoose from 'mongoose';
import ChatMessage from '../../models/ChatMessage.js';
import Match from '../../models/Match.js';
import User from '../../models/User.js';
import { AppError } from '../../utils/AppError.js';
import { validateChatMessageInput } from './chatValidation.js';

export const DEFAULT_CHAT_HISTORY_LIMIT = 50;
const MAX_CHAT_HISTORY_LIMIT = 100;

const chatEvents = new EventEmitter();

/**
 * Subscribe to post-persistence approved chat messages (used by WebSocket
 * gateway without coupling services or delaying HTTP responses on broadcast errors).
 */
export const onChatMessageCreated = (listener) => {
  chatEvents.on('created', listener);
  return () => chatEvents.off('created', listener);
};

const emitChatMessageCreated = (message) => {
  for (const listener of chatEvents.listeners('created')) {
    try {
      listener(message);
    } catch (error) {
      console.warn('[Chat] Broadcast listener error:', error?.message || 'Unknown error');
    }
  }
};

export const serializeChatMessage = (doc, senderName = null) => ({
  id: doc._id.toString(),
  matchId: doc.matchId,
  userId: doc.userId.toString(),
  name: senderName || doc.name || 'Fan',
  text: doc.text,
  createdAt: doc.createdAt instanceof Date ? doc.createdAt.toISOString() : doc.createdAt,
});

/**
 * Persists a validated fan chat message with the authoritative authenticated
 * user identity and server-generated timestamp.
 */
export const createChatMessage = async ({
  matchId,
  userId,
  input,
  verifyMatchExists = true,
}) => {
  if (typeof matchId !== 'string' || !matchId.trim()) {
    throw new AppError('Invalid match ID', 400);
  }
  const normalizedMatchId = matchId.trim();

  if (!mongoose.Types.ObjectId.isValid(userId)) {
    throw new AppError('Authentication required', 401);
  }

  const sanitized = validateChatMessageInput(input);

  if (verifyMatchExists) {
    const matchExists = await Match.findOne({ matchId: normalizedMatchId })
      .select('matchId')
      .lean();
    if (!matchExists) {
      throw new AppError(`Match "${normalizedMatchId}" not found`, 404);
    }
  }

  const sender = await User.findById(userId).select('name').lean();
  if (!sender) {
    throw new AppError('Invalid or expired user', 401);
  }

  const created = await ChatMessage.create({
    matchId: normalizedMatchId,
    userId: sender._id,
    text: sanitized.text,
    createdAt: new Date(),
  });

  const message = serializeChatMessage(created, sender.name);
  // Emit strictly after successful persistence; listener errors never fail the HTTP 201 response
  emitChatMessageCreated(message);
  return message;
};

/**
 * Retrieves the latest `limit` messages (default 50) for a match in deterministic
 * chronological order (oldest -> newest) using a single indexed aggregation
 * pipeline (zero per-message database queries, zero private user fields).
 */
export const getRecentChatMessages = async (
  matchId,
  { limit = DEFAULT_CHAT_HISTORY_LIMIT, verifyMatchExists = false } = {}
) => {
  if (typeof matchId !== 'string' || !matchId.trim()) {
    throw new AppError('Invalid match ID', 400);
  }
  const normalizedMatchId = matchId.trim();

  if (verifyMatchExists) {
    const matchExists = await Match.findOne({ matchId: normalizedMatchId })
      .select('matchId')
      .lean();
    if (!matchExists) {
      throw new AppError(`Match "${normalizedMatchId}" not found`, 404);
    }
  }

  const safeLimit =
    Number.isInteger(limit) && limit >= 1 && limit <= MAX_CHAT_HISTORY_LIMIT
      ? limit
      : DEFAULT_CHAT_HISTORY_LIMIT;

  const docs = await ChatMessage.aggregate([
    { $match: { matchId: normalizedMatchId } },
    { $sort: { createdAt: -1, _id: -1 } },
    { $limit: safeLimit },
    {
      $lookup: {
        from: 'users',
        localField: 'userId',
        foreignField: '_id',
        pipeline: [{ $project: { _id: 0, name: 1 } }],
        as: 'sender',
      },
    },
    {
      $project: {
        _id: 1,
        matchId: 1,
        userId: 1,
        text: 1,
        createdAt: 1,
        name: { $ifNull: [{ $arrayElemAt: ['$sender.name', 0] }, 'Fan'] },
      },
    },
  ]);

  // Reverse the bounded latest-N slice into chronological order (oldest -> newest)
  docs.reverse();

  return docs.map((doc) => serializeChatMessage(doc));
};
