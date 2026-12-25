import { statSync } from 'node:fs';

try {
  const age = Date.now() - statSync(process.env.WORKER_HEALTH_FILE ?? '/tmp/buddy-worker-ready').mtimeMs;
  if (age < 0 || age > 30000) process.exitCode = 1;
} catch { process.exitCode = 1; }
