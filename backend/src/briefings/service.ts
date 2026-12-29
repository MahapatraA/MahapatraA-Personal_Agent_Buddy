import { GmailDigestService } from '../integrations/gmail-digest/service';
import { CalendarService } from '../integrations/calendar/service';
import { GoogleService } from '../integrations/google/service';
import { NotificationService } from '../integrations/notifications/service';
import type { BackgroundJob } from '../jobs/repository';
import { BriefingRepository } from './repository';

export class BriefingService {
  constructor(private readonly repository = new BriefingRepository(),
    private readonly gmail: Pick<GoogleService, 'search'> = new GoogleService(),
    private readonly notifications: Pick<NotificationService, 'sendUpdate'> = new NotificationService(),
    private readonly now = () => new Date(),
    private readonly calendar: Pick<CalendarService, 'list'> = new CalendarService(),
    private readonly digest: Pick<GmailDigestService, 'summarize'> = new GmailDigestService()) {}
  async run(job: BackgroundJob): Promise<'completed' | 'failed' | 'delivery_unconfirmed'> {
    if (!job.userId || this.now().getTime() - job.scheduledAt.getTime() >= 6 * 3600000) return 'failed';
    const settings = await this.repository.active(job);
    if (!settings) return 'failed';
    const data: Parameters<BriefingRepository['store']>[2] = {
      sourceStatus: settings.includeGmail ? 'unavailable' : 'not_requested', emails: [], truncated: false,
      calendarStatus: settings.includeCalendar ? 'unavailable' : 'not_requested', events: [], calendarTruncated: false
    };
    if (settings.includeGmail) {
      try {
        if (settings.includeGmailDigest) {
          const summary = await this.digest.summarize(job.userId, { from: new Date(job.scheduledAt.getTime() - 86400000), to: job.scheduledAt, ...(settings.includeExtendedGmailDigest ? { aggregate: true as const } : {}) },
            AbortSignal.timeout(settings.includeExtendedGmailDigest ? 36_000 : 25_000), async () => !!await this.repository.active(job));
          const { next: _next, bindingId: _binding, ...publicSummary } = summary;
          data.gmailDigest = publicSummary;
          data.sourceStatus = 'available';
          data.truncated = !summary.complete;
        } else {
          const until = Math.floor(job.scheduledAt.getTime() / 1000);
          const result = await this.gmail.search(job.userId, 'in:inbox {is:important is:unread} after:' + (until - 86400) + ' before:' + until, undefined, AbortSignal.timeout(25000));
          data.sourceStatus = 'available';
          data.emails = result.items.slice(0, 5).map(({ id, from, subject, date }) => ({ id, from, subject, date }));
          data.truncated = !!result.nextPageToken;
        }
      } catch { /* unavailable is distinct from an empty mailbox */ }
    }
    if (settings.includeCalendar) {
      if (!await this.repository.active(job)) return 'failed';
      try {
        const result = await this.calendar.list(job.userId, job.scheduledAt, new Date(job.scheduledAt.getTime() + 86400000), undefined, AbortSignal.timeout(25000));
        data.calendarStatus = 'available';
        data.events = result.items.slice(0, 10).map(({ id, title, start, end, allDay }) => ({ id, title, start, end, allDay }));
        data.calendarTruncated = !!result.nextPageToken;
      } catch { /* preserve independent Gmail outcome */ }
    }
    if (settings.includeJobs) {
      if (!await this.repository.active(job)) return 'failed';
      data.jobsStatus = 'unavailable';
      try {
        const recent = await this.repository.recentJobs(job.userId, job.scheduledAt);
        data.jobsStatus = 'available'; data.jobs = recent.jobs; data.jobsTruncated = recent.truncated;
      } catch { /* distinct from empty history */ }
    }
    if (!await this.repository.store(job, settings, data, this.now())) return 'failed';
    if (settings.push && await this.repository.active(job)) {
      try {
        const expiresAt = new Date(job.scheduledAt.getTime() + 5 * 60000);
        // Preserve late briefing history, but do not ring for an expired invitation.
        if (this.now() >= expiresAt) return 'delivery_unconfirmed';
        const delivery = await this.notifications.sendUpdate(job.userId, settings.voiceCall ? 'briefing_voice' : 'briefing', expiresAt);
        if (!delivery.attempted || delivery.accepted !== delivery.attempted) return 'delivery_unconfirmed';
      } catch { return 'delivery_unconfirmed'; }
    }
    return 'completed';
  }
}
