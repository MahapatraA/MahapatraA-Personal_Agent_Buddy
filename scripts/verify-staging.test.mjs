import test from 'node:test';
import assert from 'node:assert/strict';
import { stagingOrigin, verifyStaging } from './verify-staging.mjs';
const owner = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const conversation = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const run = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
const config = { origin: 'https://stage.example.invalid', email: 'fixture@example.invalid', password: 'fixture-only' };
const json = (data, status = 200) => new Response(status === 204 ? null : JSON.stringify(data), { status, headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' } });
function mock({ failLive = false } = {}) {
  const calls = []; let revoked = false; let chatBody;
  const fetcher = async (url, init) => {
    const path = url.pathname, body = init.body && JSON.parse(init.body);
    calls.push({ path, method: init.method, body, headers: init.headers });
    assert.equal(init.redirect, 'error');
    if (path === '/api/health') return json({ status: 'ok' });
    if (path === '/api/health/ready') return json({ status: 'ready' });
    if (path === '/api/auth/me') return revoked || !init.headers.Authorization ? json({}, 401) : json({ user: { id: owner } });
    if (path === '/api/auth/login') return json({ user: { id: owner }, accessToken: 'access-fixture', refreshToken: 'refresh-fixture' });
    if (path === '/api/auth/refresh') return json({ accessToken: 'new-access', refreshToken: 'new-refresh' });
    if (path === '/api/auth/logout') { revoked = true; return json({ message: 'logged out' }); }
    if (path.endsWith('/status')) return json({ enabled: true, configured: true, connected: true });
    if (path === '/api/conversations' && init.method === 'GET') return json({ items: [] });
    if (path === '/api/conversations') return json({ id: conversation }, 201);
    if (path === '/api/chat') {
      if (failLive) return json({}, 502);
      const replayed = Boolean(chatBody); if (replayed) assert.deepEqual(body, chatBody);
      chatBody = body;
      return json({ run: { id: run, status: 'completed' }, message: { role: 'assistant', content: 'fixture' }, replayed });
    }
    if (path.endsWith('/messages') && path.includes('/conversations/')) return json({ items: [{ role: 'user' }, { role: 'assistant' }] });
    if (path === '/api/conversations/' + conversation) return json(null, 204);
    if (path === '/api/integrations/google/messages') return json({ items: [{ id: 'fixture123', subject: 'Buddy-M26-Fixture' }] });
    if (path === '/api/integrations/google/messages/fixture123') return json({ subject: 'Buddy-M26-Fixture', text: 'Buddy-M26-Fixture' });
    if (path === '/api/integrations/calendar/events') return json({ items: [{ title: 'Buddy-M26-Fixture', start: '2026-12-24T10:00:00Z', end: '2026-12-24T10:30:00Z' }] });
    if (path === '/api/job-discovery/search') return json({ sources: [{ status: 'available' }], items: [{}], notification: 'not_requested' });
    throw Error('unexpected route');
  };
  return { fetcher, calls };
}
test('requires HTTPS or an explicit loopback-only development target', () => {
  assert.throws(() => stagingOrigin('http://stage.example.invalid', true));
  assert.throws(() => stagingOrigin('http://127.0.0.1:3000'));
  assert.throws(() => stagingOrigin('https://user:password@stage.example.invalid'));
  assert.throws(() => stagingOrigin('https://stage.example.invalid/api'));
  assert.equal(stagingOrigin('http://127.0.0.1:3000', true), 'http://127.0.0.1:3000');
});
test('default smoke performs no provider reads, paid calls or destructive actions', async () => {
  const m = mock(); const result = await verifyStaging(config, m.fetcher);
  assert.equal(result.capabilities.gmailConnected, true);
  assert.ok(result.pending.includes('live chat'));
  assert.ok(m.calls.filter(c => c.method === 'POST').every(c => ['/api/auth/login','/api/auth/refresh','/api/auth/logout'].includes(c.path)));
  assert.equal(m.calls.at(-1).path, '/api/auth/me');
  assert.ok(!JSON.stringify(result).includes('fixture-only'));
});
test('opt-in checks read fixtures, reuse chat request ID, disable actions and push, and clean up', async () => {
  const m = mock(); const result = await verifyStaging({ ...config, live: { gmail: true, calendar: true, chat: true, jobs: true }, jobQuery: 'fixture' }, m.fetcher);
  assert.ok(result.passed.includes('live Gmail fixture read'));
  assert.ok(result.passed.includes('live model, idempotent replay, persisted history'));
  const chat = m.calls.find(c => c.path === '/api/chat');
  assert.equal(chat.body.allowActions, false); assert.equal(chat.body.useMemory, false);
  assert.equal(m.calls.find(c => c.path === '/api/job-discovery/search').body.notify, false);
  assert.ok(m.calls.some(c => c.path === '/api/conversations/' + conversation && c.method === 'DELETE'));
});
test('failed provider call still cleans the fixture conversation and revokes the session', async () => {
  const m = mock({ failLive: true });
  await assert.rejects(verifyStaging({ ...config, live: { chat: true } }, m.fetcher), /live chat: unexpected HTTP status/);
  assert.ok(m.calls.some(c => c.method === 'DELETE'));
  assert.equal(m.calls.at(-1).path, '/api/auth/me');
});

test('local agent smoke tests consent, exact replay, provenance, title and rejection without scheduling', async () => {
  const m = mock(), calls = [], history = [], approvals = [];
  const approvalId = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd';
  const fetcher = async (url, init) => {
    const path = url.pathname, body = init.body && JSON.parse(init.body);
    calls.push({ path, method: init.method, body });
    if (path === '/api/chat') {
      const replayed = history.some(h => h.requestId === body.requestId);
      const id = body.allowActions ? run : owner;
      if (!replayed) {
        history.push({ requestId: body.requestId, role: 'user' }, { role: 'assistant', localCommand: 'reminder' });
        if (body.allowActions) approvals.push({ id: approvalId, runId: id, kind: 'schedule_reminder', status: 'pending',
          fingerprint: 'a'.repeat(64), payload: { kind: 'schedule_reminder', scheduledAt: new Date(Date.now() + 1800000).toISOString() } });
      }
      return json({ run: { id, status: 'completed', localCommand: 'reminder', providerCalls: 0, inputTokens: 0, outputTokens: 0 }, message: { role: 'assistant' }, replayed });
    }
    if (path === '/api/approvals') return json({ items: approvals });
    if (path.endsWith('/reject')) {
      assert.equal(body.fingerprint, 'a'.repeat(64)); assert.equal(body.consent, true);
      approvals[0].status = 'rejected'; return json(approvals[0]);
    }
    if (path === '/api/conversations/' + conversation && init.method === 'GET') return json({ title: 'Remind me in 30 minutes' });
    if (path.endsWith('/messages') && path.includes('/conversations/')) return json({ items: history });
    return m.fetcher(url, init);
  };
  const result = await verifyStaging({ ...config, live: { localAgent: true } }, fetcher);
  assert.ok(result.passed.includes('local agent, zero provider use, title, action consent, replay and rejection'));
  assert.equal(approvals[0].status, 'rejected');
  assert.ok(!calls.some(c => c.path.endsWith('/approve') || c.path === '/api/jobs' && c.method === 'POST'));
  assert.equal(calls.filter(c => c.path === '/api/chat').length, 3);
  assert.ok(calls.some(c => c.method === 'DELETE'));
});
