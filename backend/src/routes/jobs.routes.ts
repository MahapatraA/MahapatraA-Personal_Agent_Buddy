import { Router } from 'express';
import { z } from 'zod';
import { authenticate } from '../middleware/auth.middleware';
import { rateLimit } from '../middleware/rate-limit.middleware';
import { parse, userId } from '../controllers/conversation.controller';
import { HttpError } from '../errors/http-error';
import { jobsConfig } from '../jobs/config';
import { JobRepository } from '../jobs/repository';

export function createJobsRouter(repository = new JobRepository(), enabled = () => !!jobsConfig()) {
  const router = Router();
  router.use(authenticate, (_req, res, next) => { res.set('Cache-Control', 'no-store'); next(); },
    rateLimit({ max: 30, windowMs: 60000, key: req => req.user!.id }));
  router.get('/status', (_req, res) => { res.json({ enabled: enabled() }); });
  router.post('/', async (req, res) => {
    if (!enabled()) throw new HttpError(503, 'Background jobs are disabled.');
    const body = parse(z.strictObject({ requestId: z.uuid(), scheduledAt: z.iso.datetime({ offset: true }), consent: z.literal(true) }), req.body);
    res.status(202).json(await repository.createReminder(userId(req), body.requestId, new Date(body.scheduledAt)));
  });
  router.get('/', async (req, res) => { res.json({ items: await repository.list(userId(req)) }); });
  router.get('/:id', async (req, res) => { res.json(await repository.get(userId(req), parse(z.uuid(), req.params.id))); });
  router.delete('/:id', async (req, res) => { res.json(await repository.cancel(userId(req), parse(z.uuid(), req.params.id))); });
  return router;
}
