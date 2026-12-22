import Match from '../models/Match.js';
import { AppError } from '../utils/AppError.js';
import {
  chatRateLimiter,
  createRateLimitError,
} from '../services/chat/chatRateLimiter.js';
import { moderateChatMessage } from '../services/chat/chatModeration.js';
import {
  createChatMessage,
  getRecentChatMessages,
} from '../services/chat/chatService.js';
import { validateChatMessageInput } from '../services/chat/chatValidation.js';

/**
 * GET /api/matches/:id/chat
 * Public endpoint returning the latest 50 chat messages in chronological order.
 */
export const getChatHistory = async (req, res, next) => {
  try {
    const matchId = (req.params.id || '').trim();
    const messages = await getRecentChatMessages(matchId, { verifyMatchExists: true });
    res.status(200).json({ messages });
  } catch (error) {
    next(error);
  }
};

/**
 * POST /api/matches/:id/chat
 * Authenticated fan chat submission pipeline:
 *   Authentication -> Validation -> Match existence -> Rate limiting
 *   -> [Task 15.3 AI moderation seam (reserves HTTP 422)]
 *   -> Persistence -> [Task 15.4 WebSocket broadcast seam]
 */
export const postChatMessage = async (req, res, next) => {
  try {
    const matchId = (req.params.id || '').trim();
    if (!matchId) {
      throw new AppError('Invalid match ID', 400);
    }

    // 1. Validate & sanitize payload (strips client-supplied identity/timestamps)
    const sanitized = validateChatMessageInput(req.body);

    // 2. Verify match exists before consuming user rate-limit quota
    const matchExists = await Match.findOne({ matchId }).select('matchId').lean();
    if (!matchExists) {
      throw new AppError(`Match "${matchId}" not found`, 404);
    }

    // 3. Enforce rolling 5 messages / 10 seconds per authenticated user
    const rateCheck = chatRateLimiter.consume(req.user.id);
    if (!rateCheck.allowed) {
      res.set('Retry-After', String(rateCheck.retryAfterSeconds));
      throw createRateLimitError(rateCheck.retryAfterSeconds);
    }

    // 4. AI moderation (strict ALLOW / BLOCK; rejects abusive messages with HTTP 422,
    //    fails closed with HTTP 503 when unavailable — never bypasses moderation).
    const moderation = await moderateChatMessage(sanitized.text);
    if (!moderation.allowed) {
      throw new AppError(
        'Message blocked by moderation guidelines. Please keep chat respectful.',
        422
      );
    }

    // 5. Persist approved message with authoritative DB identity and server timestamp
    //    (emits post-persistence event for WebSocket match-room broadcast).
    const message = await createChatMessage({
      matchId,
      userId: req.user.id,
      input: sanitized,
      verifyMatchExists: false,
    });

    res.status(201).json({ message });
  } catch (error) {
    next(error);
  }
};
