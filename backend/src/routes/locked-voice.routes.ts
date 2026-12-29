import { Router, type Request } from 'express';
import { z } from 'zod';
import { authenticate } from '../middleware/auth.middleware';
import { rateLimit } from '../middleware/rate-limit.middleware';
import { badRequest, unauthorized } from '../errors/http-error';
import { LockedVoiceService } from '../voice/locked-voice';

const leaseSchema = z.strictObject({
  consent: z.literal(true),
  autoRearm: z.boolean().default(false),
  minutes: z.number().int().default(15),
  chargingOnly: z.boolean().default(false),
  tools: z.strictObject({ web: z.boolean(), calendar: z.boolean(), reminders: z.boolean().optional(), timezone: z.string().min(1).max(100) }).optional(),
});
const requestSchema = z.strictObject({ question: z.string().trim().min(1).max(350), discardDraft: z.boolean().optional() });
function capability(req: Request): string {
  const match = /^Bearer ([A-Za-z0-9_-]{43})$/.exec(req.headers.authorization ?? '');
  if (!match) throw unauthorized();
  return match[1]!;
}
export function createLockedVoiceRouter(service = new LockedVoiceService()) {
  const router = Router();
  router.use((_req, res, next) => { res.set('Cache-Control', 'no-store'); next(); });
  router.post('/lease', authenticate, rateLimit({ max: 4, windowMs: 60_000, key: req => req.user!.id }), (req, res) => {
    const parsed = leaseSchema.safeParse(req.body);
    if (!parsed.success) throw badRequest('Explicit voice consent and valid settings are required.');
    res.json(service.issue(req.user!.id, req.user!.sessionId, parsed.data));
  });
  router.post('/answer', async (req, res) => {
    const token = capability(req);
    const parsed = requestSchema.safeParse(req.body);
    if (!parsed.success) throw badRequest('Invalid voice question.');
    res.json(await service.answerResult(token, parsed.data.question, parsed.data.discardDraft));
  });
  router.post('/conversation/end', async (req, res) => {
    await service.resetConversation(capability(req));
    res.status(204).end();
  });
  router.delete('/lease', (req, res) => { service.revoke(capability(req)); res.status(204).end(); });
  return router;
}
