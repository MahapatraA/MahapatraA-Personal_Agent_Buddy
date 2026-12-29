import { Router } from 'express';
import { z } from 'zod';
import { authenticate } from '../middleware/auth.middleware';
import { rateLimit } from '../middleware/rate-limit.middleware';
import { parse, userId } from '../controllers/conversation.controller';
import { jobsConfig } from '../jobs/config';
import { HttpError } from '../errors/http-error';
import { BriefingService } from '../briefings/service';
import { BriefingRepository } from '../briefings/repository';
import { validTimezone, validTime, MAX_BRIEFING_TIMES } from '../briefings/schedule';
import { CalendarService } from '../integrations/calendar/service';
import { GoogleService } from '../integrations/google/service';

export function createBriefingsRouter(repository = new BriefingRepository(), enabled = () => !!jobsConfig(), google: Pick<GoogleService, 'status'> = new GoogleService(), calendar: Pick<CalendarService, 'status'> = new CalendarService()) {
  const router = Router();
  router.use(authenticate, (_req, res, next) => { res.set('Cache-Control', 'no-store'); next(); },
    rateLimit({ max: 30, windowMs: 60000, key: req => req.user!.id }));
  router.get('/settings', async (req, res) => res.json({ available: enabled(), ...await repository.settings(userId(req)) }));
  router.put('/settings', async (req, res) => {
    const { consent, digestConsent, extendedDigestConsent, incrementalConsent, ...settings } = parse(z.strictObject({ enabled: z.boolean(), time: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/),
      times: z.array(z.string().refine(validTime)).min(1).max(MAX_BRIEFING_TIMES).refine(v => new Set(v).size === v.length).optional(), voiceCall: z.boolean().optional(),
      timezone: z.string().max(64).refine(validTimezone), push: z.boolean(), includeGmail: z.boolean().optional().default(true), includeCalendar: z.boolean().optional().default(false), includeJobs: z.boolean().optional(), includeGmailDigest: z.boolean().optional(), includeExtendedGmailDigest: z.boolean().optional(), extendedDigestConsent: z.boolean().optional(), incrementalGmailBatch: z.number().int().min(1).max(25).nullable().optional(), incrementalConsent: z.boolean().optional(), includeReminders: z.boolean().optional(), consent: z.boolean(), digestConsent: z.boolean().optional() }), req.body);
    if (settings.voiceCall && !settings.push) throw new HttpError(400, 'Voice briefing invitations require push notifications.');
    if (settings.includeGmailDigest && !settings.includeGmail) throw new HttpError(400, 'Select Gmail to enable its digest.');
    if (settings.includeExtendedGmailDigest && (!settings.includeGmail || !settings.includeGmailDigest)) throw new HttpError(400, 'Select the Gmail digest before enabling expanded coverage.');
    if (settings.incrementalGmailBatch && (!settings.includeGmail || !settings.includeGmailDigest || settings.includeExtendedGmailDigest)) throw new HttpError(400, 'Select the local incremental digest instead of expanded coverage.');
    if (settings.enabled) {
      if (settings.incrementalGmailBatch && incrementalConsent !== true) throw new HttpError(400, 'Explicit incremental unread consent required.');
      if (settings.includeExtendedGmailDigest && extendedDigestConsent !== true) throw new HttpError(400, 'Explicit expanded daily Gmail digest consent is required.');
      if (settings.includeGmailDigest && digestConsent !== true) throw new HttpError(400, 'Explicit daily Gmail digest consent is required.');
      if (!consent) throw new HttpError(400, 'Explicit briefing consent is required.');
      if (!enabled()) throw new HttpError(503, 'Background jobs are disabled.');
      if (!settings.includeGmail && !settings.includeCalendar && !settings.includeJobs && !settings.includeReminders) throw new HttpError(400, 'Select at least one briefing source.');
      if (settings.includeGmail && !(await google.status(userId(req))).connected) throw new HttpError(409, 'Connect Gmail first.');
      if (settings.includeCalendar && !(await calendar.status(userId(req))).connected) throw new HttpError(409, 'Connect Calendar first.');
    }
    res.json(await repository.configure(userId(req), settings));
  });
  router.post('/now', async (req,res) => {
    const { requestId } = parse(z.strictObject({requestId:z.uuid()}),req.body);
    const {userId: _owner,gmailBindingId: _binding,...item} = await new BriefingService(repository).fresh(userId(req),requestId);
    res.json(item);
  });
  router.get('/', async (req, res) => res.json({ items: await repository.list(userId(req)) }));
  router.delete('/', async (req, res) => { await repository.clear(userId(req)); res.status(204).end(); });
  return router;
}
