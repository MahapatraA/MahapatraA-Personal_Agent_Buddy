import { readFileSync, readdirSync, existsSync } from 'node:fs';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

export function checkRelease(root) {
  const errors = [];
  const read = path => JSON.parse(readFileSync(resolve(root, path), 'utf8'));
  const requireThat = (condition, message) => { if (!condition) errors.push(message); };
  const backend = read('backend/package.json');
  const version = backend.version;
  requireThat(typeof version === 'string' && /^1\.0\.0(?:-rc\.[1-9]\d*)?$/.test(version), 'Expected V1 RC or stable release version');
  for (const app of ['backend', 'mobile']) {
    const manifest = read(`${app}/package.json`);
    const lock = read(`${app}/package-lock.json`);
    requireThat(manifest.version === version && lock.version === version && lock.packages?.['']?.version === version,
      `${app}: package and lock versions must match`);
    requireThat(manifest.name === lock.name && manifest.name === lock.packages?.['']?.name, `${app}: package names must match`);
    requireThat(manifest.private === true, `${app}: npm publication must be explicitly reviewed`);
  }
  requireThat(read('mobile/app.json').expo.version === String(version).split('-')[0], 'Native app version must match the numeric release version');

  const migrationDir = resolve(root, 'backend/drizzle');
  const journal = read('backend/drizzle/meta/_journal.json');
  const sql = readdirSync(migrationDir).filter(name => name.endsWith('.sql')).sort();
  const snapshots = readdirSync(resolve(migrationDir, 'meta')).filter(name => name.endsWith('_snapshot.json')).sort();
  requireThat(journal.dialect === 'postgresql' && journal.entries.length > 0, 'Expected PostgreSQL migration journal');
  requireThat(sql.length === journal.entries.length && snapshots.length === journal.entries.length, 'Migration/journal/snapshot counts must match');
  let previous;
  const ids = new Set();
  for (const [index, entry] of journal.entries.entries()) {
    const prefix = String(index).padStart(4, '0');
    requireThat(entry.idx === index && entry.tag.startsWith(`${prefix}_`) && sql[index] === `${entry.tag}.sql`, `Migration ${index}: inconsistent journal/SQL order`);
    const snapshotName = `${prefix}_snapshot.json`;
    requireThat(snapshots[index] === snapshotName, `Migration ${index}: missing or misordered snapshot`);
    if (snapshots[index] !== snapshotName) continue;
    const snapshot = read(`backend/drizzle/meta/${snapshotName}`);
    requireThat(snapshot.dialect === journal.dialect && snapshot.version === entry.version, `Migration ${index}: snapshot metadata mismatch`);
    requireThat(typeof snapshot.id === 'string' && !ids.has(snapshot.id) && (index === 0 || snapshot.prevId === previous), `Migration ${index}: broken snapshot chain`);
    ids.add(snapshot.id);
    previous = snapshot.id;
  }

  for (const file of ['README.md','DESIGN.md','RELEASE.md','V1_DEVICE_ACCEPTANCE.md','scripts/verify-android-device.mjs','scripts/device-acceptance.mjs','scripts/device-acceptance.test.mjs','CHANGELOG.md','CONTRIBUTING.md','SECURITY.md','SECURITY_AUDIT.md','TESTING.md','DEPLOYMENT.md','mobile/UX_TESTING.md', '.github/workflows/backend-ci.yml','.github/workflows/mobile-ci.yml','.github/workflows/deployment-ci.yml']) {
    requireThat(existsSync(resolve(root, file)), `Missing release document or workflow: ${file}`);
  }
  for (const file of ['RELEASE.md','CHANGELOG.md']) {
    if (!existsSync(resolve(root, file))) continue;
    const content = readFileSync(resolve(root, file), 'utf8');
    requireThat(content.includes(String(version)), `${file}: release version missing`);
    for (const match of content.matchAll(/\]\(([^)]+)\)/g)) {
      const target = match[1].split('#')[0];
      if (target && !/^[a-z][a-z0-9+.-]*:|^\/\//i.test(target)) {
        requireThat(existsSync(resolve(root, dirname(file), target)), `${file}: missing local link ${target}`);
      }
    }
  }
  return errors;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const errors = checkRelease(fileURLToPath(new URL('../', import.meta.url)));
    if (errors.length) throw new Error(errors.join('\n'));
    console.log('V1 release metadata and migration consistency checks passed.');
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
