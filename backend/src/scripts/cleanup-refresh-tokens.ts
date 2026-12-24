import { closeDatabase } from '../db/client';
import { runMaintenance } from '../jobs/maintenance';
async function main() {
  try { console.log('Maintenance completed:', await runMaintenance()); }
  finally { await closeDatabase(); }
}
main().catch(() => { console.error('Maintenance failed.'); process.exitCode = 1; });
