// Declared npm lockfile metadata is an inventory, not license clearance.
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const root = new URL('../', import.meta.url);
const apps = {};
for (const app of ['backend', 'mobile']) {
  const lock = JSON.parse(readFileSync(fileURLToPath(new URL(`${app}/package-lock.json`, root)), 'utf8'));
  const packages = Object.entries(lock.packages).filter(([path]) => path).map(([path, entry]) => ({
    path, version: entry.version ?? null, declaredLicense: entry.license ?? null,
    devOnly: entry.dev === true, optional: entry.optional === true
  })).sort((a, b) => a.path.localeCompare(b.path, 'en'));
  const counts = {};
  for (const entry of packages) counts[entry.declaredLicense ?? '(missing)'] = (counts[entry.declaredLicense ?? '(missing)'] ?? 0) + 1;
  apps[app] = { lockfileEntries: packages.length, declaredLicenseCounts: counts, missingLicenseCount: packages.filter(p => !p.declaredLicense).length };
  if (process.argv.includes('--full')) apps[app].packages = packages;
}
console.log(JSON.stringify(apps, null, 2));
