import './config/env';
import { closeDatabase } from './db/client';
import { jobsConfig } from './jobs/config';
import { createJobsRuntime } from './jobs/runtime';

const config = jobsConfig();
if (!config) { console.error('Set JOBS_ENABLED=true and configure Redis to start the worker.'); process.exit(1); }
const runtime = createJobsRuntime(config);
console.log('Buddy background worker started.');
let closing = false;
async function shutdown() {
  if (closing) return; closing = true;
  const deadline = setTimeout(() => process.exit(1), 30000); deadline.unref();
  try { await runtime.close(); await closeDatabase(); clearTimeout(deadline); process.exit(0); }
  catch { process.exit(1); }
}
process.on('SIGTERM', () => void shutdown());
process.on('SIGINT', () => void shutdown());
