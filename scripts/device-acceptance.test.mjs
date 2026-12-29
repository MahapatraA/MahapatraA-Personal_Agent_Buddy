import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { makeRecord, validateRecord, saveRecord, CASES, SCHEMA } from './device-acceptance.mjs';

const candidate = { commit: 'a'.repeat(40), apkSha256: 'b'.repeat(64), version: '1.0.0', api: 36, date: '2025-01-01T00:00:00.000Z' };
const expected = { ...candidate, now: Date.parse('2025-01-02T00:00:00.000Z') };
// Synthetic test records only: these do not represent any actual phone or reviewer.
function complete() {
  const record = makeRecord(candidate);
  for (const key of Object.keys(record.reviewer)) record.reviewer[key] = true;
  for (const row of Object.values(record.results)) { row.state = 'PASS'; row.note = 'Synthetic fixture result for unit tests.'; }
  return record;
}
test('a freshly verified APK creates no manually passed rows', () => {
  const record = makeRecord(candidate);
  assert.equal(record.schema, SCHEMA);
  assert.equal(Object.keys(record.results).length, 32);
  assert.ok(Object.values(record.results).every(row => row.state === 'NOT_RUN'));
  assert.equal(Object.values(record.reviewer).some(Boolean), false);
  assert.ok(validateRecord(record, expected).length >= 33);
});
test('complete synthetic record accepted only for matching commit and APK', () => {
  const record = complete();
  assert.deepEqual(validateRecord(record, expected), []);
  assert.match(validateRecord(record, { ...expected, commit: 'c'.repeat(40) }).join(' '), /commit differs/);
  assert.match(validateRecord(record, { ...expected, apkSha256: 'c'.repeat(64) }).join(' '), /digest differs/);
  assert.match(validateRecord(record, { ...expected, version: '1.0.1' }).join(' '), /version differs/);
});
test('failed, blocked, unrun and unobserved tests cannot pass', () => {
  for (const state of ['FAIL', 'BLOCKED', 'NOT_RUN', 'N/A']) {
    const record = complete();
    record.results['01'].state = state;
    assert.match(validateRecord(record, expected).join(' '), /Row 01/);
  }
  const record = complete();
  record.results['06'].note = '';
  assert.match(validateRecord(record, expected).join(' '), /Row 06/);
});
test('optional disabled features require explicit N/A with fallback and coherent dependencies', () => {
  const record = complete();
  record.features.lockedVoice = false;
  assert.match(validateRecord(record, expected).join(' '), /Locked calls require/);
  record.features.lockedCalls = false;
  record.features.web = false;
  for (const [id, group] of CASES) {
    if (group && group.split('+').some(key => !record.features[key])) {
      record.results[id] = { state: 'N/A', note: 'Synthetic disabled feature fallback observed.' };
    }
  }
  assert.deepEqual(validateRecord(record, expected), []);
  record.results['28'].state = 'BLOCKED';
  assert.match(validateRecord(record, expected).join(' '), /Row 28/);
});
test('reject malformed metadata, future date, missing or extra rows, and incomplete attestations', () => {
  assert.throws(() => makeRecord({ ...candidate, api: -1 }));
  assert.throws(() => makeRecord({ ...candidate, commit: 'not-a-hash' }));
  for (const modify of [
    r => { r.candidate.verifiedAt = '2027-01-01T00:00:00Z'; },
    r => { delete r.results['20']; },
    r => { delete r.results['29']; },
    r => { r.results['31'].state = 'NOT_RUN'; },
    r => { r.results.fake = { state: 'PASS', note: 'Synthetic extra.' }; },
    r => { r.reviewer.fixtureOnly = false; },
    r => { r.schema = 'unknown'; },
    r => { r.features.push = 'true'; }
  ]) {
    const r = complete();
    modify(r);
    assert.notDeepEqual(validateRecord(r, expected), []);
  }
});
test('record save is exclusive and does not overwrite prior observations', t => {
  const dir = mkdtempSync(join(tmpdir(), 'buddy-acceptance-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const path = join(dir, 'local', 'evidence.json');
  const r = makeRecord(candidate);
  saveRecord(r, path);
  assert.deepEqual(JSON.parse(readFileSync(path, 'utf8')), r);
  assert.throws(() => saveRecord(complete(), path), /already exists/);
  assert.deepEqual(JSON.parse(readFileSync(path, 'utf8')), r);
});

test('APK-only preflight cannot create a physical acceptance record', () => {
  const verifier = fileURLToPath(new URL('./verify-android-device.mjs', import.meta.url));
  const result = spawnSync(process.execPath, [verifier, '--apk', 'fixture.apk', '--apk-only', '--record'], { encoding: 'utf8' });
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /actual installed-byte verification/);
});
