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
import { classifyBriefingFollowup, semanticInput, snapshotKey } from '../briefings/semantic';
import { classifyDigestMessage } from '../integrations/gmail-digest/digest';
import { getDatabase } from '../db/client';
import { getFreshContext } from '../briefings/fresh-context';
import { GoogleService } from '../integrations/google/service';

export function createBriefingsRouter(repository = new BriefingRepository(), enabled = () => !!jobsConfig(), google: Pick<GoogleService, 'status'> = new GoogleService(), calendar: Pick<CalendarService, 'status'> = new CalendarService(), classify = classifyBriefingFollowup, reader:Pick<GoogleService,'read'> = new GoogleService()) {
  const router = Router();
  router.use(authenticate, (_req, res, next) => { res.set('Cache-Control', 'no-store'); next(); },
    rateLimit({ max: 30, windowMs: 60000, key: req => req.user!.id }));
  router.get('/settings', async (req, res) => res.json({ available: enabled(), ...await repository.settings(userId(req)) }));
  router.put('/settings', async (req, res) => {
    const { consent, digestConsent, extendedDigestConsent, incrementalConsent, calendarConsent, ...settings } = parse(z.strictObject({ enabled: z.boolean(), time: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/),
      times: z.array(z.string().refine(validTime)).min(1).max(MAX_BRIEFING_TIMES).refine(v => new Set(v).size === v.length).optional(), voiceCall: z.boolean().optional(),
      timezone: z.string().max(64).refine(validTimezone), push: z.boolean(), includeGmail: z.boolean().optional().default(true), includeCalendar: z.boolean().optional().default(false), includeExtendedCalendar:z.boolean().optional(),calendarConsent:z.boolean().optional(), includeJobs: z.boolean().optional(), includeGmailDigest: z.boolean().optional(), includeExtendedGmailDigest: z.boolean().optional(), extendedDigestConsent: z.boolean().optional(), incrementalGmailBatch: z.number().int().min(1).max(25).nullable().optional(), incrementalConsent: z.boolean().optional(), includeReminders: z.boolean().optional(), consent: z.boolean(), digestConsent: z.boolean().optional() }), req.body);
    if (settings.voiceCall && !settings.push) throw new HttpError(400, 'Voice briefing invitations require push notifications.');
    if (settings.includeGmailDigest && !settings.includeGmail) throw new HttpError(400, 'Select Gmail to enable its digest.');
    if (settings.includeExtendedGmailDigest && (!settings.includeGmail || !settings.includeGmailDigest)) throw new HttpError(400, 'Select the Gmail digest before enabling expanded coverage.');
    if (settings.incrementalGmailBatch && (!settings.includeGmail || !settings.includeGmailDigest || settings.includeExtendedGmailDigest)) throw new HttpError(400, 'Select the local incremental digest instead of expanded coverage.');
    if(settings.includeExtendedCalendar&&!settings.includeCalendar)throw new HttpError(400,'Select Calendar first.');
    if (settings.enabled) {
      if(settings.includeExtendedCalendar&&calendarConsent!==true)throw new HttpError(400,'Explicit expanded Calendar consent required.');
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
  router.post('/access', async (req,res) => {
    const key=parse(snapshotKey,req.body);
    const session=await repository.sessionSnapshot(userId(req),key);
    if(!session)throw new HttpError(409,'Briefing session no longer authorized.');
    res.json(session.access);
  });
  router.post('/gmail-presented',async(req,res)=>{
    const {snapshot,indices}=parse(z.strictObject({snapshot:snapshotKey,indices:z.array(z.number().int().min(0).max(9)).min(1).max(10)}),req.body);
    res.json(await repository.acknowledgeGmailHighlights(userId(req),snapshot,[...new Set(indices)]));
  });
  router.post('/resolve', async (req,res) => {
    const input=parse(semanticInput,req.body),owner=userId(req);
    const session=await repository.sessionSnapshot(owner,input.snapshot);
    if(!session)throw new HttpError(409,'Briefing session no longer authorized.');
    const validateQueryContext=async()=>{
      const authorized=new Set<string>();
      if(input.queryContext)for(const kind of ['email','event'] as const){
        const runId=input.queryContext[kind];
        if(!runId)continue;
        const row=await getFreshContext(getDatabase(),owner,input.queryContext.conversationId,runId,new Date(),req.user!.sessionId);
        const context=row?.context;
        const count=kind==='email'&&context?.kind==='gmail'?context.fresh?.digest.highlights.length:
          kind==='event'&&context?.kind==='calendar'?context.fresh.events.length:undefined;
        const declared=input.sources.find(source=>source.kind===kind)?.count??0;
        if(!row||row.pref.revision!==session.revision||count===undefined||count!==declared)
          throw new HttpError(409,'Fresh briefing source authorization changed.');
        authorized.add(kind);
      }
      return authorized;
    };
    const fresh=await validateQueryContext();
    const allowed=(kind:string)=>fresh.has(kind)||(kind==='email'?session.access.gmail:kind==='event'?session.access.calendar:
      kind==='reminder'||kind==='alarm'?session.access.reminders:kind==='call');
    if(input.sources.some(source=>!allowed(source.kind)))throw new HttpError(409,'Briefing source authorization changed.');
    // The classifier receives only the original allowlisted question and index descriptors.
    const {queryContext:_queryContext,...classification}=input;
    const result=await classify(classification);
    const current=await repository.sessionSnapshot(owner,input.snapshot);
    if(!current||current.revision!==session.revision||Object.keys(session.access).some(k=>session.access[k as keyof typeof session.access]!==current.access[k as keyof typeof current.access]))
      throw new HttpError(409,'Briefing source authorization changed.');
    await validateQueryContext();
    res.json(result);
  });
  router.post('/email', async (req,res) => {
    const {snapshot,index}=parse(z.strictObject({snapshot:snapshotKey,index:z.number().int().min(0).max(9)}),req.body);
    const session=await repository.sessionSnapshot(userId(req),snapshot);
    if(!session?.access.gmail||!session.binding)throw new HttpError(409,'Gmail briefing authorization changed.');
    const data=session.snapshot,highlight=data.gmailDigest?.highlights[index];
    const id=data.gmailDigest?highlight?.messageId:data.emails[index]?.id;
    if(!id||highlight?.category==='security')throw new HttpError(404,'No readable saved email at this position. Open Gmail for the original.');
    const message=await reader.read(userId(req),id,AbortSignal.timeout(12000),session.binding);
    const current=await repository.sessionSnapshot(userId(req),snapshot);
    if(!current?.access.gmail||current.revision!==session.revision||current.binding!==session.binding)
      throw new HttpError(409,'Gmail briefing authorization changed.');
    // No provider/model receives a message body. Explicit on-screen or spoken
    // read only, bounded by the Google client, with security email details hidden.
    if(classifyDigestMessage(message).category==='security'||classifyDigestMessage({...message,snippet:message.text.slice(0,500)}).category==='security')throw new HttpError(409,'Security-related email details are hidden in briefings. Open Gmail.');
    res.json({subject:message.subject, text:message.text||message.snippet, excerptOnly:!message.text||message.text.length>=6000});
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
