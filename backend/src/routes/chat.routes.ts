import { Router } from 'express';
import { authenticate } from '../middleware/auth.middleware';
import { rateLimit } from '../middleware/rate-limit.middleware';
import { chatController } from '../controllers/chat.controller';
import { ChatService } from '../services/chat.service';
export function createChatRouter(service: ChatService) {
  const router = Router();
  router.post('/', authenticate, rateLimit({ max: 12, windowMs: 60000, key: req => req.user!.id }),
    (_req, res, next) => { res.set('Cache-Control', 'no-store'); next(); }, chatController(service));
  return router;
}
