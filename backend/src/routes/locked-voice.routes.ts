import { Router, type Request } from 'express';
import { z } from 'zod';
import { authenticate } from '../middleware/auth.middleware';
import { rateLimit } from '../middleware/rate-limit.middleware';
import { badRequest, unauthorized } from '../errors/http-error';
import { LockedVoiceService } from '../voice/locked-voice';

import { privateScopes } from '../voice/private-authorization';

const leaseSchema = z.strictObject({
  consent: z.literal(true),
  autoRearm: z.boolean().default(false),
  minutes: z.number().int().default(15),
  chargingOnly: z.boolean().default(false),
  privateReads: z.strictObject({ publicKey: z.string().min(80).max(160), scopes: z.array(z.enum(privateScopes)).min(1).max(privateScopes.length) }).optional(),
  tools: z.strictObject({ web: z.boolean(), calendar: z.boolean(), reminders: z.boolean().optional(), recurringAlarms:z.boolean().optional(), timezone: z.string().min(1).max(100) }).optional(),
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
  router.post('/private/challenge', async (req, res) => {
    if (!z.strictObject({}).safeParse(req.body).success) throw badRequest('Invalid challenge request.');
    res.json(await service.privateChallenge(capability(req)));
  });
  router.post('/private/authorize', async (req, res) => {
    const parsed = z.strictObject({ nonce: z.string().length(43), proof: z.string().min(8).max(144) }).safeParse(req.body);
    if (!parsed.success) throw badRequest('Invalid authentication proof.');
    res.json(await service.authorizePrivate(capability(req), parsed.data.nonce, parsed.data.proof));
  });
  router.post('/private/answer', async (req, res) => {
    const parsed = z.strictObject({ privateToken: z.string().length(43), question: z.string().trim().min(1).max(350) }).safeParse(req.body);
    if (!parsed.success) throw badRequest('Invalid private question.');
    res.json(await service.privateAnswer(capability(req), parsed.data.privateToken, parsed.data.question));
  });
  // No local alarm inventory, title, transcript, rule or proposal reaches the server.
  // This endpoint only validates and counts a turn on the explicitly scoped private lease.
  router.post('/private/alarm-edit/turn', async (req, res) => {
    const parsed = z.strictObject({ privateToken: z.string().length(43) }).safeParse(req.body);
    if (!parsed.success) throw badRequest('Invalid private alarm authorization.');
    await service.privateAlarmEditTurn(capability(req), parsed.data.privateToken);
    res.json({ authorized: true });
  });
  router.post('/conversation/end', async (req, res) => {
    await service.resetConversation(capability(req));
    res.status(204).end();
  });
  router.post('/conversation/resume-after-call', async (req, res) => {
    await service.resetConversation(capability(req), true);
    res.status(204).end();
  });
  router.delete('/lease', (req, res) => { service.revoke(capability(req)); res.status(204).end(); });
  return router;
}
