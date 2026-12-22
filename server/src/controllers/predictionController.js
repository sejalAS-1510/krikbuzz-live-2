import { getMatchLeaderboard } from '../services/predictions/leaderboardService.js';
import {
  getUserMatchPredictions,
  submitPrediction,
} from '../services/predictions/predictionService.js';

/**
 * POST /api/matches/:id/predictions
 * Authenticated endpoint for submitting a prediction on the next upcoming over.
 */
export const createPrediction = async (req, res, next) => {
  try {
    const result = await submitPrediction({
      matchId: req.params.id,
      userId: req.user.id,
      input: req.body,
    });

    res.status(201).json(result);
  } catch (error) {
    next(error);
  }
};

/**
 * GET /api/matches/:id/predictions/me
 * Authenticated endpoint returning only the caller's current-cycle predictions
 * and authoritative upcoming-over eligibility.
 */
export const getMyPredictions = async (req, res, next) => {
  try {
    const result = await getUserMatchPredictions({
      matchId: req.params.id,
      userId: req.user.id,
    });

    res.status(200).json(result);
  } catch (error) {
    next(error);
  }
};

/**
 * GET /api/matches/:id/leaderboard
 * Public endpoint returning cumulative settled prediction rankings for a match.
 */
export const getLeaderboard = async (req, res, next) => {
  try {
    const result = await getMatchLeaderboard(req.params.id);
    res.status(200).json(result);
  } catch (error) {
    next(error);
  }
};
