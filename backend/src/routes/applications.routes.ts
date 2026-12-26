import { Router } from 'express';
import { z } from 'zod';
import { authenticate } from '../middleware/auth.middleware';
import { rateLimit } from '../middleware/rate-limit.middleware';
import { parse, userId } from '../controllers/conversation.controller';
import { ApplicationRepository } from '../applications/repository';
import { approveSchema, createDraftSchema, editDraftSchema, reviewSchema, submittedSchema } from '../applications/draft';

import { contactSchema } from '../applications/submission';

export function createApplicationsRouter(repository = new ApplicationRepository()) {
  const router = Router();
  router.use(authenticate, (_req, res, next) => { res.set('Cache-Control', 'no-store'); next(); },
    rateLimit({ max: 60, windowMs: 60000, key: req => req.user!.id }));
  router.get('/', async (req, res) => res.json({ items: await repository.list(userId(req)) }));
  router.post('/', async (req, res) => res.status(201).json(await repository.create(userId(req), parse(createDraftSchema, req.body))));
  router.put('/:id', async (req, res) => res.json(await repository.edit(userId(req), parse(z.uuid(), req.params.id), parse(editDraftSchema, req.body))));
  router.post('/:id/review', async (req, res) => {
    const { revision } = parse(reviewSchema, req.body);
    res.json(await repository.review(userId(req), parse(z.uuid(), req.params.id), revision));
  });
  router.post('/:id/approve', async (req, res) => {
    const { revision, token } = parse(approveSchema, req.body);
    res.json(await repository.approve(userId(req), parse(z.uuid(), req.params.id), revision, token));
  });
  router.post('/:id/submission-review', rateLimit({ max: 5, windowMs: 60000, key: req => req.user!.id }),
    rateLimit({ max: 60, windowMs: 60000, key: () => 'application-review-global' }), async (req, res) => {
      const { revision, contact } = parse(z.strictObject({ revision: z.uuid(), contact: contactSchema, consent: z.literal(true) }), req.body);
      res.json(await repository.submissionReview(userId(req), parse(z.uuid(), req.params.id), revision, contact));
    });
  router.post('/:id/submit', rateLimit({ max: 3, windowMs: 60000, key: req => req.user!.id }),
    rateLimit({ max: 30, windowMs: 60000, key: () => 'application-submit-global' }), async (req, res) => {
      const input = parse(approveSchema.extend({ contact: contactSchema, notPreviouslySubmitted: z.literal(true) }), req.body);
      res.json(await repository.submit(userId(req), parse(z.uuid(), req.params.id), input.revision, input.token, input.contact));
    });
  router.post('/:id/submitted', async (req, res) => {
    const { revision } = parse(submittedSchema, req.body);
    res.json(await repository.submitted(userId(req), parse(z.uuid(), req.params.id), revision));
  });
  router.delete('/:id', async (req, res) => { await repository.remove(userId(req), parse(z.uuid(), req.params.id)); res.status(204).end(); });
  router.delete('/', async (req, res) => { await repository.remove(userId(req)); res.status(204).end(); });
  return router;
}
