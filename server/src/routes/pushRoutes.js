import { Router } from 'express';
import {
  getPushPublicKey,
  getPushStatus,
  subscribePush,
  unsubscribePush,
} from '../controllers/pushController.js';
import { authenticate, requireRole } from '../middleware/auth.js';

const router = Router();

router.get('/public-key', getPushPublicKey);
router.get('/status', authenticate, requireRole('fan', 'admin'), getPushStatus);
router.post('/subscriptions', authenticate, requireRole('fan', 'admin'), subscribePush);
router.delete('/subscriptions', authenticate, requireRole('fan', 'admin'), unsubscribePush);

export default router;
