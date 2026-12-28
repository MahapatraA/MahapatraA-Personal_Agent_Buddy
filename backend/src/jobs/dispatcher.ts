import type { DispatchJob, JobRepository } from './repository';
export interface DispatchQueue { enqueue(job: DispatchJob): Promise<unknown> }
export class JobDispatcher {
  constructor(private readonly repository: Pick<JobRepository, 'scheduleMaintenance' | 'scheduleBriefings' | 'scheduleMonitoring' | 'recover' | 'due'>,
    private readonly queue: DispatchQueue, private readonly now = () => new Date()) {}
  async tick() {
    const now = this.now();
    let failed = false;
    const attempt = async (work: () => Promise<unknown>) => {
      try { await work(); } catch { failed = true; }
    };
    // A broken housekeeping/source task must not starve independent due reminders.
    await attempt(() => this.repository.scheduleMaintenance(now));
    await attempt(() => this.repository.scheduleBriefings(now));
    await attempt(() => this.repository.scheduleMonitoring(now));
    await attempt(() => this.repository.recover(now));
    const due = await this.repository.due(now);
    // No mark-as-enqueued race: PostgreSQL remains authoritative until worker claims.
    for (const job of due) await attempt(() => this.queue.enqueue(job));
    if (failed) throw Error('One or more scheduler operations failed');
  }
}
