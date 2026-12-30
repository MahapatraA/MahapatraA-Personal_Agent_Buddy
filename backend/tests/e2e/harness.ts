import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { inArray } from 'drizzle-orm';
import { vi } from 'vitest';
import { BuddyApi, type TokenStore } from '../../../mobile/src/api';
import { createApp } from '../../src/app';
import { ChatService } from '../../src/services/chat.service';
import { OpenAICompatibleProvider } from '../../src/ai/providers/openai-compatible';
import { getDatabase } from '../../src/db/client';
import { users } from '../../src/db/schema';
import { GoogleClient } from '../../src/integrations/google/client';
import { GoogleService } from '../../src/integrations/google/service';
import { GMAIL_SCOPE } from '../../src/integrations/google/config';
import { CalendarClient } from '../../src/integrations/calendar/client';
import { CalendarService } from '../../src/integrations/calendar/service';
import { CALENDAR_SCOPE } from '../../src/integrations/calendar/config';
import { EmailIntelligenceService } from '../../src/integrations/email-intelligence/service';
import { NotificationService } from '../../src/integrations/notifications/service';
import { FcmClient } from '../../src/integrations/notifications/fcm';
import { DiscoveryService } from '../../src/discovery/service';
import { JobSourceClient, type Source } from '../../src/discovery/source';

const json = (value: unknown, status = 200) => new Response(JSON.stringify(value), { status, headers: { 'Content-Type': 'application/json' } });
const urlOf = (input: string | URL | Request) => new URL(input instanceof Request ? input.url : String(input));
export const source: Source = { provider: 'greenhouse', board: 'example', company: 'Example' };
export const savedFact = { title: 'Hiking preference', content: 'Synthetic preference: forest trails' };
export const mail = { id: 'm1', subject: 'Team update', text: 'Synthetic meeting notes' };
const googleCfg = { clientId: 'fixture-gmail', clientSecret: 'fixture-secret', redirectUri: 'https://buddy.example/api/integrations/google/callback', key: Buffer.alloc(32, 7) };
const calendarCfg = { clientId: 'fixture-calendar', clientSecret: 'fixture-secret', redirectUri: 'https://buddy.example/api/integrations/calendar/callback', key: Buffer.alloc(32, 8) };
const fcmCfg = { projectId: 'buddy-fixture', clientEmail: 'fixture@example.org', privateKey: 'fixture-only', tokenKey: Buffer.alloc(32, 9) };
const aiCfg = { baseUrl: 'https://llm.example/v1', apiKey: 'fixture-only', model: 'fixture-model' };
export const event = { id: 'event1', summary: 'Synthetic planning', start: { dateTime: '2031-01-02T08:00:00Z' }, end: { dateTime: '2031-01-02T09:00:00Z' } };
const posting = (id: number) => ({ id, internal_job_id: id, title: 'Backend Engineer', location: { name: 'Remote' },
  absolute_url: 'https://job-boards.greenhouse.io/example/jobs/' + id + '?tracking=ignored' });

