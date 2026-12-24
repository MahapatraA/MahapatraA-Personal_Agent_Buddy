import { Router } from 'express';
import { z } from 'zod';
import { authenticate } from '../middleware/auth.middleware';
import { rateLimit } from '../middleware/rate-limit.middleware';
import { parse, userId } from '../controllers/conversation.controller';
import { MemoryRepository } from '../memory/repository';

const input = z.strictObject({ title: z.string().trim().min(1).max(80), content: z.string().trim().min(1).max(500), consent: z.literal(true) });
export function createMemoryRouter(repository = new MemoryRepository()) {
  const router = Router();
  router.use(authenticate, (_req, res, next) => { res.set('Cache-Control', 'no-store'); next(); },
    rateLimit({ max: 60, windowMs: 60000, key: req => req.user!.id }));
  router.get('/', async (req, res) => res.json({ items: await repository.list(userId(req)) }));
  // Search text may contain private information; send it in the JSON body, not the URL.
  router.post('/search', async (req, res) => {
    const { query } = parse(z.strictObject({ query: z.string().trim().min(1).max(200) }), req.body);
    res.json({ items: await repository.list(userId(req), query) });
  });
  router.post('/', async (req, res) => {
    const { title, content } = parse(input, req.body);
    res.status(201).json(await repository.create(userId(req), { title, content }));
  });
  router.get('/:id', async (req, res) => res.json(await repository.get(userId(req), parse(z.uuid(), req.params.id))));
  router.put('/:id', async (req, res) => {
    const { title, content } = parse(input, req.body);
    res.json(await repository.update(userId(req), parse(z.uuid(), req.params.id), { title, content }));
  });
  router.delete('/:id', async (req, res) => { await repository.remove(userId(req), parse(z.uuid(), req.params.id)); res.status(204).end(); });
  router.delete('/', async (req, res) => { await repository.clear(userId(req)); res.status(204).end(); });
  return router;
}
