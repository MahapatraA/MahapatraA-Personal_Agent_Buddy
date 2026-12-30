import { Router } from 'express';
import { z } from 'zod';
import { authenticate } from '../middleware/auth.middleware';
import { rateLimit } from '../middleware/rate-limit.middleware';
import { parse, userId } from '../controllers/conversation.controller';
import { eventInput, manualEventInput } from '../integrations/calendar/event';
import { isActiveSession } from '../services/session.service';
import { unauthorized } from '../errors/http-error';
import { alarmWatchInput, issueAlarmWatch, verifyAlarmWatch } from '../integrations/calendar/alarm-watch';
import { CalendarService } from '../integrations/calendar/service';

const proof = z.string().regex(/^[A-Za-z0-9_-]{43}$/);
export function createCalendarRouter(service = new CalendarService()) {
  const router = Router();
  router.use((_req, res, next) => { res.set({ 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer', 'X-Content-Type-Options': 'nosniff' }); next(); });
  router.get('/callback', rateLimit({ max: 30, windowMs: 60000, key: req => req.ip ?? 'unknown' }), async (req, res) => {
    res.set('Content-Security-Policy', "default-src 'none'; frame-ancestors 'none'; base-uri 'none'");
    const parsed = z.object({ state: proof, code: z.string().min(1).max(4096) }).safeParse(req.query);
    try {
      if (!parsed.success) throw Error();
      const value = await service.callback(parsed.data.state, parsed.data.code);
      res.type('text/plain').send('Return to Buddy Calendar and paste this one-time connection code. Do not share it with anyone.\n\n' + value);
    } catch { res.status(400).type('text/plain').send('Calendar connection could not be completed. Return to Buddy and start again.'); }
  });
  // Separate audience: this bearer cannot authenticate to the general API.
  // No refresh token, Calendar details, write permission or arbitrary ID lookup.
  router.post('/events/alarm-watch/check', rateLimit({max:60,windowMs:60000,key:req=>req.ip??'unknown'}), async(req,res)=>{
    const input=parse(alarmWatchInput,req.body), grant=verifyAlarmWatch(req.headers.authorization,input);
    if(!await isActiveSession(grant.sub,grant.sid)) throw unauthorized();
    const result=await service.alarmChanges(grant.sub,input.connectionId,input.eventIds,AbortSignal.timeout(15000));
    if(!await isActiveSession(grant.sub,grant.sid)) throw unauthorized();
    res.json(result);
  });
  router.use(authenticate, rateLimit({ max: 30, windowMs: 60000, key: req => req.user!.id }));
  router.get('/status', async (req, res) => res.json(await service.status(userId(req))));
  router.post('/start', async (req, res) => { const input = parse(z.strictObject({ consent: z.literal(true), writeAccess: z.literal(true).optional() }), req.body); res.json(await (input.writeAccess ? service.start(userId(req), true) : service.start(userId(req)))); });
  router.post('/complete', async (req, res) => res.json(await service.complete(userId(req), parse(z.strictObject({ proof }), req.body).proof)));
  router.delete('/connection', async (req, res) => res.json(await service.disconnect(userId(req))));
  router.post('/events/preview', async (req, res) => {
    res.json(await service.previewManual(userId(req), parse(manualEventInput, req.body)));
  });
  router.post('/events/create', rateLimit({ max: 5, windowMs: 60000, key: req => req.user!.id }), async (req, res) => {
    const input = parse(z.strictObject({ requestId: z.uuid(), event: eventInput, consent: z.literal(true) }), req.body);
    res.status(201).json(await service.createManual(userId(req), input.requestId, input.event));
  });
  router.post('/events/alarm-watch/grant', async(req,res)=>{
    const input=parse(alarmWatchInput.safeExtend({consent:z.literal(true)}),req.body);
    const owner=userId(req);
    if(await service.currentConnection(owner)!==input.connectionId || !req.user?.sessionId ||
      !await isActiveSession(owner,req.user.sessionId)) throw unauthorized();
    res.json(issueAlarmWatch(owner,req.user.sessionId,input));
  });
  router.post('/events/alarm-status', async (req, res) => {
    const input = parse(z.strictObject({ connectionId: z.uuid(), consent: z.literal(true),
      eventIds: z.array(z.string().min(1).max(1024)).min(1).max(32).refine(ids => new Set(ids).size === ids.length) }), req.body);
    res.json(await service.alarmChanges(userId(req), input.connectionId, input.eventIds, AbortSignal.timeout(15000)));
  });
  router.get('/events', async (req, res) => {
    const query = parse(z.strictObject({ from: z.iso.datetime({ offset: true }), to: z.iso.datetime({ offset: true }), pageToken: z.string().min(1).max(2048).optional() }), req.query);
    res.json(await service.listBound(userId(req), new Date(query.from), new Date(query.to), query.pageToken, AbortSignal.timeout(15000)));
  });
  return router;
}
