// Run only against a disposable Compose stack; creates a synthetic account and job.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { verifyStaging } from './verify-staging.mjs';

const origin = new URL(process.env.BUDDY_SMOKE_ORIGIN ?? 'http://127.0.0.1:3000');
assert.equal(origin.protocol, 'http:');
assert.equal(origin.hostname, '127.0.0.1');
let bearer;
async function call(path, status, method = 'GET', body) {
  const response = await fetch(new URL(path, origin), {
    method, headers: { ...(bearer ? { Authorization: 'Bearer ' + bearer } : {}),
      ...(body ? { 'Content-Type': 'application/json' } : {}) },
    ...(body ? { body: JSON.stringify(body) } : {}), signal: AbortSignal.timeout(5000)
  });
  assert.equal(response.status, status, path);
  return response.json();
}
assert.equal((await call('/api/health', 200)).status, 'ok');
assert.equal((await call('/api/health/ready', 200)).status, 'ready');
const fixture = { email: 'compose-' + randomUUID() + '@example.org', password: 'FixturePassword123!' };
const account = await call('/api/auth/register', 201, 'POST', fixture);
bearer = account.accessToken;
assert.equal((await call('/api/auth/me', 200)).user.id, account.user.id);
const job = await call('/api/jobs', 202, 'POST', { requestId: randomUUID(), consent: true, scheduledAt: new Date(Date.now() + 12000).toISOString() });
assert.equal(job.status, 'queued');
let finished = false;
for (let i = 0; i < 40; i++) {
  const current = await call('/api/jobs/' + job.id, 200);
  // No FCM credentials in CI: processing exactly once must fail without sending anything.
  if (current.status === 'failed') { assert.equal(current.attempts, 1); assert.equal(current.errorCode, 'failed'); finished = true; break; }
  await delay(1000);
}
assert.ok(finished, 'worker did not process the synthetic reminder');
await call('/api/auth/logout', 200, 'POST', { refreshToken: account.refreshToken });
const staging = await verifyStaging({ origin: origin.origin, ...fixture, allowLoopback: true, live: { localAgent: true } });
assert.ok(staging.passed.includes('session logout and revocation'));
assert.ok(staging.passed.includes('local agent, zero provider use, title, action consent, replay and rejection'));
console.log('Compose API, database, authentication, Redis worker and staging verifier smoke passed.');
