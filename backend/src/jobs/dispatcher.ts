import type { DispatchJob, JobRepository } from './repository';
export interface DispatchQueue { enqueue(job: DispatchJob): Promise<unknown> }
export class JobDispatcher {
  constructor(private readonly repository: Pick<JobRepository, 'scheduleMaintenance' | 'scheduleBriefings' | 'scheduleMonitoring' | 'recover' | 'due'>,
    private readonly queue: DispatchQueue, private readonly now = () => new Date()) {}
  async tick() {
    const now = this.now();
    await this.repository.scheduleMaintenance(now);
    await this.repository.scheduleBriefings(now);
    await this.repository.scheduleMonitoring(now);
    await this.repository.recover(now);
    // No mark-as-enqueued race: PostgreSQL remains authoritative until worker claims.
    const due = await this.repository.due(now);
    for (const job of due) await this.queue.enqueue(job);
  }
}
