import './config/env';
import { createServer } from 'node:http';
import { rmSync, writeFileSync } from 'node:fs';
import { closeDatabase } from './db/client';
import { jobsConfig } from './jobs/config';
import { createJobsRuntime } from './jobs/runtime';
import { observabilityConfig } from './observability/config';
import { metricsHandler } from './observability/http';
import { telemetry } from './observability/telemetry';

const fatal = () => { telemetry.record('service_event', 'worker', 'fatal'); process.exit(1); };
process.on('uncaughtException', fatal);
process.on('unhandledRejection', fatal);
const config = jobsConfig();
if (!config) { telemetry.record('service_event', 'worker', 'fatal'); process.exit(1); }
const metrics = observabilityConfig();
const handler = metricsHandler(metrics.metricsToken);
const metricsServer = metrics.workerMetricsPort === undefined ? undefined : createServer((req, res) => {
  if (req.url !== '/internal/metrics') { res.statusCode = 404; res.end(); return; }
  handler(req, res);
});
metricsServer?.on('error', fatal);
metricsServer?.listen(metrics.workerMetricsPort!, '127.0.0.1');
const healthFile = process.env.WORKER_HEALTH_FILE;
if (healthFile) rmSync(healthFile, { force: true });
const runtime = createJobsRuntime(config, undefined, undefined,
  healthFile ? () => writeFileSync(healthFile, '', { mode: 0o600 }) : undefined);
telemetry.record('service_event', 'worker', 'started');
let closing = false;
async function shutdown() {
  if (closing) return; closing = true;
  const deadline = setTimeout(() => process.exit(1), 30000); deadline.unref();
  try {
    if (metricsServer) {
      const closed = new Promise<void>((resolve, reject) => metricsServer.close(error => error ? reject(error) : resolve()));
      metricsServer.closeAllConnections();
      await closed;
    }
    await runtime.close(); await closeDatabase(); clearTimeout(deadline);
    telemetry.record('service_event', 'worker', 'stopped'); process.exit(0);
  } catch { fatal(); }
}
process.on('SIGTERM', () => void shutdown());
process.on('SIGINT', () => void shutdown());
