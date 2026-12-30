import { randomUUID } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import express from 'express';
import request from 'supertest';
import { CalendarClient } from '../../src/integrations/calendar/client';
import { CalendarService } from '../../src/integrations/calendar/service';
import { CALENDAR_SCOPE, calendarConfig } from '../../src/integrations/calendar/config';
import { GMAIL_SCOPE, secret } from '../../src/integrations/google/config';
import { createCalendarRouter } from '../../src/routes/calendar.routes';
import { createBriefingsRouter } from '../../src/routes/briefings.routes';
import { BriefingService } from '../../src/briefings/service';
import { BriefingRepository } from '../../src/briefings/repository';
import { errorHandler } from '../../src/middleware/error.middleware';
import { signAccessToken } from '../../src/utils/jwt';
import type { BackgroundJob } from '../../src/jobs/repository';

const cfg = { clientId: 'calendar-client', clientSecret: 'secret', redirectUri: 'https://example.org/api/integrations/calendar/callback', key: Buffer.alloc(32, 19) };
const from = new Date('2031-01-02T08:00:00Z'), to = new Date('2031-01-03T08:00:00Z'), userId = randomUUID();
const responses = (value: unknown, status = 200) => new Response(JSON.stringify(value), { status });
const token = { access_token: 'access', refresh_token: 'refresh', token_type: 'Bearer', scope: CALENDAR_SCOPE };
const event = { id: 'e1', title: 'Meeting', start: '2031-01-02T09:00:00Z', end: '2031-01-02T10:00:00Z', allDay: false };
describe('Calendar read-only integration', () => {
  it('is disabled by default, rejects shared client/key and non-HTTPS production callback', () => {
    const env = { CALENDAR_CLIENT_ID: 'calendar', CALENDAR_CLIENT_SECRET: 'secret', CALENDAR_REDIRECT_URI: 'http://localhost:3000/api/integrations/calendar/callback', CALENDAR_TOKEN_KEY: 'a'.repeat(64) };
    expect(calendarConfig({})).toBeNull(); expect(calendarConfig(env)?.key.length).toBe(32);
    expect(() => calendarConfig({ ...env, GOOGLE_CLIENT_ID: 'calendar' })).toThrow();
    expect(() => calendarConfig({ ...env, GOOGLE_TOKEN_KEY: 'a'.repeat(64) })).toThrow();
    expect(() => calendarConfig({ ...env, NODE_ENV: 'production' })).toThrow();
    expect(() => calendarConfig({ ...env, CALENDAR_REDIRECT_URI: 'https://example.org/api/integrations/google/callback' })).toThrow();
  });
  it('requests PKCE and exact Calendar read-only scope; rejects broader or Gmail scope', async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValueOnce(responses(token)).mockResolvedValueOnce(responses({ ...token, scope: GMAIL_SCOPE })).mockResolvedValueOnce(responses({ ...token, scope: CALENDAR_SCOPE + ' ' + GMAIL_SCOPE }));
    const client = new CalendarClient(cfg, fetcher);
    const url = new URL(client.authorizationUrl(secret(), secret()));
    expect(url.searchParams.get('scope')).toBe(CALENDAR_SCOPE);
    expect(url.searchParams.get('include_granted_scopes')).toBe('false');
    expect(url.searchParams.get('code_challenge_method')).toBe('S256');
    expect(await client.exchange('code', 'verifier')).toEqual({ access: 'access', refresh: 'refresh' });
    await expect(client.exchange('code', 'verifier')).rejects.toMatchObject({ status: 409 });
    await expect(client.refresh('refresh')).rejects.toMatchObject({ status: 409 });
  });
  it('lists primary calendar only, expands recurrence, omits private fields, handles dates and pagination', async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(responses({ items: [
      { id: 'e1', summary: 'Meeting', start: { dateTime: event.start }, end: { dateTime: event.end }, description: 'secret detail', attendees: [{ email: 'secret' }] },
      { id: 'e2', summary: 'All day', start: { date: '2031-01-02' }, end: { date: '2031-01-03' } },
      { id: 'e3', status: 'cancelled' }], nextPageToken: 'next' }));
    const result = await new CalendarClient(cfg, fetcher).list('access', from, to, 'page token');
    expect(result).toEqual({ items: [event, { id: 'e2', title: 'All day', start: '2031-01-02', end: '2031-01-03', allDay: true }], nextPageToken: 'next' });
    const [url, init] = fetcher.mock.calls[0];
    const parsed = new URL(String(url));
    expect(parsed.pathname).toBe('/calendar/v3/calendars/primary/events');
    expect(parsed.searchParams.get('singleEvents')).toBe('true');
    expect(parsed.searchParams.get('orderBy')).toBe('startTime');
    expect(parsed.searchParams.get('pageToken')).toBe('page token');
    expect(parsed.searchParams.get('fields')).not.toContain('attendees');
    expect(init).toMatchObject({ method: 'GET', redirect: 'error', headers: { Authorization: 'Bearer access' } });
    await expect(new CalendarClient(cfg, fetcher).list('access', to, from)).rejects.toMatchObject({ status: 400 });
    expect(fetcher).toHaveBeenCalledOnce();
  });
  it('validates calendar responses and never returns provider error text', async () => {
    const client = new CalendarClient(cfg, vi.fn<typeof fetch>().mockResolvedValueOnce(responses({ items: [{ id: 'e1', start: { date: '2031-01-03' }, end: { date: '2031-01-02' } }] })).mockResolvedValueOnce(responses({ error: 'private-token' }, 403)));
    await expect(client.list('access', from, to)).rejects.toMatchObject({ status: 502 });
    await expect(client.list('access', from, to)).rejects.not.toThrow('private-token');
  });
  it('requires authenticated opt-in and server identity; callback proof only', async () => {
    const service = new CalendarService();
    const start = vi.spyOn(service, 'start').mockResolvedValue({ authorizationUrl: 'https://accounts.google.com/o/oauth2/v2/auth' });
    const callback = vi.spyOn(service, 'callback').mockResolvedValue(secret());
    const connectionId=randomUUID();
    const list = vi.spyOn(service, 'listBound').mockResolvedValue({ items: [event], nextPageToken: null,connectionId });
    const app = express(); app.use(express.json()); app.use('/calendar', createCalendarRouter(service)); app.use(errorHandler);
    const auth = 'Bearer ' + signAccessToken(userId, randomUUID());
    expect((await request(app).post('/calendar/start').send({ consent: true })).status).toBe(401);
    expect((await request(app).post('/calendar/start').set('Authorization', auth).send({ consent: false })).status).toBe(400);
    expect((await request(app).post('/calendar/start').set('Authorization', auth).send({ consent: true, userId: randomUUID() })).status).toBe(400);
    expect((await request(app).post('/calendar/start').set('Authorization', auth).send({ consent: true })).status).toBe(200);
    expect(start).toHaveBeenCalledWith(userId);
    expect((await request(app).get('/calendar/events').set('Authorization', auth).query({ from: from.toISOString(), to: to.toISOString(), calendarId: 'other' })).status).toBe(400);
    expect((await request(app).get('/calendar/events').set('Authorization', auth).query({ from: from.toISOString(), to: to.toISOString() })).body.items).toEqual([event]);
    expect(list.mock.calls[0].slice(0, 3)).toEqual([userId, from, to]);
    const changes=vi.spyOn(service,'alarmChanges').mockResolvedValue({connectionId,status:'available',items:[{id:'e1',state:'cancelled'}]});
    const alarmQuery={connectionId,eventIds:['e1'],consent:true};
    expect((await request(app).post('/calendar/events/alarm-status').send(alarmQuery)).status).toBe(401);
    expect((await request(app).post('/calendar/events/alarm-status').set('Authorization',auth).send({...alarmQuery,consent:false})).status).toBe(400);
    expect((await request(app).post('/calendar/events/alarm-status').set('Authorization',auth).send({...alarmQuery,eventIds:['e1','e1']})).status).toBe(400);
    expect((await request(app).post('/calendar/events/alarm-status').set('Authorization',auth).send(alarmQuery)).body.items).toEqual([{id:'e1',state:'cancelled'}]);
    expect(changes).toHaveBeenCalledExactlyOnceWith(userId,connectionId,['e1'],expect.any(AbortSignal));
    const reply = await request(app).get('/calendar/callback').query({ state: secret(), code: 'oauth-code' });
    expect(reply.headers['cache-control']).toBe('no-store'); expect(reply.text).not.toContain('oauth-code'); expect(callback).toHaveBeenCalledOnce();
  });
  it('requires authentication and exact explicit consent for manual event creation', async () => {
    const service = new CalendarService();
    const input = { title: 'Interview', date: '2031-01-02', time: '10:00', timezone: 'Asia/Kolkata', durationMinutes: 30, reminderMinutes: 15 };
    const preview = { title: input.title, start: '2031-01-02T04:30:00.000Z', end: '2031-01-02T05:00:00.000Z', timezone: input.timezone, reminderMinutes: 15, connectionId: randomUUID() };
    const review = vi.spyOn(service, 'previewManual').mockResolvedValue(preview);
    const create = vi.spyOn(service, 'createManual').mockResolvedValue({ id: 'a'.repeat(32) });
    const app = express(); app.use(express.json()); app.use('/calendar', createCalendarRouter(service)); app.use(errorHandler);
    const actor = randomUUID(), auth = 'Bearer ' + signAccessToken(actor, randomUUID()), requestId = randomUUID();
    const post = (path: string, data: unknown) => request(app).post('/calendar/events/' + path).set('Authorization', auth).send(data as object);
    expect((await request(app).post('/calendar/events/preview').send(input)).status).toBe(401);
    expect((await post('preview', { ...input, timezone: 'not-a-zone' })).status).toBe(400);
    expect((await post('preview', input)).body).toEqual(preview);
    expect(review).toHaveBeenCalledWith(actor, input);
    expect((await post('create', { requestId, event: preview, consent: false })).status).toBe(400);
    expect((await post('create', { requestId, event: { ...preview, attendees: ['x@example.org'] }, consent: true })).status).toBe(400);
    expect(create).not.toHaveBeenCalled();
    expect((await post('create', { requestId, event: preview, consent: true })).status).toBe(201);
    expect(create).toHaveBeenCalledExactlyOnceWith(actor, requestId, preview);
  });
  it('requires separate briefing source consent and handles calendar-only briefing without Gmail calls', async () => {
    const repo = new BriefingRepository(), settings = { enabled: true, time: '08:00', timezone: 'UTC', push: false, includeGmail: false, includeCalendar: true };
    const configure = vi.spyOn(repo, 'configure').mockResolvedValue({ ...settings, includeGmailDigest: false, nextRunAt: from });
    const google = { status: vi.fn() }, calendarStatus = { status: vi.fn().mockResolvedValue({ configured: true, connected: true }) };
    const app = express(); app.use(express.json()); app.use('/briefings', createBriefingsRouter(repo, () => true, google, calendarStatus)); app.use(errorHandler);
    const auth = 'Bearer ' + signAccessToken(userId, randomUUID());
    expect((await request(app).put('/briefings/settings').set('Authorization',auth).send({ ...settings, consent: false })).status).toBe(400);
    expect((await request(app).put('/briefings/settings').set('Authorization',auth).send({ ...settings, includeCalendar: false, consent: true })).status).toBe(400);
    expect((await request(app).put('/briefings/settings').set('Authorization',auth).send({ ...settings, consent: true })).status).toBe(200);
    expect(configure).toHaveBeenCalledWith(userId, settings);
    expect(google.status).not.toHaveBeenCalled();
    vi.spyOn(repo, 'active').mockResolvedValue({ day: '2031-01-02', revision: randomUUID(), push: false, includeGmail: false, includeGmailDigest: false, includeCalendar: true });
    const store = vi.spyOn(repo, 'store').mockResolvedValue(true), gmail = { search: vi.fn() }, notify = { sendUpdate: vi.fn() };
    const calendar = { list: vi.fn().mockResolvedValue({ items: [{ ...event, description: 'not saved' }], nextPageToken: 'next' }) };
    const job: BackgroundJob = { id: randomUUID(), userId, requestId: null, scheduleKey: 'test', kind: 'briefing', status: 'running', scheduledAt: from,
      nextAttemptAt: from, attempts: 1, maxAttempts: 1, leaseExpiresAt: new Date(from.getTime()+120000), errorCode: null, createdAt: from, finishedAt: null };
    expect(await new BriefingService(repo, gmail, notify, () => from, calendar).run(job)).toBe('completed');
    expect(gmail.search).not.toHaveBeenCalled();
    expect(calendar.list.mock.calls[0].slice(0,3)).toEqual([userId, from, new Date(+from+7*86400000)]);
    expect(store.mock.calls[0][2]).toEqual({ sourceStatus: 'not_requested', emails: [], truncated: false, calendarStatus: 'available', events: [event], calendarTruncated: true });
  });
  it('preserves Calendar data when Gmail fails and aborts when consent changes mid-run', async () => {
    const repo = new BriefingRepository();
    const settings = { day: '2031-01-02', revision: randomUUID(), push: false, includeGmail: true, includeGmailDigest: false, includeCalendar: true };
    const active = vi.spyOn(repo, 'active').mockResolvedValue(settings);
    const store = vi.spyOn(repo, 'store').mockResolvedValue(true);
    const gmail = { search: vi.fn().mockRejectedValue(new Error('Gmail unavailable')) };
    const calendar = { list: vi.fn().mockResolvedValue({ items: [event], nextPageToken: null }) };
    const notify = { sendUpdate: vi.fn() };
    const job: BackgroundJob = { id: randomUUID(), userId, requestId: null, scheduleKey: 'test', kind: 'briefing', status: 'running', scheduledAt: from,
      nextAttemptAt: from, attempts: 1, maxAttempts: 1, leaseExpiresAt: new Date(from.getTime()+120000), errorCode: null, createdAt: from, finishedAt: null };
    const service = new BriefingService(repo, gmail, notify, () => from, calendar);
    expect(await service.run(job)).toBe('completed');
    expect(store.mock.calls[0][2]).toEqual({ sourceStatus: 'unavailable', emails: [], truncated: false, calendarStatus: 'available', events: [event], calendarTruncated: false });
    store.mockClear(); calendar.list.mockClear();
    active.mockResolvedValueOnce(settings).mockResolvedValueOnce(null);
    expect(await service.run(job)).toBe('failed');
    expect(calendar.list).not.toHaveBeenCalled();
    expect(store).not.toHaveBeenCalled();
    expect(notify.sendUpdate).not.toHaveBeenCalled();
  });

});
