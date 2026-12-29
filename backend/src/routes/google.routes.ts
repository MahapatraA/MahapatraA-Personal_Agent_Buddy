import { Router } from 'express';
import { z } from 'zod';
import { authenticate } from '../middleware/auth.middleware';
import { rateLimit } from '../middleware/rate-limit.middleware';
import { parse, userId } from '../controllers/conversation.controller';
import { EmailIntelligenceService } from '../integrations/email-intelligence/service';
import { exactSender } from '../integrations/gmail-digest/filters';
import { GoogleService } from '../integrations/google/service';

const proof = z.string().regex(/^[A-Za-z0-9_-]{43}$/);
export function createGoogleRouter(service = new GoogleService(), intelligence = new EmailIntelligenceService(service)) {
  const router = Router();
  router.use((_req, res, next) => { res.set({ 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer', 'X-Content-Type-Options': 'nosniff' }); next(); });
  // This browser endpoint has no Buddy credential; the proof must be returned via authenticated POST.
  router.get('/callback', rateLimit({ max: 30, windowMs: 60000, key: req => req.ip ?? 'unknown' }), async (req, res) => {
    res.set('Content-Security-Policy', "default-src 'none'; frame-ancestors 'none'; base-uri 'none'");
    const parsed = z.object({ state: proof, code: z.string().min(1).max(4096) }).safeParse(req.query);
    try {
      if (!parsed.success) throw Error();
      const value = await service.callback(parsed.data.state, parsed.data.code);
      res.type('text/plain').send('Return to Buddy and paste this one-time connection code. Do not share it with anyone.\n\n' + value);
    } catch { res.status(400).type('text/plain').send('Google connection could not be completed. Return to Buddy and start again.'); }
  });
  router.use(authenticate, rateLimit({ max: 30, windowMs: 60000, key: req => req.user!.id }));
  router.get('/status', async (req, res) => { res.json(await service.status(userId(req))); });
  router.post('/start', async (req, res) => { const input = parse(z.strictObject({ intendedEmail: z.string().trim().refine(exactSender), secondaryConsent: z.literal(true) }), req.body); res.json(await service.start(userId(req), input.intendedEmail)); });
  router.post('/complete', async (req, res) => { const input = parse(z.strictObject({ proof }), req.body); res.json(await service.complete(userId(req), input.proof)); });
  router.delete('/connection', async (req, res) => { res.json(await service.disconnect(userId(req))); });
  const emailId = z.string().regex(/^[A-Za-z0-9_-]{1,128}$/);
  const intelligenceLimit = rateLimit({ max: 8, windowMs: 60000, key: req => req.user!.id });
  router.get('/intelligence/status', (_req, res) => { res.json(intelligence.status()); });
  router.post('/messages/:id/intelligence/preview', intelligenceLimit, async (req, res) => {
    parse(z.strictObject({}), req.body ?? {});
    res.json(await intelligence.preview(userId(req), parse(emailId, req.params.id)));
  });
  router.post('/messages/:id/intelligence/analyze', intelligenceLimit, async (req, res) => {
    const input = parse(z.strictObject({ previewId: z.uuid(), consent: z.literal(true) }), req.body);
    const abort = new AbortController();
    const close = () => { if (!res.writableEnded) abort.abort(); };
    res.on('close', close);
    try { res.json(await intelligence.analyze(userId(req), parse(emailId, req.params.id), input.previewId, input.consent, abort.signal)); }
    finally { res.off('close', close); }
  });
  router.get('/messages', async (req, res) => {
    const input = parse(z.strictObject({ q: z.string().max(300).optional().default('in:inbox'), pageToken: z.string().min(1).max(2048).optional() }), req.query);
    res.json(await service.search(userId(req), input.q, input.pageToken, AbortSignal.timeout(15000)));
  });
  router.get('/messages/:id', async (req, res) => {
    const id = parse(emailId, req.params.id);
    res.json(await service.read(userId(req), id, AbortSignal.timeout(15000)));
  });
  return router;
}
