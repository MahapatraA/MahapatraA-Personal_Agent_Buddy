// Opt-in smoke against a disposable Buddy deployment and dedicated fixture account.
// Never prints credentials, response data, URLs, provider content or model output.
import { randomUUID } from 'node:crypto';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const marker = 'Buddy-M26-Fixture';
const check = (condition, label) => { if (!condition) throw new Error(label); };
const nonempty = value => typeof value === 'string' && value.length > 0;
const uuid = value => typeof value === 'string' && /^[0-9a-f-]{36}$/i.test(value);
export function stagingOrigin(raw, allowLoopback = false) {
  let url;
  try { url = new URL(raw); } catch { throw new Error('Configure a valid staging origin.'); }
  check(!url.username && !url.password && !url.search && !url.hash && url.pathname === '/', 'Use an origin without credentials, path, query or fragment.');
  check(url.protocol === 'https:' || (allowLoopback && url.protocol === 'http:' && url.hostname === '127.0.0.1'), 'HTTPS is required; HTTP is allowed only for explicitly requested local loopback smoke.');
  return url.origin;
}
async function boundedJson(response) {
  const reader = response.body?.getReader();
  check(reader, 'Expected JSON response.');
  const decoder = new TextDecoder(); let size = 0, text = '';
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      check(size <= 1_000_000, 'Response exceeds smoke size limit.');
      text += decoder.decode(value, { stream: true });
    }
    try { return JSON.parse(text + decoder.decode()); } catch { throw new Error('Invalid JSON response.'); }
  } finally { await reader.cancel().catch(() => {}); reader.releaseLock(); }
}

