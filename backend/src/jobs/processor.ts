import { elapsed, startTimer, telemetry } from '../observability/telemetry';
import { MonitoringService } from '../monitoring/service';
import { BriefingService } from '../briefings/service';
import { z } from 'zod';
import { JobRepository } from './repository';
import { runMaintenance } from './maintenance';
import { NotificationService } from '../integrations/notifications/service';

const notifications = new NotificationService();
export const dispatchSchema = z.strictObject({ id: z.uuid(), attempt: z.number().int().min(1).max(3) });
export class JobProcessor {
  constructor(private readonly repository = new JobRepository(),
    private readonly maintenance: () => Promise<unknown> = runMaintenance,
    private readonly notify: (userId: string, expiresAt: Date, deliveryId: string) => Promise<{ attempted: number; accepted: number }> = (id, expiresAt, deliveryId) => notifications.sendUpdate(id, 'reminder', expiresAt, deliveryId),
    private readonly clock = () => new Date(),
    private readonly briefings = new BriefingService(), private readonly monitoring = new MonitoringService(),
    private readonly retryNotification = (id: string, attempt: number) => notifications.retryDelivery(id,attempt)) {}
  async process(data: unknown) {
    const parsed = dispatchSchema.safeParse(data);
    if (!parsed.success) return;
    const job = await this.repository.claim(parsed.data, this.clock());
    if (!job) return; // stale or duplicate delivery
    const timer = startTimer();
    let result: 'completed' | 'failed' | 'delivery_unconfirmed' = 'completed';
    try {
      if (job.kind === 'maintenance') await this.maintenance();
      else if (job.kind === 'notification_retry') {
        const key=/^notification-retry:([0-9a-f-]{36}):([23])$/.exec(job.scheduleKey ?? '');
        if (!key || !z.uuid().safeParse(key[1]).success || job.userId !== null) result='failed';
        else result=await this.retryNotification(key[1]!,Number(key[2]));
      }
      else if (job.kind === 'job_monitor') result = await this.monitoring.run(job);
      else if (job.kind === 'briefing') result = await this.briefings.run(job);
      else if (this.clock().getTime() - job.scheduledAt.getTime() >= 24 * 60 * 60 * 1000) result = 'failed';
      else if (job.userId) {
        const delivery = await this.notify(job.userId, new Date(job.scheduledAt.getTime() + 24 * 60 * 60 * 1000), job.id);
        // An accepted push is not proof of device delivery. Never retry ambiguous sends.
        if (delivery.attempted === 0) result = 'failed';
        else if (delivery.accepted !== delivery.attempted) result = 'delivery_unconfirmed';
      } else result = 'failed';
    } catch { result = job.kind === 'maintenance' || job.kind === 'job_monitor' ? 'failed' : 'delivery_unconfirmed'; }
    try {
      await this.repository.finish(job, result, this.clock());
      telemetry.record('job_attempt', job.kind, result === 'completed' ? 'ok' : result === 'delivery_unconfirmed' ? 'unconfirmed' : 'failed',
        { jobId: job.id, duration: elapsed(timer) });
    } catch (error) {
      telemetry.record('job_attempt', job.kind, 'persistence_failed', { jobId: job.id, duration: elapsed(timer) });
      throw error;
    }
  }
}
