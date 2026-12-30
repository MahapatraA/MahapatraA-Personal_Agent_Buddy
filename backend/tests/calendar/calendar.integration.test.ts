import { randomUUID } from 'node:crypto';
import { eq, inArray } from 'drizzle-orm';
import { afterAll, afterEach, describe, expect, it, vi } from 'vitest';
import { closeDatabase, getDatabase } from '../../src/db/client';
import { calendarConnections, calendarOAuthAttempts, googleConnections, users, backgroundJobs } from '../../src/db/schema';
import { CalendarService } from '../../src/integrations/calendar/service';
import { GoogleGrantRevoked } from '../../src/integrations/google/oauth-client';
import { CalendarClient } from '../../src/integrations/calendar/client';
import { CALENDAR_SCOPE, CALENDAR_WRITE_SCOPE } from '../../src/integrations/calendar/config';
import { BriefingRepository } from '../../src/briefings/repository';
import { JobRepository } from '../../src/jobs/repository';
const cfg = { clientId: 'calendar', clientSecret: 'secret', redirectUri: 'https://example.org/api/integrations/calendar/callback', key: Buffer.alloc(32, 19) };
const ids: string[] = [], repo = new BriefingRepository(), jobs = new JobRepository();
const before = new Date('2031-01-02T07:59:00Z'), due = new Date('2031-01-02T08:00:00Z'), to = new Date('2031-01-03T08:00:00Z');
async function account() {
  const id = randomUUID(); ids.push(id);
  await getDatabase().insert(users).values({ id, email: id + '@example.org', passwordHash: 'test' });
  return id;
}
function setup() {
  const client = new CalendarClient(cfg);
  const exchange = vi.spyOn(client, 'exchange').mockResolvedValue({ access: 'access', refresh: 'refresh-calendar' });
  const refresh = vi.spyOn(client, 'refresh').mockResolvedValue({ access: 'new-access', refresh: 'rotated-calendar' });
  const list = vi.spyOn(client, 'list').mockResolvedValue({ items: [], nextPageToken: null });
  const alarmState=vi.spyOn(client,'alarmState').mockResolvedValue({id:'e1',state:'cancelled'});
  const revoke = vi.spyOn(client, 'revoke').mockResolvedValue(true);
  const service = new CalendarService(getDatabase, () => cfg, () => client, () => true);
  return { service, exchange, refresh, list, revoke,alarmState };
}
async function connect(service: CalendarService, userId: string) {
  const start = new URL((await service.start(userId)).authorizationUrl);
  const proof = await service.callback(start.searchParams.get('state')!, 'code');
  await service.complete(userId, proof);
}
describe('Calendar OAuth and briefing persistence', () => {
  afterEach(async () => { if (ids.length) await getDatabase().delete(users).where(inArray(users.id, ids.splice(0))); });
  afterAll(closeDatabase);
  it('binds alarm lookups to the original owner connection and fences provider revocation and reconnect',async()=>{
    const a=await account(),b=await account(),{service,refresh,alarmState}=setup();
    await connect(service,a);await connect(service,b);
    const page=await service.listBound(a,before,to);
    const binding=page.connectionId;
    const signal=new AbortController().signal;
    expect(await service.alarmChanges(b,binding,['e1'],signal)).toMatchObject({status:'connection_changed',items:[]});
    expect(alarmState).not.toHaveBeenCalled();
    expect(await service.alarmChanges(a,binding,['e1'],signal)).toEqual({connectionId:binding,status:'available',items:[{id:'e1',state:'cancelled'}]});
    refresh.mockRejectedValueOnce(new GoogleGrantRevoked());
    expect(await service.alarmChanges(a,binding,['e1'],signal)).toMatchObject({status:'connection_changed',items:[]});
    await connect(service,a);
    expect(await service.alarmChanges(a,binding,['e1'],signal)).toMatchObject({status:'connection_changed',items:[]});
    expect(alarmState).toHaveBeenCalledOnce();
  });
  it('invalidates only a confirmed revoked Calendar grant and never retries or reads that account',async()=>{
    const a=await account(),b=await account(),{service,refresh,list}=setup();
    await connect(service,a);await connect(service,b);
    refresh.mockRejectedValueOnce(new GoogleGrantRevoked());
    await expect(service.list(a,before,to)).rejects.toThrow('revoked');
    expect(await service.status(a)).toMatchObject({connected:false});
    expect(await service.status(b)).toMatchObject({connected:true});
    await expect(service.list(a,before,to)).rejects.toThrow();
    expect(refresh).toHaveBeenCalledTimes(1);expect(list).not.toHaveBeenCalled();
  });
  it('binds state and proof to user, encrypts separate token, rotates and revokes independently', async () => {
    const a = await account(), b = await account(), { service, exchange, list, revoke } = setup();
    await getDatabase().insert(googleConnections).values({ userId: a, refreshToken: 'gmail-token-test', email: 'gmail@example.org' });
    const start = new URL((await service.start(a)).authorizationUrl);
    expect(start.searchParams.get('scope')).toBe(CALENDAR_SCOPE);
    const state = start.searchParams.get('state')!, proof = await service.callback(state, 'code');
    await expect(service.complete(b, proof)).rejects.toThrow(); await expect(service.callback(state, 'code')).rejects.toThrow();
    expect(exchange).not.toHaveBeenCalled();
    expect(await service.complete(a, proof)).toEqual({ connected: true });
    await expect(service.complete(a, proof)).rejects.toThrow();
    await expect(service.list(b, due, to)).rejects.toThrow(); expect(list).not.toHaveBeenCalled();
    const [row] = await getDatabase().select().from(calendarConnections).where(eq(calendarConnections.userId, a));
    expect(row.refreshToken).not.toContain('refresh-calendar');
    expect(await service.list(a, due, to)).toEqual({ items: [], nextPageToken: null });
    expect(list).toHaveBeenCalledWith('new-access', due, to, undefined, undefined);
    expect(await service.disconnect(a)).toEqual({ disconnected: true, revoked: true });
    expect(revoke).toHaveBeenCalledWith('rotated-calendar');
    expect((await getDatabase().select().from(googleConnections).where(eq(googleConnections.userId, a)))[0].refreshToken).toBe('gmail-token-test');
    expect(await service.status(a)).toMatchObject({ configured: true, connected: false, writeAccess: false });
  });
  it('rejects expired, superseded and failed one-time Calendar authorization attempts', async () => {
    const a = await account(), { service, exchange } = setup();
    const first = new URL((await service.start(a)).authorizationUrl).searchParams.get('state')!;
    const second = new URL((await service.start(a)).authorizationUrl).searchParams.get('state')!;
    await expect(service.callback(first, 'code')).rejects.toThrow();
    await getDatabase().update(calendarOAuthAttempts).set({ expiresAt: new Date(0) }).where(eq(calendarOAuthAttempts.userId, a));
    await expect(service.callback(second, 'code')).rejects.toThrow();
    const third = new URL((await service.start(a)).authorizationUrl).searchParams.get('state')!;
    const proof = await service.callback(third, 'code'); exchange.mockRejectedValueOnce(Error('network'));
    await expect(service.complete(a, proof)).rejects.toThrow(); await expect(service.complete(a, proof)).rejects.toThrow();
    expect(exchange).toHaveBeenCalledOnce();
  });
  it('supports calendar-only schedules, fences in-flight data on disconnect and retains other source', async () => {
    const a = await account(), { service } = setup(), config = { enabled: true, time: '08:00', timezone: 'UTC', push: false, includeGmail: false, includeCalendar: true };
    await expect(repo.configure(a, config, before)).rejects.toMatchObject({ status: 409 });
    await connect(service, a);
    expect((await repo.configure(a, config, before)).nextRunAt).toEqual(due);
    await repo.schedule(due);
    const [row] = await getDatabase().select().from(backgroundJobs).where(eq(backgroundJobs.userId, a));
    const job = (await jobs.claim({ id: row.id, attempt: 1 }, due))!;
    const setting = (await repo.active(job))!;
    expect(setting.includeCalendar).toBe(true);
    await service.disconnect(a);
    expect((await repo.settings(a)).enabled).toBe(false);
    expect(await repo.store(job, setting, { sourceStatus: 'not_requested', emails: [], truncated: false, calendarStatus: 'available', events: [], calendarTruncated: false }, due)).toBe(false);
    await connect(service, a);
    await getDatabase().insert(googleConnections).values({ userId: a, refreshToken: 'test-gmail', bindingId: randomUUID(), email: 'gmail@example.org' });
    await repo.configure(a, { ...config, includeGmail: true }, before);
    await service.disconnect(a);
    expect(await repo.settings(a)).toMatchObject({ enabled: true, includeGmail: true, includeCalendar: false });
  });
  it('persists separately consented write mode and prevents stale-generation or disabled writes', async () => {
    const user = await account(); let enabled = false;
    const read = new CalendarClient(cfg), write = new CalendarClient(cfg, fetch, true);
    vi.spyOn(write, 'exchange').mockResolvedValue({ access: 'access', refresh: 'refresh-calendar' });
    const refresh = vi.spyOn(write, 'refresh').mockResolvedValue({ access: 'new-access', refresh: undefined });
    const create = vi.spyOn(write, 'create').mockImplementation(async (_token, id) => id);
    vi.spyOn(read, 'revoke').mockResolvedValue(true);
    const service = new CalendarService(getDatabase, () => cfg, (_cfg, access) => access ? write : read, () => true, () => enabled);
    await expect(service.start(user, true)).rejects.toMatchObject({ status: 403 });
    enabled = true;
    const url = new URL((await service.start(user, true)).authorizationUrl);
    expect(url.searchParams.get('scope')).toBe(CALENDAR_WRITE_SCOPE);
    const proof = await service.callback(url.searchParams.get('state')!, 'code');
    await service.complete(user, proof);
    expect(await service.status(user)).toMatchObject({ connected: true, writeAvailable: true, writeAccess: true });
    const [connection] = await getDatabase().select().from(calendarConnections).where(eq(calendarConnections.userId, user));
    expect(connection.writeAccess).toBe(true);
    const id = randomUUID();
    const event = { title: 'OA', start: new Date(Date.now() + 3600000).toISOString(), end: new Date(Date.now() + 5400000).toISOString(), timezone: 'UTC', reminderMinutes: 15, connectionId: connection.connectionId };
    await expect(getDatabase().transaction(tx => service.createApproved(tx, user, id, { ...event, connectionId: randomUUID() }, new Date()))).rejects.toMatchObject({ status: 409 });
    enabled = false;
    await expect(getDatabase().transaction(tx => service.createApproved(tx, user, id, event, new Date()))).rejects.toMatchObject({ status: 403 });
    expect(refresh).not.toHaveBeenCalled(); expect(create).not.toHaveBeenCalled();
    enabled = true;
    expect(await getDatabase().transaction(tx => service.createApproved(tx, user, id, event, new Date()))).toBe(id);
    expect(create).toHaveBeenCalledExactlyOnceWith('new-access', id, event, expect.any(Date), expect.any(AbortSignal));
    create.mockClear();
    const preview = await service.previewVoice(user, 'schedule OA tomorrow at 10 am remind me 15 minutes before', 'UTC', new Date());
    expect(preview).toMatchObject({ connectionId: connection.connectionId, reminderMinutes: 15 });
    // Revocation during refresh must stop the external write, not just suppress its reply.
    const check = vi.fn<() => Promise<void>>().mockResolvedValueOnce(undefined).mockResolvedValueOnce(undefined).mockRejectedValueOnce(Error('revoked'));
    await expect(service.createVoice(user, randomUUID(), event, { signal: new AbortController().signal, check })).rejects.toMatchObject({ status: 502 });
    expect(create).not.toHaveBeenCalled();
    const voiceId = randomUUID();
    expect(await service.createVoice(user, voiceId, event, { signal: new AbortController().signal, check: async () => {} })).toEqual({ id: voiceId.replace(/-/g, '') });
    expect(create).toHaveBeenCalledOnce();
    await service.disconnect(user);
    expect(await service.status(user)).toMatchObject({ connected: false, writeAccess: false });
  });

});
