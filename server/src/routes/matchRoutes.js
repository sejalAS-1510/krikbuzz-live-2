import { Router } from 'express';
import {
  getMatchBalls,
  getMatchSnapshot,
  getMatchSummaries,
  listMatches,
  simulateNextDelivery,
} from '../controllers/matchController.js';
import {
  createPrediction,
  getLeaderboard,
  getMyPredictions,
} from '../controllers/predictionController.js';
import {
  getChatHistory,
  postChatMessage,
} from '../controllers/chatController.js';
import { askMatch } from '../controllers/askController.js';
import { authenticate, requireRole } from '../middleware/auth.js';

const router = Router();

router.get('/', listMatches);
router.get('/:id', getMatchSnapshot);
router.get('/:id/balls', getMatchBalls);
router.get('/:id/summaries', getMatchSummaries);
router.get('/:id/leaderboard', getLeaderboard);
router.post('/:id/ask', askMatch);
router.post('/:id/simulate', authenticate, requireRole('admin'), simulateNextDelivery);
router.get('/:id/chat', getChatHistory);
router.post('/:id/chat', authenticate, postChatMessage);
router.get('/:id/predictions/me', authenticate, requireRole('fan', 'admin'), getMyPredictions);
router.post('/:id/predictions', authenticate, requireRole('fan', 'admin'), createPrediction);

export default router;
