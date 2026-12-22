import Match from '../../models/Match.js';
import Prediction from '../../models/Prediction.js';
import { AppError } from '../../utils/AppError.js';
import { PREDICTION_POINTS, PREDICTION_STATUS } from './predictionScoring.js';

const DEFAULT_LEADERBOARD_LIMIT = 100;
const matchVersions = new Map();

const nextVersion = (matchId) => {
  const prev = matchVersions.get(matchId) || 0;
  const candidate = Math.max(Date.now(), prev + 1);
  matchVersions.set(matchId, candidate);
  return candidate;
};

/**
 * Aggregates cumulative settled prediction points across all cycles for a match.
 *
 * Tie-breaking order (deterministic):
 *   1. totalPoints descending
 *   2. correctCount descending (exact 10-point predictions)
 *   3. predictionCount ascending (fewer attempts / higher accuracy)
 *   4. display name ascending (case-sensitive UTF-8 code order)
 *   5. userId ascending (unique ObjectId)
 *
 * Never exposes emails, passwords, tokens, or other private user fields.
 */
export const getMatchLeaderboard = async (
  matchId,
  { verifyMatchExists = true, limit = DEFAULT_LEADERBOARD_LIMIT } = {}
) => {
  if (typeof matchId !== 'string' || !matchId.trim()) {
    throw new AppError('Invalid match ID', 400);
  }
  const normalizedMatchId = matchId.trim();

  if (verifyMatchExists) {
    const exists = await Match.findOne({ matchId: normalizedMatchId }).select('matchId').lean();
    if (!exists) {
      throw new AppError(`Match "${normalizedMatchId}" not found`, 404);
    }
  }

  const safeLimit =
    Number.isInteger(limit) && limit >= 1 && limit <= 500 ? limit : DEFAULT_LEADERBOARD_LIMIT;

  const aggregated = await Prediction.aggregate([
    {
      $match: {
        matchId: normalizedMatchId,
        status: PREDICTION_STATUS.SETTLED,
      },
    },
    {
      $group: {
        _id: '$userId',
        totalPoints: { $sum: '$points' },
        predictionCount: { $sum: 1 },
        correctCount: {
          $sum: {
            $cond: [{ $eq: ['$points', PREDICTION_POINTS.EXACT] }, 1, 0],
          },
        },
      },
    },
    {
      $lookup: {
        from: 'users',
        localField: '_id',
        foreignField: '_id',
        pipeline: [{ $project: { _id: 0, name: 1 } }],
        as: 'user',
      },
    },
    {
      $project: {
        _id: 0,
        userId: { $toString: '$_id' },
        name: { $ifNull: [{ $arrayElemAt: ['$user.name', 0] }, 'Fan'] },
        totalPoints: 1,
        predictionCount: 1,
        correctCount: 1,
      },
    },
    {
      $sort: {
        totalPoints: -1,
        correctCount: -1,
        predictionCount: 1,
        name: 1,
        userId: 1,
      },
    },
    {
      $limit: safeLimit,
    },
  ]);

  const leaderboard = aggregated.map((entry, idx) => ({
    rank: idx + 1,
    userId: entry.userId,
    name: entry.name,
    totalPoints: entry.totalPoints,
    predictionCount: entry.predictionCount,
    correctCount: entry.correctCount,
  }));

  return {
    matchId: normalizedMatchId,
    version: nextVersion(normalizedMatchId),
    generatedAt: new Date().toISOString(),
    leaderboard,
  };
};
