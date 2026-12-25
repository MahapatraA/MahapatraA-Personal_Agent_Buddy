import { telemetry } from '../observability/telemetry';
import { closeDatabase } from '../db/client';
import { runMaintenance } from '../jobs/maintenance';
async function main() {
  try { await runMaintenance(); telemetry.record('service_event', 'maintenance', 'ok'); }
  finally { await closeDatabase(); }
}
main().catch(() => { telemetry.record('service_event', 'maintenance', 'failed'); process.exitCode = 1; });