export async function createHarness() {
  const emails: string[] = [];
  const wire = { chat: [] as Array<{ messages: Array<{ role: string; content: string }>; tools?: Array<{ function: { name: string } }> }>,
    emailCalls: 0, pushes: [] as unknown[], providerRequests: [] as string[], boardIds: [1], reminderAt: '', alarmState: 'timed' as 'timed' | 'cancelled' | 'unavailable' };
  const providerFetch = vi.fn<typeof fetch>(async (input, init) => {
    const url = urlOf(input), method = init?.method ?? 'GET';
    wire.providerRequests.push(method + ' ' + url.origin + url.pathname);
    if (url.pathname === '/v1/chat/completions' && url.hostname === 'llm.example' && method === 'POST') {
      const value = JSON.parse(String(init?.body)) as typeof wire.chat[number];
      wire.chat.push(value);
      const prompt = value.messages.at(-1)?.content;
      if (prompt === 'Fixture provider failure') return json({ error: 'private fixture' }, 503);
      const tool = prompt === 'Save hiking preference' ? { name: 'memory_store', args: savedFact }
        : prompt === 'Schedule fixture reminder' ? { name: 'schedule_reminder', args: { scheduledAt: wire.reminderAt } } : null;
      if (tool) return json({ choices: [{ finish_reason: 'tool_calls', message: { content: null,
        tool_calls: [{ id: 'fixture-call', type: 'function', function: { name: tool.name, arguments: JSON.stringify(tool.args) } }] } }], usage: { prompt_tokens: 4, completion_tokens: 3 } });
      return json({ choices: [{ finish_reason: 'stop', message: { content: 'Fixture answer' } }], usage: { prompt_tokens: 4, completion_tokens: 3 } });
    }
    if (url.hostname === 'email-llm.example' && url.pathname === '/v1/chat/completions' && method === 'POST') {
      wire.emailCalls++;
      return json({ choices: [{ finish_reason: 'stop', message: { content: JSON.stringify({ category: 'work', importance: 'normal',
        responseNeeded: 'uncertain', summary: 'Team notes', reason: 'Synthetic excerpt' }) } }] });
    }
    if (url.hostname === 'oauth2.googleapis.com' && url.pathname === '/token' && method === 'POST') {
      const fields = new URLSearchParams(String(init?.body));
      const calendar = fields.get('client_id') === calendarCfg.clientId;
      const scope = calendar ? CALENDAR_SCOPE : GMAIL_SCOPE;
      return json({ access_token: calendar ? 'calendar-access' : 'gmail-access', refresh_token: calendar ? 'calendar-refresh' : 'gmail-refresh',
        token_type: 'Bearer', scope });
    }
    if (url.hostname === 'oauth2.googleapis.com' && url.pathname === '/revoke' && method === 'POST') return json({});
    if (url.hostname === 'gmail.googleapis.com' && method === 'GET') {
      if (url.pathname.endsWith('/profile')) return json({ emailAddress: 'fixture-mail@example.org' });
      if (url.pathname.endsWith('/messages')) return json({ messages: [{ id: mail.id }] });
      if (url.pathname.endsWith('/messages/' + mail.id)) return json({ id: mail.id, snippet: mail.text, payload: {
        mimeType: 'text/plain', headers: [{ name: 'From', value: 'fixture@example.org' }, { name: 'Subject', value: mail.subject },
          { name: 'Date', value: 'Thu, 02 Jan 2031 08:00:00 GMT' }], body: { data: Buffer.from(mail.text).toString('base64url') } } });
    }
    if (url.hostname === 'www.googleapis.com' && url.pathname === '/calendar/v3/calendars/primary/events' && method === 'GET') {
      return json({ items: [event] });
    }
    if (url.hostname === 'www.googleapis.com' && url.pathname === '/calendar/v3/calendars/primary/events/' + event.id && method === 'GET') {
      return wire.alarmState === 'unavailable' ? json({error:'fixture unavailable'},503) :
        wire.alarmState === 'cancelled' ? json({id:event.id,status:'cancelled'}) :
        json({id:event.id,status:'confirmed',start:{dateTime:'2031-01-02T10:00:00Z'}});
    }
    if (url.hostname === 'fcm.googleapis.com' && url.pathname === '/v1/projects/buddy-fixture/messages:send' && method === 'POST') {
      wire.pushes.push(JSON.parse(String(init?.body))); return json({ name: 'projects/buddy-fixture/messages/fixture' });
    }
    if (url.hostname === 'boards-api.greenhouse.io' && url.pathname === '/v1/boards/example/jobs' && method === 'GET') {
      return json({ jobs: wire.boardIds.map(posting), meta: { total: wire.boardIds.length } });
    }
    throw Error('Unexpected synthetic provider endpoint');
  });
  const google = new GoogleService(getDatabase, () => googleCfg, cfg => new GoogleClient(cfg, providerFetch), () => true);
  const calendar = new CalendarService(getDatabase, () => calendarCfg, cfg => new CalendarClient(cfg, providerFetch), () => true);
  const emailConfig = { ...aiCfg, baseUrl: 'https://email-llm.example/v1', consentKey: Buffer.alloc(32, 10) };
  const intelligence = new EmailIntelligenceService(google, undefined, () => emailConfig, cfg => new OpenAICompatibleProvider(cfg, providerFetch));
  const notifications = new NotificationService(undefined, () => fcmCfg, cfg => new FcmClient(cfg, async () => 'fixture-access', providerFetch));
  const board = new JobSourceClient(providerFetch);
  const discovery = new DiscoveryService(undefined, board, notifications, () => [source]);
  const app = createApp(new ChatService(() => new OpenAICompatibleProvider(aiCfg, providerFetch)), google, intelligence, notifications, calendar, discovery);
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address();
  if (!address || typeof address === 'string') throw Error('Unable to bind test app');
  const base = 'http://127.0.0.1:' + address.port;

  function client(store?: TokenStore) {
    let refresh: string | null = null, authorization = '';
    const storage = store ?? { read: async () => refresh, write: async value => { refresh = value; }, clear: async () => { refresh = null; } };
    const transport: typeof fetch = (input, init) => {
      const header = new Headers(init?.headers).get('Authorization');
      if (header) authorization = header;
      return fetch(input, init);
    };
    const api = new BuddyApi(base, storage, vi.fn(), transport);
    return { api, storage, authorization: () => authorization };
  }
  async function account() {
    const email = 'e2e-' + randomUUID() + '@example.org';
    emails.push(email);
    const c = client(), user = await c.api.signIn(email, 'FixturePassword123!', true);
    await c.api.me(); // capture the issued bearer for raw HTTP assertions
    return { ...c, user };
  }
  async function browserProof(authUrl: string, kind: 'google' | 'calendar') {
    const state = new URL(authUrl).searchParams.get('state');
    if (!state) throw Error('Missing OAuth state');
    const response = await fetch(base + '/api/integrations/' + kind + '/callback?' + new URLSearchParams({ state, code: 'fixture-code' }));
    if (response.status !== 200) throw Error('Fixture callback failed');
    return (await response.text()).trim().split('\n').at(-1)!;
  }
  async function close() {
    server.closeAllConnections();
    await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
    if (emails.length) await getDatabase().delete(users).where(inArray(users.email, emails));
  }
  return { base, account, client, browserProof, close, wire, providerFetch, google, calendar, notifications, board };
}
