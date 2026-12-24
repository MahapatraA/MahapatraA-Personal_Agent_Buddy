import { GoogleService } from '../integrations/google/service';
import { NotificationService } from '../integrations/notifications/service';
import type { BackgroundJob } from '../jobs/repository';
import { BriefingRepository } from './repository';

export class BriefingService {
  constructor(private readonly repository = new BriefingRepository(),
    private readonly gmail: Pick<GoogleService, 'search'> = new GoogleService(),
    private readonly notifications: Pick<NotificationService, 'sendUpdate'> = new NotificationService(),
    private readonly now = () => new Date()) {}
  async run(job: BackgroundJob): Promise<'completed' | 'failed' | 'delivery_unconfirmed'> {
    if (!job.userId || this.now().getTime() - job.scheduledAt.getTime() >= 6 * 3600000) return 'failed';
    const settings = await this.repository.active(job);
    if (!settings) return 'failed';
    let data: Parameters<BriefingRepository['store']>[2] = { sourceStatus: 'unavailable', emails: [], truncated: false };
    try {
      // Gmail metadata only. No LLM, body, snippet, external disclosure or mailbox writes.
      const until = Math.floor(job.scheduledAt.getTime() / 1000);
      const result = await this.gmail.search(job.userId, 'in:inbox {is:important is:unread} after:' + (until - 86400) + ' before:' + until, undefined, AbortSignal.timeout(25000));
      data = { sourceStatus: 'available', emails: result.items.slice(0, 5).map(({ id, from, subject, date }) => ({ id, from, subject, date })), truncated: !!result.nextPageToken };
    } catch { /* unavailable is distinct from an empty mailbox */ }
    if (!await this.repository.store(job, settings, data, this.now())) return 'failed';
    if (settings.push && await this.repository.active(job)) {
      try {
        const delivery = await this.notifications.sendUpdate(job.userId);
        if (!delivery.attempted || delivery.accepted !== delivery.attempted) return 'delivery_unconfirmed';
      } catch { return 'delivery_unconfirmed'; }
    }
    return 'completed';
  }
}
