import { randomUUID } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import express from 'express';
import request from 'supertest';
import { nextRun, validTimezone, normalizeTimes, nextOccurrence } from '../../src/briefings/schedule';
import { BriefingService } from '../../src/briefings/service';
import { BriefingRepository } from '../../src/briefings/repository';
import { createBriefingsRouter } from '../../src/routes/briefings.routes';
import { errorHandler } from '../../src/middleware/error.middleware';
import { signAccessToken } from '../../src/utils/jwt';
import type { BackgroundJob } from '../../src/jobs/repository';

const now = new Date('2031-01-02T08:00:00Z'), userId = randomUUID();
const job: BackgroundJob = { id: randomUUID(), userId, requestId: null, scheduleKey: 'test', kind: 'briefing', status: 'running',
  scheduledAt: now, nextAttemptAt: now, attempts: 1, maxAttempts: 1, leaseExpiresAt: new Date(now.getTime()+120000), errorCode: null, createdAt: now, finishedAt: null };
describe('briefing scheduling', () => {
  it('supports local time and strictly future runs', () => {
    expect(nextRun('08:00', 'Asia/Kolkata', new Date('2031-01-02T00:00:00Z')).toISOString()).toBe('2031-01-02T02:30:00.000Z');
    expect(nextRun('08:00', 'UTC', now).toISOString()).toBe('2031-01-03T08:00:00.000Z');
    expect(validTimezone('not/a-zone')).toBe(false);
  });
  it('handles nonexistent and repeated DST times without duplicate daily occurrences', () => {
    expect(nextRun('02:30', 'America/New_York', new Date('2026-03-08T00:00:00Z')).toISOString()).toBe('2026-03-08T07:00:00.000Z');
    expect(nextRun('01:30', 'America/New_York', new Date('2026-11-01T00:00:00Z')).toISOString()).toBe('2026-11-01T05:30:00.000Z');
    expect(nextRun('01:30', 'America/New_York', new Date('2026-11-01T05:31:00Z')).toISOString()).toBe('2026-11-02T06:30:00.000Z');
  });
  it('selects successive daily slots, bounds input, and coalesces DST gap collisions', () => {
    const slots = normalizeTimes('08:00', ['18:00','08:00','12:30']);
    expect(slots).toEqual(['08:00','12:30','18:00']);
    expect(nextOccurrence(slots,'Asia/Kolkata',new Date('2031-01-02T02:30:00Z'))).toEqual({slot:'12:30',at:new Date('2031-01-02T07:00:00Z')});
    expect(nextOccurrence(slots,'Asia/Kolkata',new Date('2031-01-02T12:30:00Z'))).toEqual({slot:'08:00',at:new Date('2031-01-03T02:30:00Z')});
    expect(nextOccurrence(['02:30','03:00'],'America/New_York',new Date('2026-03-08T00:00:00Z'))).toEqual({slot:'02:30',at:new Date('2026-03-08T07:00:00Z')});
    expect(() => normalizeTimes('08:00',['08:00','08:00'])).toThrow();
    expect(() => normalizeTimes('08:00',['24:00'])).toThrow();
    expect(() => normalizeTimes('08:00',['01:00','02:00','03:00','04:00','05:00','06:00','07:00'])).toThrow();
  });
  it('summarizes only saved job history and sends an opt-in voice invitation after persistence', async () => {
    const repo = new BriefingRepository();
    vi.spyOn(repo,'active').mockResolvedValue({day:'2031-01-02',slot:'08:00',revision:randomUUID(),push:true,voiceCall:true,includeGmail:false,includeGmailDigest:false,includeCalendar:false,includeJobs:true});
    const recent = vi.spyOn(repo,'recentJobs').mockResolvedValue({jobs:[{title:'Engineer',company:'Example',location:'Remote'}],truncated:false});
    const store = vi.spyOn(repo,'store').mockResolvedValue(true);
    const gmail = {search:vi.fn()}, calendar = {list:vi.fn()}, notifications = {sendUpdate:vi.fn().mockResolvedValue({attempted:1,accepted:1})};
    expect(await new BriefingService(repo,gmail,notifications,()=>now,calendar).run(job)).toBe('completed');
    expect(recent).toHaveBeenCalledExactlyOnceWith(userId,now);
    expect(store.mock.calls[0][2]).toMatchObject({jobsStatus:'available',jobs:[{title:'Engineer',company:'Example',location:'Remote'}]});
    expect(notifications.sendUpdate).toHaveBeenCalledExactlyOnceWith(userId,'briefing_voice',new Date(now.getTime()+300000),job.id,expect.any(Function));
    expect(gmail.search).not.toHaveBeenCalled(); expect(calendar.list).not.toHaveBeenCalled();
  });
  it('uses only selected headers and sends a fixed update only after persistence', async () => {
    const repo = new BriefingRepository();
    vi.spyOn(repo, 'active').mockResolvedValue({ day: '2031-01-02', revision: randomUUID(), push: true, includeGmail: true, includeGmailDigest: false, includeCalendar: false });
    const store = vi.spyOn(repo, 'store').mockResolvedValue(true);
    const gmail = { search: vi.fn().mockResolvedValue({ items: [{ id: 'a', from: 'x', subject: 'hello', date: 'today', text: 'private body', snippet: 'private snippet' }], nextPageToken: 'more' }) };
    const notifications = { sendUpdate: vi.fn().mockResolvedValue({ attempted: 1, accepted: 1 }) };
    expect(await new BriefingService(repo, gmail, notifications, () => now).run(job)).toBe('completed');
    expect(store.mock.calls[0][2]).toEqual({ sourceStatus: 'available', emails: [{ id: 'a', from: 'x', subject: 'hello', date: 'today' }], truncated: true, calendarStatus: 'not_requested', events: [], calendarTruncated: false });
    expect(notifications.sendUpdate).toHaveBeenCalledWith(userId,'briefing',new Date(now.getTime()+300000),job.id,expect.any(Function));
    expect(gmail.search.mock.calls[0][0]).toBe(userId);
    store.mockResolvedValue(false);
    notifications.sendUpdate.mockClear();
    expect(await new BriefingService(repo, gmail, notifications, () => now).run(job)).toBe('failed');
    expect(notifications.sendUpdate).not.toHaveBeenCalled();
  });
  it('only runs local inbox digest with saved opt-in and fences persistence and generic push', async () => {
    const repo = new BriefingRepository();
    const active = vi.spyOn(repo, 'active').mockResolvedValue({ day: '2031-01-02', revision: randomUUID(), push: true, includeGmail: true, includeGmailDigest: true, includeCalendar: false });
    const store = vi.spyOn(repo, 'store').mockResolvedValue(true);
    const gmail = { search: vi.fn() }, calendar = { list: vi.fn() }, notifications = { sendUpdate: vi.fn().mockResolvedValue({ attempted: 1, accepted: 1 }) };
    const summary = { from: new Date(now.getTime()-86400000).toISOString(), to: now.toISOString(), scanned: 0, complete: false, counts: { career: 0, action: 0, security: 0, finance: 0, updates: 0, other: 0 }, highlights: [] };
    const digest = { summarize: vi.fn().mockImplementation(async (_user, _window, _signal, gate) => { expect(await gate()).toBe(true); return summary; }) };
    const service = new BriefingService(repo, gmail, notifications, () => now, calendar, digest);
    expect(await service.run(job)).toBe('completed');
    expect(digest.summarize).toHaveBeenCalledWith(userId, { from: new Date(now.getTime()-86400000), to: now }, expect.any(AbortSignal), expect.any(Function));
    expect(gmail.search).not.toHaveBeenCalled();
    expect(calendar.list).not.toHaveBeenCalled();
    expect(store.mock.calls[0][2]).toMatchObject({ gmailDigest: summary, emails: [], sourceStatus: 'available', truncated: true });
    expect(notifications.sendUpdate).toHaveBeenCalledExactlyOnceWith(userId,'briefing',new Date(now.getTime()+300000),job.id,expect.any(Function));
    active.mockResolvedValue(null);
    expect(await service.run(job)).toBe('failed');
    expect(digest.summarize).toHaveBeenCalledOnce();
  });
  it('expands scheduled coverage only with the saved separate opt-in, never stores a page cursor or binding', async () => {
    const repo = new BriefingRepository();
    vi.spyOn(repo, 'active').mockResolvedValue({ day: '2031-01-02', revision: randomUUID(), push: false,
      includeGmail: true, includeGmailDigest: true, includeExtendedGmailDigest: true, includeCalendar: false });
    const store = vi.spyOn(repo, 'store').mockResolvedValue(true);
    const summary = { from: new Date(+now-86400000).toISOString(), to: now.toISOString(), scanned: 60, complete: true,
      counts: { career: 12, action: 3, security: 0, finance: 0, updates: 0, other: 45 }, highlights: [],
      bindingId: 'private', next: {pageToken: 'private-page', skip: 0} };
    const digest = { summarize: vi.fn().mockResolvedValue(summary) };
    expect(await new BriefingService(repo, {search: vi.fn()}, {sendUpdate: vi.fn()}, () => now, {list: vi.fn()}, digest).run(job)).toBe('completed');
    expect(digest.summarize).toHaveBeenCalledWith(userId, {from: new Date(+now-86400000), to: now, aggregate: true}, expect.any(AbortSignal), expect.any(Function));
    expect(store.mock.calls[0][2].gmailDigest?.scanned).toBe(60);
    expect(store.mock.calls[0][2].gmailDigest).not.toHaveProperty('bindingId');
    expect(store.mock.calls[0][2].gmailDigest).not.toHaveProperty('next');
  });
  it('starts independent sources concurrently and retains reminders when a provider fails',async()=>{
    const repo=new BriefingRepository();
    vi.spyOn(repo,'active').mockResolvedValue({day:'2031-01-02',revision:randomUUID(),push:false,includeGmail:true,includeGmailDigest:false,includeCalendar:true,includeReminders:true});
    vi.spyOn(repo,'pendingReminders').mockResolvedValue([{id:randomUUID(),at:new Date(+now+60000).toISOString()}]);
    const store=vi.spyOn(repo,'store').mockResolvedValue(true);
    let fail!: (reason:Error)=>void;
    const gmail={search:vi.fn(()=>new Promise<never>((_,reject)=>{fail=reject;}))};
    const calendar={list:vi.fn(async()=>({items:[],nextPageToken:null}))};
    const pending=new BriefingService(repo,gmail,{sendUpdate:vi.fn()},()=>now,calendar).run(job);
    await vi.waitFor(()=>expect(calendar.list).toHaveBeenCalledOnce());
    fail(Error('provider unavailable'));
    expect(await pending).toBe('completed');
    expect(store.mock.calls[0][2]).toMatchObject({sourceStatus:'unavailable',calendarStatus:'available',reminderStatus:'available'});
  });
  it('stores late history without sending an expired scheduled notification', async () => {
    const repo = new BriefingRepository();
    vi.spyOn(repo, 'active').mockResolvedValue({ day: '2031-01-02', revision: randomUUID(), push: true, voiceCall: true,
      includeGmail: false, includeGmailDigest: false, includeCalendar: false });
    const store = vi.spyOn(repo, 'store').mockResolvedValue(true);
    const notifications = { sendUpdate: vi.fn() };
    const service = new BriefingService(repo, { search: vi.fn() }, notifications, () => new Date(now.getTime() + 300000));
    expect(await service.run(job)).toBe('delivery_unconfirmed');
    expect(store).toHaveBeenCalledOnce();
    expect(notifications.sendUpdate).not.toHaveBeenCalled();
  });
  it('distinguishes unavailable source from empty mailbox, never reads disabled settings', async () => {
    const repo = new BriefingRepository(), active = vi.spyOn(repo, 'active').mockResolvedValue(null);
    const store = vi.spyOn(repo, 'store').mockResolvedValue(true);
    const gmail = { search: vi.fn().mockRejectedValue(Error('revoked')) };
    const notifications = { sendUpdate: vi.fn() };
    const service = new BriefingService(repo, gmail, notifications, () => now);
    expect(await service.run(job)).toBe('failed');
    expect(gmail.search).not.toHaveBeenCalled();
    active.mockResolvedValue({ day: '2031-01-02', revision: randomUUID(), push: false, includeGmail: true, includeGmailDigest: false, includeCalendar: false });
    expect(await service.run(job)).toBe('completed');
    expect(store.mock.calls[0][2]).toMatchObject({ sourceStatus: 'unavailable', emails: [] });
    expect(notifications.sendUpdate).not.toHaveBeenCalled();
  });
  it('requires auth, strict settings, consent and connected Gmail', async () => {
    const repo = new BriefingRepository(), settings = { enabled: true, time: '08:00', timezone: 'Asia/Kolkata', push: false, includeGmail: true, includeCalendar: false };
    const configure = vi.spyOn(repo, 'configure').mockResolvedValue({ ...settings, includeGmailDigest: false, nextRunAt: now });
    const google = { status: vi.fn().mockResolvedValue({ configured: true, connected: false, email: null }) };
    const app = express(); app.use(express.json()); app.use('/briefings', createBriefingsRouter(repo, () => true, google)); app.use(errorHandler);
    const auth = 'Bearer ' + signAccessToken(userId, randomUUID());
    expect((await request(app).put('/briefings/settings').send(settings)).status).toBe(401);
    expect((await request(app).put('/briefings/settings').set('Authorization',auth).send({ ...settings, consent: false })).status).toBe(400);
    expect((await request(app).put('/briefings/settings').set('Authorization',auth).send({ ...settings, consent: true })).status).toBe(409);
    google.status.mockResolvedValue({ configured: true, connected: true, email: 'test@example.org' });
    expect((await request(app).put('/briefings/settings').set('Authorization',auth).send({ ...settings, timezone: 'bad', consent: true })).status).toBe(400);
    expect((await request(app).put('/briefings/settings').set('Authorization',auth).send({ ...settings, consent: true })).status).toBe(200);
    expect(configure).toHaveBeenCalledWith(userId, settings);
    expect((await request(app).put('/briefings/settings').set('Authorization', auth).send({ ...settings, consent: true, includeGmailDigest: true })).status).toBe(400);
    expect((await request(app).put('/briefings/settings').set('Authorization', auth).send({ ...settings, consent: true, includeGmailDigest: true, digestConsent: true })).status).toBe(200);
    expect(configure).toHaveBeenLastCalledWith(userId, { ...settings, includeGmailDigest: true });
    expect((await request(app).put('/briefings/settings').set('Authorization',auth).send({...settings,consent:true,includeCalendar:true,includeExtendedCalendar:true})).status).toBe(400);
    expect((await request(app).put('/briefings/settings').set('Authorization',auth).send({...settings,consent:true,times:['08:00','08:00']})).status).toBe(400);
    expect((await request(app).put('/briefings/settings').set('Authorization',auth).send({...settings,consent:true,voiceCall:true})).status).toBe(400);
    const expanded = {...settings, includeGmailDigest: true, includeExtendedGmailDigest: true};
    expect((await request(app).put('/briefings/settings').set('Authorization',auth).send({...expanded,consent:true,digestConsent:true})).status).toBe(400);
    expect((await request(app).put('/briefings/settings').set('Authorization',auth).send({...expanded,includeGmailDigest:false,consent:true,extendedDigestConsent:true})).status).toBe(400);
    expect((await request(app).put('/briefings/settings').set('Authorization',auth).send({...expanded,consent:true,digestConsent:true,extendedDigestConsent:true})).status).toBe(200);
    expect(configure).toHaveBeenLastCalledWith(userId,expanded);
    const multi = {...settings,push:true,voiceCall:true,times:['08:00','18:00'],includeJobs:true};
    expect((await request(app).put('/briefings/settings').set('Authorization',auth).send({...multi,consent:true})).status).toBe(200);
    expect(configure).toHaveBeenLastCalledWith(userId,multi);
  });
});

