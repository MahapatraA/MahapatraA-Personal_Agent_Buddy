import { Router } from 'express';
import { authenticate } from '../middleware/auth.middleware';
import * as controller from '../controllers/conversation.controller';
export function createConversationRouter() {
  const router = Router();
  router.use(authenticate, (_req, res, next) => { res.set('Cache-Control', 'no-store'); next(); });
  router.post('/', controller.create);
  router.get('/', controller.list);
  router.get('/:id', controller.get);
  router.delete('/:id', controller.remove);
  router.get('/:id/messages', controller.messages);
  router.get('/:id/runs/:runId', controller.run);
  return router;
}
