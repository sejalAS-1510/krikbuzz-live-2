import { Router } from 'express';
import {
  getMatchBalls,
  getMatchSnapshot,
  listMatches,
  simulateNextDelivery,
} from '../controllers/matchController.js';
import { authenticate, requireRole } from '../middleware/auth.js';

const router = Router();

router.get('/', listMatches);
router.get('/:id', getMatchSnapshot);
router.get('/:id/balls', getMatchBalls);
router.post('/:id/simulate', authenticate, requireRole('admin'), simulateNextDelivery);

export default router;