it('retains distinct Calendar pages and labels a later provider failure partial',async()=>{
  const repo=new BriefingRepository();
  vi.spyOn(repo,'active').mockResolvedValue({day:'2031-01-02',revision:randomUUID(),push:false,includeGmail:false,includeGmailDigest:false,includeCalendar:true});
  const store=vi.spyOn(repo,'store').mockResolvedValue(true);
  const first={id:'e1',title:'Meeting',start:'2031-01-02T09:00:00Z',end:'2031-01-02T10:00:00Z',allDay:false};
  const second={...first,id:'e2',title:'Interview',start:'2031-01-03T09:00:00Z',end:'2031-01-03T10:00:00Z'};
  const calendar={list:vi.fn().mockResolvedValueOnce({items:[first],nextPageToken:'next'}).mockResolvedValueOnce({items:[first,second],nextPageToken:'more'}).mockRejectedValueOnce(Error('unavailable'))};
  expect(await new BriefingService(repo,{search:vi.fn()},{sendUpdate:vi.fn()},()=>now,calendar).run(job)).toBe('completed');
  expect(store.mock.calls[0][2]).toMatchObject({calendarStatus:'available',events:[first,second],calendarTruncated:true});
  expect(calendar.list).toHaveBeenCalledTimes(3);
});

