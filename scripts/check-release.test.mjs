import test from 'node:test';
import assert from 'node:assert/strict';
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync, unlinkSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { checkRelease } from './check-release.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
function fixture(t) {
  const dir = mkdtempSync(resolve(tmpdir(), 'buddy-release-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  for (const path of ['backend/package.json','backend/package-lock.json','backend/drizzle','mobile/package.json','mobile/package-lock.json','mobile/app.json','mobile/UX_TESTING.md','README.md','DESIGN.md','RELEASE.md','LIVE_TESTING.md','OPEN_SOURCE_READINESS.md','V1_DEVICE_ACCEPTANCE.md','scripts/verify-android-device.mjs','scripts/device-acceptance.mjs','scripts/device-acceptance.test.mjs','CHANGELOG.md','CONTRIBUTING.md','SECURITY.md','SECURITY_AUDIT.md','TESTING.md','DEPLOYMENT.md','.github/workflows']) {
    mkdirSync(dirname(resolve(dir, path)), { recursive: true });
    cpSync(resolve(root, path), resolve(dir, path), { recursive: true });
  }
  return dir;
}
test('release candidate metadata is consistent', () => assert.deepEqual(checkRelease(root), []));
test('isolated release fixture has no unrelated failures', t => assert.deepEqual(checkRelease(fixture(t)), []));
test('rejects drift between manifest and lockfile', t => {
  const dir = fixture(t);
  const path = resolve(dir, 'mobile/package-lock.json');
  const lock = JSON.parse(readFileSync(path, 'utf8'));
  lock.packages[''].version = '0.0.0';
  writeFileSync(path, JSON.stringify(lock));
  assert.ok(checkRelease(dir).some(error => error.includes('mobile: package and lock versions')));
});
test('rejects missing SQL migration', t => {
  const dir = fixture(t);
  unlinkSync(resolve(dir, 'backend/drizzle/0001_session_hardening.sql'));
  assert.ok(checkRelease(dir).some(error => error.includes('journal/SQL order')));
});
test('rejects a broken snapshot chain and release links', t => {
  const dir = fixture(t);
  const path = resolve(dir, 'backend/drizzle/meta/0001_snapshot.json');
  const snapshot = JSON.parse(readFileSync(path, 'utf8'));
  snapshot.prevId = 'invalid';
  writeFileSync(path, JSON.stringify(snapshot));
  writeFileSync(resolve(dir, 'CHANGELOG.md'), '1.0.0-rc.1 [missing](missing.md)');
  const errors = checkRelease(dir);
  assert.ok(errors.some(error => error.includes('broken snapshot chain')));
  assert.ok(errors.some(error => error.includes('missing local link')));
});
