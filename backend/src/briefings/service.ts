import { classifyDigestMessage, buildDigest } from '../integrations/gmail-digest/digest';
import type { IncrementalBatch } from '../integrations/gmail-digest/incremental';
import { localDate, localDayStart } from './schedule';
import { GmailDigestService } from '../integrations/gmail-digest/service';
import type { CalendarEvent } from '../integrations/calendar/client';
import { CalendarService } from '../integrations/calendar/service';
import { GoogleService } from '../integrations/google/service';
import { NotificationService } from '../integrations/notifications/service';
import { HttpError } from '../errors/http-error';
import type { BackgroundJob } from '../jobs/repository';
import { BriefingRepository } from './repository';

export class BriefingService {
  constructor(private readonly repository = new BriefingRepository(),
    private readonly gmail: Pick<GoogleService, 'search'> & Partial<Pick<GoogleService, 'incrementalUnread'>> = new GoogleService(),
    private readonly notifications: Pick<NotificationService, 'sendUpdate'> = new NotificationService(),
    private readonly now = () => new Date(),
    private readonly calendar: Pick<CalendarService, 'list'> = new CalendarService(),
    private readonly digest: Pick<GmailDigestService, 'summarize'> = new GmailDigestService()) {}
  async run(job: BackgroundJob): Promise<'completed' | 'failed' | 'delivery_unconfirmed'> {
    if (!job.userId || this.now().getTime() - job.scheduledAt.getTime() >= 6 * 3600000) return 'failed';
    const settings = await this.repository.active(job);
    if (!settings) return 'failed';
    const {data,incremental,invalidated} = await this.collect(job.userId,job.scheduledAt,settings,async()=>!!await this.repository.active(job));
    if (invalidated) return 'failed';
    if (!await this.repository.store(job, settings, data, this.now(), ...(incremental ? [incremental] as const : []))) return 'failed';
    if (settings.push && await this.repository.active(job)) {
      try {
        const expiresAt = new Date(job.scheduledAt.getTime() + 5 * 60000);
        // Preserve late briefing history, but do not ring for an expired invitation.
        if (this.now() >= expiresAt) return 'delivery_unconfirmed';
        const delivery = await this.notifications.sendUpdate(job.userId, settings.voiceCall ? 'briefing_voice' : 'briefing', expiresAt, job.id, async () => !!(await this.repository.active(job))?.push);
        if (!delivery.attempted || delivery.accepted !== delivery.attempted) return 'delivery_unconfirmed';
      } catch { return 'delivery_unconfirmed'; }
    }
    return 'completed';
  }
  async fresh(userId: string, requestId: string) {
    const at = this.now();
    const settings = await this.repository.freshSettings(userId);
    if (!settings) throw new HttpError(409, 'Enable and authorize briefing sources first.');
    const day = localDate(settings.timezone,at), slot = 'manual-' + requestId;
    const prior = await this.repository.manualSnapshot(userId,slot);
    if (prior) {
      if ((await this.repository.freshSettings(userId))?.revision!==settings.revision ||
          prior.sourceStatus==='available'&&!settings.includeGmail ||
          prior.calendarStatus==='available'&&(!settings.includeCalendar||!settings.includeExtendedCalendar&&prior.events.length>10))
        throw new HttpError(409,'Briefing authorization changed. Generate a new briefing.');
      if(prior.gmailBindingId && (await this.repository.incrementalState(userId)).bindingId!==prior.gmailBindingId)
        throw new HttpError(409,'The original Gmail connection changed. Generate a new briefing.');
      return prior;
    }
    const authorized = async () => (await this.repository.freshSettings(userId))?.revision === settings.revision;
    const {data,incremental,invalidated} = await this.collect(userId,at,settings,authorized);
    if(invalidated)throw new HttpError(409,'Briefing authorization changed.');
    const saved = await this.repository.storeManual(userId,{day,slot,revision:settings.revision},data,this.now(),incremental);
    if (!saved) throw new HttpError(409,'Briefing authorization or processing state changed. Refresh before retrying.');
    return saved;
  }
  private async collect(userId: string, at: Date, settings: Pick<NonNullable<Awaited<ReturnType<BriefingRepository['active']>>>, 'includeGmail'|'includeGmailDigest'|'includeExtendedGmailDigest'|'incrementalGmailBatch'|'includeReminders'|'includeCalendar'|'includeExtendedCalendar'|'includeJobs'|'timezone'>, authorized: ()=>Promise<boolean>) {
    const data: Parameters<BriefingRepository['store']>[2] = {
      sourceStatus: settings.includeGmail ? 'unavailable' : 'not_requested', emails: [], truncated: false,
      calendarStatus: settings.includeCalendar ? 'unavailable' : 'not_requested', events: [], calendarTruncated: false
    };
    let invalidated=false;
    const guard=async()=>{if(invalidated)return false;const ok=await authorized();if(!ok)invalidated=true;return ok;};
    let incremental: {batch: IncrementalBatch; previousRevision?: string} | undefined;
    const gmailTask = async () => {
    if (settings.includeGmail) {
      try {
        if (settings.incrementalGmailBatch && settings.includeGmailDigest) {
          if (!this.gmail.incrementalUnread) throw Error('Incremental Gmail unavailable');
          const state = await this.repository.incrementalState(userId);
          const pending=await this.repository.unpresentedUnread(userId,state.bindingId,Math.min(5,Math.max(1,settings.incrementalGmailBatch-1)));
          const batch = await this.gmail.incrementalUnread(userId, at, settings.incrementalGmailBatch, state.bindingId, state.checkpoint?.cursor,
            ids => this.repository.knownUnread(userId, state.bindingId, ids), AbortSignal.timeout(30_000), guard,pending);
          const digest = buildDigest({items: batch.items, complete: batch.complete}, new Date(0), at);
          batch.redactedIds=batch.items.filter(m=>classifyDigestMessage(m).category==='security').map(m=>m.id);
          data.gmailDigest = digest;
          data.gmailBindingId = batch.bindingId;
          data.sourceStatus = 'available';
          data.truncated = !batch.complete || batch.items.length > digest.highlights.length;
          data.incrementalReview = { previouslyPresented:await this.repository.presentedCount(userId,state.bindingId,batch.knownIds??[]), pendingReoffered:batch.pendingCount??0, previouslyReviewed: batch.previouslyReviewed, newReviewed: batch.ids.length, ...(batch.newlyReceived!==undefined?{newlyReceived:batch.newlyReceived}:{}), sweepComplete: batch.complete };
          incremental = {batch, previousRevision: state.checkpoint?.revision};
        } else if (settings.includeGmailDigest) {
          const summary = await this.digest.summarize(userId, { from: new Date(at.getTime() - 86400000), to: at, ...(settings.includeExtendedGmailDigest ? { aggregate: true as const } : {}) },
            AbortSignal.timeout(settings.includeExtendedGmailDigest ? 36_000 : 25_000), guard);
          const { next: _next, bindingId: _binding, ...publicSummary } = summary;
          data.gmailDigest = publicSummary;
          if (_binding) data.gmailBindingId = _binding;
          data.sourceStatus = 'available';
          data.truncated = !summary.complete;
        } else {
          const until = Math.floor(at.getTime() / 1000);
          const result = await this.gmail.search(userId, 'in:inbox {is:important is:unread} after:' + (until - 86400) + ' before:' + until, undefined, AbortSignal.timeout(25000));
          data.sourceStatus = 'available';
          data.emails = result.items.slice(0, 5).map(({ id, from, subject, date }) => ({ id, from, subject, date }));
          data.truncated = !!result.nextPageToken;
        }
      } catch { /* unavailable is distinct from an empty mailbox */ }
    }
    };
    const calendarTask = async () => {
    if (settings.includeCalendar) {
      if (!await guard()) return;
      try {
        const from = settings.timezone ? localDayStart(settings.timezone,at) : at;
        const to = new Date(at.getTime() + 7 * 86400000);
        const limit=settings.includeExtendedCalendar?50:10;
        const signal = AbortSignal.timeout(25000), events = new Map<string, CalendarEvent>(), seen = new Set<string>();
        let cursor: string | undefined;
        for (let page = 0; page < (settings.includeExtendedCalendar?10:4); page++) {
          if (!await guard()) return;
          try {
            const result = await this.calendar.list(userId, from, to, cursor, signal);
            if (!await guard()) return;
            let omitted=false;
            for (const {id,title,start,end,allDay} of result.items) {
              if (!events.has(id)) { if(events.size < limit) events.set(id,{id,title,start,end,allDay}); else omitted=true; }
            }
            data.calendarStatus = 'available';
            data.events = [...events.values()].sort((a,b)=>Date.parse(a.start)-Date.parse(b.start));
            data.calendarTruncated = omitted || !!result.nextPageToken;
            if (!result.nextPageToken || events.size >= limit || seen.has(result.nextPageToken)) break;
            seen.add(result.nextPageToken); cursor = result.nextPageToken;
          } catch {
            if (data.calendarStatus === 'available') data.calendarTruncated = true;
            break;
          }
        }
      } catch { /* preserve independent Gmail outcome */ }
    }
    };
    const jobsTask = async () => {
    if (settings.includeJobs) {
      if (!await guard()) return;
      data.jobsStatus = 'unavailable';
      try {
        const recent = await this.repository.recentJobs(userId, at);
        data.jobsStatus = 'available'; data.jobs = recent.jobs; data.jobsTruncated = recent.truncated;
      } catch { /* distinct from empty history */ }
    }
    };
    const reminderTask = async () => {
      if (!settings.includeReminders) return;
      data.reminderStatus = 'unavailable';
      try {
        if (!await guard()) return;
        data.reminders = await this.repository.pendingReminders(userId,at);
        data.reminderStatus = 'available';
      } catch { /* independent outcome */ }
    };
    await Promise.all([gmailTask(), calendarTask(), jobsTask(), reminderTask()]);
    return {data,incremental,invalidated};
  }

}