it('collects expanded Calendar pages only with separate consent; deduplicates IDs and flags remaining coverage',async()=>{
  const repo=new BriefingRepository();
  const active=vi.spyOn(repo,'active').mockResolvedValue({day:'2031-01-02',revision:randomUUID(),push:false,includeGmail:false,includeGmailDigest:false,includeCalendar:true,includeExtendedCalendar:true});
  const store=vi.spyOn(repo,'store').mockResolvedValue(true);
  const calendar={list:vi.fn().mockImplementation(async(_owner,_from,_to,cursor)=>{
    const page=Number(cursor??0);
    return {items:Array.from({length:10},(_,i)=>({id:String(page*10+i),title:'Event '+(page*10+i),start:'2031-01-03T09:00:00Z',end:'2031-01-03T10:00:00Z',allDay:false})),nextPageToken:String(page+1)};
  })};
  const service=new BriefingService(repo,{search:vi.fn()},{sendUpdate:vi.fn()},()=>now,calendar);
  expect(await service.run(job)).toBe('completed');
  expect(calendar.list).toHaveBeenCalledTimes(5);
  expect(store.mock.calls[0]![2].events).toHaveLength(50);
  expect(store.mock.calls[0]![2].calendarTruncated).toBe(true);
  active.mockResolvedValue({day:'2031-01-02',revision:randomUUID(),push:false,includeGmail:false,includeGmailDigest:false,includeCalendar:true});
  calendar.list.mockClear();
  await service.run(job);
  expect(calendar.list).toHaveBeenCalledTimes(1);
  expect(store.mock.calls[1]![2].events).toHaveLength(10);
});
