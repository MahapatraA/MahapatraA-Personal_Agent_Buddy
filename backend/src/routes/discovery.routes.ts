import { Router } from 'express';
import { z } from 'zod';
import { authenticate } from '../middleware/auth.middleware';
import { rateLimit } from '../middleware/rate-limit.middleware';
import { parse, userId } from '../controllers/conversation.controller';
import { DiscoveryService } from '../discovery/service';
import { searchSchema } from '../discovery/source';
export function createDiscoveryRouter(service = new DiscoveryService()) {
  const router = Router();
  router.use(authenticate, (_req, res, next) => { res.set('Cache-Control', 'no-store'); next(); },
    rateLimit({ max: 60, windowMs: 60000, key: req => req.user!.id }));
  router.get('/status', (_req, res) => res.json(service.status()));
  router.post('/search', rateLimit({ max: 5, windowMs: 60000, key: req => req.user!.id }),
    rateLimit({ max: 120, windowMs: 60000, key: () => 'job-search-global' }), async (req, res) => res.json(await service.search(userId(req), parse(searchSchema, req.body))));
  router.post('/verify', rateLimit({ max: 10, windowMs: 60000, key: req => req.user!.id }),
    rateLimit({ max: 120, windowMs: 60000, key: () => 'job-verify-global' }), async (req, res) => {
      const { key } = parse(z.strictObject({ key: z.string().min(1).max(150) }), req.body);
      res.json(await service.verify(userId(req), key));
    });
  router.get('/', async (req, res) => {
    const { offset } = parse(z.strictObject({ offset: z.string().regex(/^\d{1,3}$/).transform(Number).pipe(z.number().int().min(0).max(500)).optional().default(0) }), req.query);
    res.json(await service.list(userId(req), offset));
  });
  router.delete('/', async (req, res) => { await service.clear(userId(req)); res.status(204).end(); });
  return router;
}
