import { Router, type Request } from 'express';
import { z } from 'zod';
import { parse } from '../controllers/conversation.controller';
import { unauthorized } from '../errors/http-error';
import { authenticate } from '../middleware/auth.middleware';
import { rateLimit } from '../middleware/rate-limit.middleware';
import { NotificationService, NotificationTestError } from '../integrations/notifications/service';

function session(req: Request) {
  if (!req.user?.sessionId) throw unauthorized('Refresh the session to use notifications.');
  return { userId: req.user.id, familyId: req.user.sessionId };
}
export function createNotificationRouter(service = new NotificationService()) {
  const router = Router();
  router.use(authenticate, (_req, res, next) => { res.set('Cache-Control', 'no-store'); next(); },
    rateLimit({ max: 30, windowMs: 60000, key: req => req.user!.id }));
  router.get('/status', (_req, res) => { res.json(service.status()); });
  router.get('/devices/:id', async (req, res) => {
    res.json(await service.registration(session(req), parse(z.uuid(), req.params.id)));
  });
  router.put('/devices/:id', async (req, res) => {
    const input = parse(z.strictObject({ token: z.string().min(20).max(4096).regex(/^[!-~]+$/), platform: z.enum(['android', 'ios']), consent: z.literal(true) }), req.body);
    res.json(await service.register(session(req), parse(z.uuid(), req.params.id), input));
  });
  router.delete('/devices/:id', async (req, res) => {
    res.json(await service.remove(session(req), parse(z.uuid(), req.params.id)));
  });
  router.post('/devices/:id/test', rateLimit({ max: 3, windowMs: 60000, key: req => req.user!.id }), async (req, res) => {
    const input = parse(z.strictObject({ testId: z.uuid().optional() }), req.body ?? {});
    try { res.json(await service.test(session(req), parse(z.uuid(), req.params.id), input.testId)); }
    catch (error) {
      if (!(error instanceof NotificationTestError)) throw error;
      // Stable codes only: no Firebase response text, token, project or account details.
      res.status(error.status).json({ diagnostic: error.diagnostic });
    }
  });
  return router;
}
