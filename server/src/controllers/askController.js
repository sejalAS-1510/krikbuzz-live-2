import Ball from '../models/Ball.js';
import Match from '../models/Match.js';
import { AppError } from '../utils/AppError.js';
import {
  answerMatchQuestion,
  validateAskQuestion,
} from '../services/ai/askMatchService.js';

/**
 * POST /api/matches/:id/ask
 * Public Ask the Match endpoint (M6b).
 * Reads live authoritative Match + current-cycle Ball documents from MongoDB,
 * uses the LLM strictly for intent/entity extraction, and returns exactly
 * `{ "answer": "..." }` computed deterministically from stored data.
 */
export const askMatch = async (req, res, next) => {
  try {
    const matchId = (req.params.id || '').trim();
    if (!matchId) {
      throw new AppError('Invalid match ID.', 400);
    }

    const question = validateAskQuestion(req.body);

    const matchDoc = await Match.findOne({ matchId }).lean();
    if (!matchDoc) {
      throw new AppError(`Match "${matchId}" not found`, 404);
    }

    // Fetch only the latest 12 deliveries from the CURRENT cycle for recent_deliveries
    const recentBalls = await Ball.find({
      matchId,
      cycleId: matchDoc.cycleId,
    })
      .sort({ seq: -1 })
      .limit(12)
      .lean();
    recentBalls.reverse();

    const result = await answerMatchQuestion(question, matchDoc, recentBalls, {
      loadLastWicket: async (inningsNumber) => {
        const filter = {
          matchId,
          cycleId: matchDoc.cycleId,
          isWicket: true,
        };
        if (inningsNumber === 1 || inningsNumber === 2) {
          filter.inningsNumber = inningsNumber;
        }
        return Ball.findOne(filter).sort({ seq: -1 }).lean();
      },
    });

    res.status(200).json({ answer: result.answer });
  } catch (error) {
    next(error);
  }
};