export async function verifyStaging({ origin, email, password, allowLoopback = false, live = {}, jobQuery }, fetcher = fetch) {
  const base = stagingOrigin(origin, allowLoopback);
  check(process.env.NODE_TLS_REJECT_UNAUTHORIZED !== '0', 'Refusing disabled TLS verification.');
  check(nonempty(email) && nonempty(password), 'Dedicated fixture account credentials required.');
  if (live.jobs) check(nonempty(jobQuery) && jobQuery.length <= 100, 'Specify a matching public-job fixture query.');
  let access, refresh, conversation, error, cleanupFailed = false;
  const passed = [], capabilities = {};
  async function call(label, path, status, { method = 'GET', body, auth = true, timeout = 15000 } = {}) {
    let response;
    try {
      response = await fetcher(new URL(path, base), {
        method, redirect: 'error', signal: AbortSignal.timeout(timeout),
        headers: { Accept: 'application/json', ...(auth && access ? { Authorization: 'Bearer ' + access } : {}), ...(body ? { 'Content-Type': 'application/json' } : {}) },
        ...(body ? { body: JSON.stringify(body) } : {})
      });
    } catch { throw new Error(label + ': network/TLS/redirect failure.'); }
    if (response.status !== status || !response.headers.get('cache-control')?.includes('no-store')) {
      await response.body?.cancel().catch(() => {});
      throw new Error(label + ': unexpected HTTP status or cache policy.');
    }
    if (status === 204 || status === 401) { await response.body?.cancel().catch(() => {}); return null; }
    if (!response.headers.get('content-type')?.includes('application/json')) {
      await response.body?.cancel().catch(() => {}); throw new Error(label + ': expected JSON.');
    }
    try { return await boundedJson(response); } catch { throw new Error(label + ': invalid or oversized JSON.'); }
  }
  try {
    check((await call('health', '/api/health', 200, { auth: false })).status === 'ok', 'Health not OK.');
    check((await call('readiness', '/api/health/ready', 200, { auth: false })).status === 'ready', 'Database not ready.');
    await call('anonymous access', '/api/auth/me', 401, { auth: false });
    passed.push('health, readiness, unauthenticated rejection');

    const session = await call('login', '/api/auth/login', 200, { method: 'POST', body: { email, password }, auth: false });
    refresh = session?.refreshToken;
    access = session?.accessToken;
    check(nonempty(access) && nonempty(refresh) && uuid(session?.user?.id), 'Invalid session response.');
    const owner = session.user.id;
    check((await call('authenticated profile', '/api/auth/me', 200)).user?.id === owner, 'Profile owner mismatch.');
    check(Array.isArray((await call('conversation list', '/api/conversations?limit=1', 200)).items), 'Conversation list invalid.');
    passed.push('login, owner identity, conversation list');

    for (const [name, path, field] of [
      ['gmail', '/api/integrations/google/status', 'configured'],
      ['calendar', '/api/integrations/calendar/status', 'configured'],
      ['emailAnalysis', '/api/integrations/google/intelligence/status', 'enabled'],
      ['push', '/api/notifications/status', 'enabled'],
      ['jobs', '/api/jobs/status', 'enabled'],
      ['discovery', '/api/job-discovery/status', 'configured']
    ]) {
      const state = await call(name + ' status', path, 200);
      check(typeof state[field] === 'boolean', name + ': invalid capability status.');
      capabilities[name] = state[field];
      if (name === 'gmail' || name === 'calendar') {
        check(typeof state.connected === 'boolean', name + ': invalid connection status.');
        capabilities[name + 'Connected'] = state.connected;
      }
    }
    passed.push('integration capability endpoints (not live provider calls)');

    const tokens = await call('refresh', '/api/auth/refresh', 200, { method: 'POST', auth: false, body: { refreshToken: refresh } });
    const previous = refresh;
    if (nonempty(tokens?.refreshToken)) refresh = tokens.refreshToken;
    check(nonempty(tokens?.accessToken) && nonempty(tokens?.refreshToken) && refresh !== previous, 'Refresh did not rotate.');
    access = tokens.accessToken;
    check((await call('refreshed profile', '/api/auth/me', 200)).user?.id === owner, 'Refreshed profile owner mismatch.');
    passed.push('session refresh and rotation');

    if (live.localAgent) {
      check(capabilities.jobs, 'Enable background scheduling before the local agent smoke.');
      const created = await call('create local agent fixture', '/api/conversations', 201, { method: 'POST', body: {} });
      check(uuid(created.id), 'Invalid local agent conversation identifier.');
      conversation = created.id;
      const message = 'Remind me in 30 minutes';
      const input = { conversationId: conversation, requestId: randomUUID(), message, useMemory: false, allowActions: false };
      const local = async (label, body) => {
        const result = await call(label, '/api/chat', 200, { method: 'POST', body });
        check(uuid(result.run?.id) && result.run.status === 'completed' && result.run.localCommand === 'reminder' &&
          result.run.providerCalls === 0 && result.run.inputTokens === 0 && result.run.outputTokens === 0 &&
          result.message?.role === 'assistant', label + ': expected a completed zero-provider local reminder.');
        return result;
      };
      const declined = await local('local reminder with actions off', input);
      const approvals = async () => {
        const result = await call('fixture approvals', '/api/approvals', 200);
        check(Array.isArray(result.items), 'Invalid approvals list.');
        return result.items;
      };
      check(!(await approvals()).some(a => a.runId === declined.run.id), 'Action proposed without consent.');
      const proposalInput = { ...input, requestId: randomUUID(), allowActions: true };
      const proposed = await local('local reminder proposal', proposalInput);
      const replay = await local('local proposal replay', proposalInput);
      check(replay.replayed === true && replay.run.id === proposed.run.id, 'Local proposal replay failed.');
      const matches = (await approvals()).filter(a => a.runId === proposed.run.id);
      const approval = matches[0];
      check(matches.length === 1 && uuid(approval.id) && approval.kind === 'schedule_reminder' && approval.status === 'pending' &&
        /^[a-f0-9]{64}$/.test(approval.fingerprint) && approval.payload?.kind === 'schedule_reminder' &&
        Date.parse(approval.payload.scheduledAt) > Date.now(), 'Expected exactly one pending future reminder.');
      const rejected = await call('reject fixture reminder', '/api/approvals/' + approval.id + '/reject', 200, {
        method: 'POST', body: { fingerprint: approval.fingerprint, consent: true }
      });
      check(rejected.status === 'rejected' && !rejected.resultId, 'Fixture reminder was not safely rejected.');
      const title = await call('automatic title', '/api/conversations/' + conversation, 200);
      check(title.title === message, 'Automatic conversation title mismatch.');
      const history = await call('local command history', '/api/conversations/' + conversation + '/messages', 200);
      check(Array.isArray(history.items) && history.items.length === 4 &&
        history.items.every((m, i) => m.role === (i % 2 ? 'assistant' : 'user') && (i % 2 ? m.localCommand === 'reminder' : !m.localCommand)),
        'Local command history or provenance mismatch.');
      await call('delete local agent fixture', '/api/conversations/' + conversation, 204, { method: 'DELETE' });
      conversation = undefined;
      passed.push('local agent, zero provider use, title, action consent, replay and rejection');
    }

    if (live.gmail) {
      check(capabilities.gmailConnected, 'Gmail fixture account must be connected.');
      const page = await call('Gmail read-only fixture search', '/api/integrations/google/messages?q=' + encodeURIComponent('subject:"' + marker + '"'), 200, { timeout: 25000 });
      const item = Array.isArray(page.items) && page.items.find(i => i.subject === marker);
      check(item && typeof item.id === 'string' && /^[A-Za-z0-9_-]{1,128}$/.test(item.id), 'Gmail fixture not found.');
      const message = await call('Gmail read-only fixture detail', '/api/integrations/google/messages/' + item.id, 200, { timeout: 25000 });
      check(message.subject === marker && typeof message.text === 'string' && message.text.includes(marker), 'Gmail fixture content mismatch.');
      passed.push('live Gmail fixture read');
    }
    if (live.calendar) {
      check(capabilities.calendarConnected, 'Calendar fixture account must be connected.');
      const from = new Date(), to = new Date(from.getTime() + 7 * 86400000);
      const query = new URLSearchParams({ from: from.toISOString(), to: to.toISOString() });
      const page = await call('Calendar read-only fixture', '/api/integrations/calendar/events?' + query, 200, { timeout: 25000 });
      check(Array.isArray(page.items) && page.items.some(i => i.title === marker && Date.parse(i.end) > Date.parse(i.start)), 'Calendar fixture not found.');
      passed.push('live Calendar fixture read');
    }
    if (live.chat) {
      const created = await call('create fixture conversation', '/api/conversations', 201, { method: 'POST', body: { title: marker } });
      check(uuid(created.id), 'Invalid conversation identifier.');
      conversation = created.id;
      const body = { conversationId: conversation, requestId: randomUUID(), message: 'Reply briefly to this synthetic integration test.', useMemory: false, allowActions: false };
      const result = await call('live chat', '/api/chat', 200, { method: 'POST', body, timeout: 90000 });
      check(uuid(result.run?.id) && result.run.status === 'completed' && result.message?.role === 'assistant' && nonempty(result.message.content), 'Live chat did not complete.');
      const replay = await call('chat replay', '/api/chat', 200, { method: 'POST', body });
      check(replay.replayed === true && replay.run?.id === result.run.id, 'Chat idempotency failed.');
      const history = await call('fixture history', '/api/conversations/' + conversation + '/messages', 200);
      check(Array.isArray(history.items) && history.items.length === 2 && history.items[0].role === 'user' && history.items[1].role === 'assistant', 'Fixture history invalid.');
      passed.push('live model, idempotent replay, persisted history');
    }
    if (live.jobs) {
      check(capabilities.discovery, 'Configure approved public job boards first.');
      const result = await call('live public job search', '/api/job-discovery/search', 200, { method: 'POST', body: { query: jobQuery, location: '', notify: false, consent: true }, timeout: 30000 });
      check(Array.isArray(result.sources) && result.sources.length > 0 && result.sources.every(s => s.status === 'available'), 'A configured job source is partial or unavailable.');
      check(Array.isArray(result.items) && result.items.length > 0 && result.notification === 'not_requested', 'No matching fixture listing or unexpected notification state.');
      passed.push('live public job feed (no push or submission)');
    }
  } catch (failure) { error = failure; }
  finally {
    if (conversation) {
      try { await call('delete fixture conversation', '/api/conversations/' + conversation, 204, { method: 'DELETE' }); } catch { cleanupFailed = true; }
    }
    if (nonempty(refresh)) {
      try {
        await call('logout fixture session', '/api/auth/logout', 200, { method: 'POST', auth: false, body: { refreshToken: refresh } });
        if (nonempty(access)) await call('revoked access', '/api/auth/me', 401);
        passed.push('session logout and revocation');
      } catch { cleanupFailed = true; }
    }
  }
  if (cleanupFailed) throw new Error('Fixture cleanup or logout could not be confirmed; review staging privately.');
  if (error) throw error;
  return { passed, capabilities, pending: ['native device, OAuth consent/revocation, email analysis consent, FCM device delivery, worker scheduling', ...(!live.localAgent ? ['local agent approval smoke'] : []), ...['gmail','calendar','chat','jobs'].filter(name => !live[name]).map(name => 'live ' + name)] };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const flags = process.argv.slice(2);
    check(flags.every(f => ['--live-gmail','--live-calendar','--live-chat','--live-jobs','--local-agent'].includes(f)), 'Unknown smoke flag.');
    check(process.env.BUDDY_STAGING_ACK === 'disposable-test-account', 'Set BUDDY_STAGING_ACK=disposable-test-account after verifying the staging target.');
    const live = { ...Object.fromEntries(['gmail','calendar','chat','jobs'].map(name => [name, flags.includes('--live-' + name)])), localAgent: flags.includes('--local-agent') };
    const result = await verifyStaging({ origin: process.env.BUDDY_STAGING_ORIGIN, email: process.env.BUDDY_STAGING_EMAIL, password: process.env.BUDDY_STAGING_PASSWORD,
      allowLoopback: process.env.BUDDY_STAGING_ALLOW_LOOPBACK === '1', live, jobQuery: process.env.BUDDY_STAGING_JOB_QUERY });
    console.log(JSON.stringify(result, null, 2));
  } catch (error) {
    console.error('Staging smoke failed; no response data printed. ' + (error instanceof Error ? error.message : 'Unexpected failure.'));
    process.exitCode = 1;
  }
}
