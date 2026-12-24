import { Queue, Worker } from 'bullmq';
import IORedis from 'ioredis';
import { JobDispatcher } from './dispatcher';
import { JobProcessor } from './processor';
import { JobRepository, type DispatchJob } from './repository';
import type { JobsConfig } from './config';

export const QUEUE_NAME = 'background';
export function createJobsRuntime(cfg: JobsConfig, repository = new JobRepository(), processor = new JobProcessor(repository)) {
  const producerConnection = new IORedis(cfg.redisUrl, { maxRetriesPerRequest: 1, enableOfflineQueue: false, connectTimeout: 5000, commandTimeout: 5000 });
  const workerConnection = new IORedis(cfg.redisUrl, { maxRetriesPerRequest: null, connectTimeout: 5000 });
  for (const connection of [producerConnection, workerConnection]) connection.on('error', () => { /* no credential-bearing errors */ });
  const queue = new Queue<DispatchJob>(QUEUE_NAME, { connection: producerConnection, prefix: cfg.prefix });
  const worker = new Worker<DispatchJob>(QUEUE_NAME, job => processor.process(job.data), {
    connection: workerConnection, prefix: cfg.prefix, concurrency: 4,
    removeOnComplete: { count: 0 }, removeOnFail: { count: 0 }, maxStalledCount: 1
  });
  queue.on('error', () => console.error('Background queue unavailable.'));
  worker.on('error', () => console.error('Background worker unavailable.'));
  const dispatcher = new JobDispatcher(repository, { enqueue: job => queue.add('execute', job, { jobId: job.id + '-' + job.attempt, attempts: 1 }) });
  let stopped = false, inFlight: Promise<void> | null = null;
  const tick = () => {
    if (stopped || inFlight) return;
    inFlight = dispatcher.tick().catch(() => { console.error('Background dispatch failed; will retry.'); }).finally(() => { inFlight = null; });
  };
  const timer = setInterval(tick, 5000);
  tick();
  return {
    async close() {
      stopped = true; clearInterval(timer);
      await inFlight;
      await worker.close();
      await queue.close();
      producerConnection.disconnect(); workerConnection.disconnect();
    }
  };
}
