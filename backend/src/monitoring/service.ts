import { rankPostings } from '../discovery/ranking';
import { discoveryConfig, JobSourceClient, sharedJobSourceClient } from '../discovery/source';
import { NotificationService } from '../integrations/notifications/service';
import type { BackgroundJob } from '../jobs/repository';
import { MonitoringRepository } from './repository';
import { sourceFingerprint } from './types';

export class MonitoringService {
  constructor(private repository = new MonitoringRepository(), private sources: JobSourceClient = sharedJobSourceClient,
    private notifications: Pick<NotificationService, 'sendUpdate'> = new NotificationService(), private config = discoveryConfig, private now = () => new Date()) {}
  async run(job: BackgroundJob): Promise<'completed' | 'failed' | 'delivery_unconfirmed'> {
    if (!job.userId || this.now().getTime() - job.scheduledAt.getTime() >= 6 * 3600000) return 'failed';
    const settings = await this.repository.active(job, this.now());
    if (!settings) return 'failed';
    let sources;
    try { sources = this.config(); } catch { return 'failed'; }
    if (!sources.length || sourceFingerprint(sources) !== settings.sourceFingerprint) return 'failed'; // Requires fresh consent.
    const results = await Promise.all(sources.map(source => this.sources.list(source)));
    const candidates = rankPostings(results.flatMap(result => result.items), settings);
    const summary = await this.repository.store(job, settings.revision, candidates, results.map(({ source, status }) => ({ ...source, status })), this.now());
    if (!summary) return 'failed';
    if (summary.notification === 'unconfirmed') {
      try {
        if (!await this.repository.canNotify(job, settings.revision, this.now())) return 'delivery_unconfirmed';
        const receipt = await this.notifications.sendUpdate(job.userId);
        if (!receipt.attempted || receipt.accepted !== receipt.attempted) return 'delivery_unconfirmed';
        return await this.repository.confirmNotification(job, settings.revision, this.now()) ? 'completed' : 'delivery_unconfirmed';
      } catch { return 'delivery_unconfirmed'; }
    }
    return results.every(result => result.status === 'unavailable') ? 'failed' : 'completed';
  }
}
