import { Router } from 'express';
import { z } from 'zod';
import { authenticate } from '../middleware/auth.middleware';
import { rateLimit } from '../middleware/rate-limit.middleware';
import { parse, userId } from '../controllers/conversation.controller';
import { ApprovalRepository } from '../approvals/repository';

const decisionSchema = z.strictObject({ fingerprint: z.string().regex(/^[a-f0-9]{64}$/), consent: z.literal(true), deviceAlarmConsent: z.literal(true).optional(), recurringAlarmConsent:z.literal(true).optional() });
export function createApprovalsRouter(repository = new ApprovalRepository()) {
  const router = Router();
  router.use(authenticate, (_req, res, next) => { res.set('Cache-Control', 'no-store'); next(); },
    rateLimit({ max: 40, windowMs: 60000, key: req => req.user!.id }));
  router.get('/', async (req, res) => res.json({ items: await repository.list(userId(req)) }));
  router.get('/:id', async (req, res) => res.json(await repository.get(userId(req), parse(z.uuid(), req.params.id))));
  for (const decision of ['approve', 'reject'] as const) {
    router.post('/:id/' + decision, async (req, res) => {
      const { fingerprint, deviceAlarmConsent,recurringAlarmConsent } = parse(decisionSchema, req.body);
      res.json(await repository.decide(userId(req), parse(z.uuid(), req.params.id), fingerprint, decision, undefined, deviceAlarmConsent,...(recurringAlarmConsent?[true]:[])));
    });
  }
  return router;
}
