import test from 'node:test';
import assert from 'node:assert/strict';
import { contentRules, filenameRules, maxBlobBytes } from './secret-rules.mjs';
test('detects credential paths without excluding example contents', () => {
  assert.deepEqual(filenameRules('backend/.env.local'), ['credential-filename']);
  assert.deepEqual(filenameRules('mobile/signing.p8'), ['credential-filename']);
  assert.deepEqual(filenameRules('keys/my-service-account.json'), ['credential-filename']);
  assert.deepEqual(filenameRules('.env.example'), []);
  assert.deepEqual(filenameRules('docker/production.env.example'), []);
});
test('detects synthetic token signatures and does not return values', () => {
  const samples = [
    ['github-token', 'ghp_' + 'a'.repeat(36)],
    ['google-oauth-secret', 'GOCSPX-' + 'a'.repeat(28)],
    ['private-key', '-----BEGIN ' + 'PRIVATE KEY-----'],
    ['stripe-live-key', 'sk_live_' + 'a'.repeat(24)],
    ['model-api-key', 'sk-' + 'a'.repeat(40)],
    ['bearer-jwt', 'eyJ' + 'a'.repeat(20) + '.eyJ' + 'b'.repeat(20) + '.' + 'c'.repeat(40)]
  ];
  for (const [rule, value] of samples) assert.deepEqual(contentRules(Buffer.from(value)), [rule]);
  assert.deepEqual(contentRules(Buffer.from('JWT_SECRET=replace-me')), []);
});
test('fails closed when content cannot be screened', () => {
  assert.deepEqual(contentRules(Buffer.alloc(maxBlobBytes + 1)), ['unreviewed-oversize']);
  assert.deepEqual(contentRules(Buffer.from([0, 1])), ['unreviewed-binary']);
  assert.deepEqual(contentRules(Buffer.from([255])), ['unreviewed-non-utf8']);
});

import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync, unlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
test('history screen finds a removed credential on a non-default branch without exposing it', t => {
  const cwd = mkdtempSync(resolve(tmpdir(), 'buddy-history-'));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  const git = (...args) => execFileSync('git', args, { cwd, stdio: 'ignore' });
  git('init', '-b', 'main');
  git('config', 'user.name', 'Test');
  git('config', 'user.email', 'test@example.invalid');
  writeFileSync(resolve(cwd, 'README.md'), 'clean');
  git('add', '.'); git('commit', '-m', 'initial');
  git('checkout', '-b', 'test-branch');
  const synthetic = 'ghp_' + 'x'.repeat(36);
  writeFileSync(resolve(cwd, 'config.txt'), synthetic);
  git('add', '.'); git('commit', '-m', 'test fixture');
  unlinkSync(resolve(cwd, 'config.txt'));
  git('add', '.'); git('commit', '-m', 'remove fixture');
  git('checkout', 'main');
  const scanner = fileURLToPath(new URL('./audit-git-history.mjs', import.meta.url));
  const result = spawnSync(process.execPath, [scanner], { cwd, encoding: 'utf8' });
  assert.equal(result.status, 1);
  assert.match(result.stderr, /github-token/);
  assert.doesNotMatch(result.stderr + result.stdout, new RegExp(synthetic));
});
