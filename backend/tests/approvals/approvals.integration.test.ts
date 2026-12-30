import { randomUUID } from 'node:crypto';
import { eq, inArray } from 'drizzle-orm';
import request from 'supertest';
import { afterAll, afterEach, describe, expect, it, vi } from 'vitest';
import { createApp } from '../../src/app';
import { ChatService } from '../../src/services/chat.service';
import type { AIProvider } from '../../src/ai/types';
import { closeDatabase, getDatabase } from '../../src/db/client';
import { approvals, backgroundJobs, users, refreshTokens, calendarConnections } from '../../src/db/schema';
import { signAccessToken } from '../../src/utils/jwt';
import { MemoryRepository } from '../../src/memory/repository';
import { MonitoringRepository } from '../../src/monitoring/repository';
import { sourceFingerprint } from '../../src/monitoring/types';
import type { Source } from '../../src/discovery/source';
import { CalendarService } from '../../src/integrations/calendar/service';
import { ApprovalRepository } from '../../src/approvals/repository';
import { beginRun, createConversation, finishRun } from '../../src/repositories/conversation.repository';

const ids: string[] = [], memory = new MemoryRepository();
const metrics = { providerCalls: 1, toolCalls: 1, inputTokens: null, outputTokens: null };
async function account() {
  const userId = randomUUID(); ids.push(userId);
  await getDatabase().insert(users).values({ id: userId, email: userId + '@example.org', passwordHash: 'test' });
  const familyId = randomUUID();
  await getDatabase().insert(refreshTokens).values({ userId, familyId, tokenHash: randomUUID(), expiresAt: new Date(Date.now() + 3600000) });
  return { userId, auth: 'Bearer ' + signAccessToken(userId, familyId) };
}
async function run(userId: string, allowActions = true) {
  const db = getDatabase(), conversation = await createConversation(db, userId);
  const started = await beginRun(db, userId, conversation.id, randomUUID(), 'Propose an action', false, allowActions);
  return { runId: started.run.id, conversationId: conversation.id, finish: (status: 'completed' | 'failed' = 'completed') =>
    finishRun(db, userId, conversation.id, started.run.id, status === 'completed' ? { status, content: 'Review approval' } : { status, errorCode: 'provider_failed' }, metrics) };
}
const input = { title: 'Tea', content: 'Assam' };
describe('M13 transactional approvals', () => {
  afterEach(async () => { if (ids.length) await getDatabase().delete(users).where(inArray(users.id, ids.splice(0))); });
  afterAll(closeDatabase);
  it('cancels a prior scoped approval on real authenticated revocation without a memory write',async()=>{
    const a=await account(),b=await account();
    const generate=vi.fn<AIProvider['generate']>().mockResolvedValue({content:'review',toolCalls:[{id:'proposal',name:'memory_store',arguments:JSON.stringify(input)}]});
    const app=createApp(new ChatService(()=>({generate})));
    const conversationId=(await createConversation(getDatabase(),a.userId)).id,grant=randomUUID();
    const data={conversationId,requestId:randomUUID(),message:'Save tea preference',allowActions:true,consentGrants:{actions:grant}};
    await request(app).post('/api/chat').set('Authorization',a.auth).send(data).expect(200);
    const [row]=(await request(app).get('/api/approvals').set('Authorization',a.auth)).body.items;
    await request(app).post('/api/chat/consent/revoke').set('Authorization',b.auth).send({scope:'actions',grant}).expect(204);
    expect((await request(app).get('/api/approvals/'+row.id).set('Authorization',a.auth)).body.status).toBe('pending');
    await request(app).post('/api/chat/consent/revoke').set('Authorization',a.auth).send({scope:'actions',grant}).expect(204);
    const result=await request(app).post('/api/approvals/'+row.id+'/approve').set('Authorization',a.auth).send({fingerprint:row.fingerprint,consent:true});
    expect(result.body.status).toBe('cancelled');
    expect(await memory.list(a.userId)).toEqual([]);
    await request(app).post('/api/chat').set('Authorization',a.auth).send({...data,requestId:randomUUID()}).expect(409);
    await request(app).post('/api/chat').set('Authorization',a.auth).send({...data,requestId:randomUUID(),consentGrants:undefined}).expect(409);
  });
  it('requires chat opt-in, persists pending preview, binds request replay, denies cross-user and executes exact action once', async () => {
    const a = await account(), b = await account();
    const generate = vi.fn<AIProvider['generate']>().mockResolvedValueOnce({ content: '', toolCalls: [{ id: 'blocked', name: 'memory_store', arguments: JSON.stringify(input) }] })
      .mockResolvedValueOnce({ content: 'No permission', toolCalls: [] })
      .mockResolvedValueOnce({ content: 'Saved already', toolCalls: [{ id: 'proposal', name: 'memory_store', arguments: JSON.stringify(input) }] });
    const app = createApp(new ChatService(() => ({ generate })));
    const conversationId = (await createConversation(getDatabase(), a.userId)).id;
    const chat = (allowActions: boolean, requestId = randomUUID()) => request(app).post('/api/chat').set('Authorization', a.auth).send({ conversationId, requestId, message: 'Save tea preference', allowActions });
    expect((await chat(false)).status).toBe(200);
    expect((await request(app).get('/api/approvals').set('Authorization', a.auth)).body.items).toEqual([]);
    const requestId = randomUUID();
    const response = await chat(true, requestId);
    expect(response.status).toBe(200); expect(response.body.message.content).toContain('No proposed action has been executed');
    expect((await chat(true, requestId)).body.replayed).toBe(true);
    expect((await chat(false, requestId)).status).toBe(409);
    expect(await memory.list(a.userId)).toEqual([]);
    const listing = await request(app).get('/api/approvals').set('Authorization', a.auth);
    expect(listing.headers['cache-control']).toBe('no-store');
    const [row] = listing.body.items;
    expect(row).toMatchObject({ status: 'pending', payload: { kind: 'memory_store', ...input } });
    expect((await request(app).get('/api/approvals').set('Authorization', b.auth)).body.items).toEqual([]);
    const url = '/api/approvals/' + row.id + '/approve';
    const body = { fingerprint: row.fingerprint, consent: true };
    expect((await request(app).post(url).send(body)).status).toBe(401);
    expect((await request(app).post(url).set('Authorization', b.auth).send(body)).status).toBe(404);
    expect((await request(app).post(url).set('Authorization', a.auth).send({ ...body, consent: false })).status).toBe(400);
    expect((await request(app).post(url).set('Authorization', a.auth).send({ ...body, fingerprint: '0'.repeat(64) })).status).toBe(409);
    expect((await request(app).post(url).set('Authorization', a.auth).send({ ...body, payload: { content: 'tamper' } })).status).toBe(400);
    const result = await Promise.all([request(app).post(url).set('Authorization', a.auth).send(body), request(app).post(url).set('Authorization', a.auth).send(body)]);
    expect(result.map(r => r.body.status)).toEqual(['executed', 'executed']); expect(result[0].body.resultId).toBe(result[1].body.resultId);
    expect(result[0].body.payload).toBeNull();
    expect(await memory.list(a.userId)).toMatchObject([input]);
    expect(generate).toHaveBeenCalledTimes(3);
  });
  it('rejects before run completion, expires, rejects and cancels failed-run proposals without effects', async () => {
    const a = await account(), repo = new ApprovalRepository();
    const first = await run(a.userId);
    const id = await repo.propose(a.userId, first.runId, 'one', 'memory_store', input);
    const row = await repo.get(a.userId, id);
    await expect(repo.decide(a.userId, id, row.fingerprint, 'approve')).rejects.toMatchObject({ status: 409 });
    await first.finish();
    expect((await repo.decide(a.userId, id, row.fingerprint, 'reject')).status).toBe('rejected');
    await expect(repo.decide(a.userId, id, row.fingerprint, 'approve')).rejects.toMatchObject({ status: 409 });
    const second = await run(a.userId);
    const next = await repo.propose(a.userId, second.runId, 'one', 'memory_store', input);
    const snapshot = await repo.get(a.userId, next); await second.finish();
    expect((await repo.decide(a.userId, next, snapshot.fingerprint, 'approve', new Date(snapshot.expiresAt.getTime()+1))).status).toBe('expired');
    const third = await run(a.userId);
    const cancelled = await repo.propose(a.userId, third.runId, 'one', 'memory_store', input);
    await third.finish('failed');
    expect((await repo.get(a.userId, cancelled)).status).toBe('cancelled');
    expect(await memory.list(a.userId)).toEqual([]);
  });
  it('schedules only after approval, rechecks job enablement and retains a metadata-only outcome', async () => {
    const a = await account(); let enabled = true;
    const repo = new ApprovalRepository(getDatabase, () => enabled);
    const first = await run(a.userId);
    const scheduledAt = new Date(Date.now() + 3600000).toISOString();
    const id = await repo.propose(a.userId, first.runId, 'one', 'schedule_reminder', { scheduledAt });
    await first.finish(); const row = await repo.get(a.userId, id);
    expect(await getDatabase().select().from(backgroundJobs).where(eq(backgroundJobs.userId, a.userId))).toEqual([]);
    const result = await repo.decide(a.userId, id, row.fingerprint, 'approve');
    expect(result).toMatchObject({ status: 'executed', payload: null });
    const [job] = await getDatabase().select().from(backgroundJobs).where(eq(backgroundJobs.userId, a.userId));
    expect(job).toMatchObject({ id: result.resultId, requestId: id, scheduledAt: new Date(scheduledAt) });
    const second = await run(a.userId);
    await expect(repo.propose(a.userId, second.runId, 'duplicate', 'schedule_reminder', { scheduledAt })).rejects.toThrow('equivalent action');
    const other = await repo.propose(a.userId, second.runId, 'one', 'schedule_reminder', { scheduledAt:new Date(Date.parse(scheduledAt)+60000).toISOString() });
    await second.finish(); const otherRow = await repo.get(a.userId, other); enabled = false;
    expect(await repo.decide(a.userId, other, otherRow.fingerprint, 'approve')).toMatchObject({ status: 'failed', payload: null, errorCode: 'action_failed' });
    expect(await getDatabase().select().from(backgroundJobs).where(eq(backgroundJobs.userId, a.userId))).toHaveLength(1);
  });
  it('rejects tampered database preview and bounds per-run proposals and retention', async () => {
    const a = await account(), repo = new ApprovalRepository();
    const first = await run(a.userId);
    const id = await repo.propose(a.userId, first.runId, 'one', 'memory_store', input);
    expect(await repo.propose(a.userId, first.runId, 'one', 'memory_store', input)).toBe(id);
    await repo.propose(a.userId, first.runId, 'two', 'memory_store', input);
    await repo.propose(a.userId, first.runId, 'three', 'memory_store', input);
    await expect(repo.propose(a.userId, first.runId, 'four', 'memory_store', input)).rejects.toMatchObject({ status: 409 });
    await first.finish();
    const row = await repo.get(a.userId, id);
    await getDatabase().update(approvals).set({ payload: { kind: 'memory_store', title: 'other', content: 'tampered' } }).where(eq(approvals.id, id));
    expect(await repo.decide(a.userId, id, row.fingerprint, 'approve')).toMatchObject({ status: 'failed', errorCode: 'invalid_preview' });
    expect(await memory.list(a.userId)).toEqual([]);
    await repo.prune(new Date(Date.now() + 31 * 86400000));
    expect((await repo.list(a.userId)).find(r => r.id === id)).toBeUndefined();
  });
  it('creates Calendar only after exact owner approval, consumes dispatch once, and binds connection', async () => {
    const a = await account(), b = await account(), service = new CalendarService();
    const create = vi.spyOn(service, 'createApproved').mockImplementation(async (_tx, _user, id) => id);
    const repo = new ApprovalRepository(getDatabase, () => true, service, () => true);
    const connectionId = randomUUID();
    await getDatabase().insert(calendarConnections).values({ userId: a.userId, connectionId, writeAccess: true, refreshToken: 'test' });
    const event = { title: 'OA', start: new Date(Date.now() + 3600000).toISOString(), end: new Date(Date.now() + 5400000).toISOString(), timezone: 'Asia/Kolkata', reminderMinutes: 15, connectionId };
    const first = await run(a.userId);
    const id = await repo.propose(a.userId, first.runId, 'calendar-event', 'calendar_create', event);
    const row = await repo.get(a.userId, id);
    expect(row.payload).toMatchObject(event);
    expect(create).not.toHaveBeenCalled();
    await expect(repo.decide(a.userId, id, row.fingerprint, 'approve')).rejects.toMatchObject({ status: 409 });
    await first.finish();
    await expect(repo.decide(b.userId, id, row.fingerprint, 'approve')).rejects.toMatchObject({ status: 404 });
    await expect(repo.decide(a.userId, id, '0'.repeat(64), 'approve')).rejects.toMatchObject({ status: 409 });
    const results = await Promise.all([repo.decide(a.userId, id, row.fingerprint, 'approve'), repo.decide(a.userId, id, row.fingerprint, 'approve')]);
    expect(results.some(r => r.status === 'executed')).toBe(true);
    expect(create).toHaveBeenCalledExactlyOnceWith(expect.anything(), a.userId, id, event, expect.any(Date));
    expect(await repo.get(a.userId, id)).toMatchObject({ status: 'executed', resultId: id, payload: null });
    expect((await repo.decide(a.userId, id, row.fingerprint, 'approve')).status).toBe('executed');
    const second = await run(a.userId);
    await expect(repo.propose(a.userId, second.runId, 'duplicate', 'calendar_create', event)).rejects.toThrow('equivalent action');
    const other = await repo.propose(a.userId, second.runId, 'calendar-event', 'calendar_create', {...event,title:'OA round two'});
    await second.finish(); const pending = await repo.get(a.userId, other);
    await getDatabase().update(calendarConnections).set({ connectionId: randomUUID() }).where(eq(calendarConnections.userId, a.userId));
    expect(await repo.decide(a.userId, other, pending.fingerprint, 'approve')).toMatchObject({ status: 'failed', errorCode: 'action_failed' });
    expect(create).toHaveBeenCalledOnce();
  });
  it('does not redispatch after an ambiguous Calendar provider failure', async () => {
    const a = await account(), service = new CalendarService();
    const create = vi.spyOn(service, 'createApproved').mockRejectedValue(Error('provider timeout'));
    const repo = new ApprovalRepository(getDatabase, () => true, service, () => true);
    const connectionId = randomUUID();
    await getDatabase().insert(calendarConnections).values({ userId: a.userId, connectionId, writeAccess: true, refreshToken: 'test' });
    const first = await run(a.userId);
    const id = await repo.propose(a.userId, first.runId, 'calendar-event', 'calendar_create', {
      title: 'Interview', start: new Date(Date.now() + 3600000).toISOString(), end: new Date(Date.now() + 5400000).toISOString(), timezone: 'UTC', reminderMinutes: 0, connectionId
    });
    await first.finish(); const row = await repo.get(a.userId, id);
    for (let i = 0; i < 2; i++) expect(await repo.decide(a.userId, id, row.fingerprint, 'approve')).toMatchObject({ status: 'failed', errorCode: 'calendar_outcome_unknown', payload: null });
    expect(create).toHaveBeenCalledOnce();
  });

  it('authorizes a monitoring schedule exactly once and fences stale approvals on config change or disable', async () => {
    const a = await account(), b = await account();
    const source: Source = { provider: 'greenhouse', board: 'example', company: 'Example' };
    let sources = [source];
    const repo = new ApprovalRepository(getDatabase, () => true, new CalendarService(), () => false, () => sources);
    const monitoring = new MonitoringRepository();
    const input = { query: 'backend engineer', location: 'Bengaluru', time: '08:00', timezone: 'Asia/Kolkata', push: true, sourceFingerprint: sourceFingerprint(sources), sources };
    const first = await run(a.userId);
    const id = await repo.propose(a.userId, first.runId, 'monitor', 'job_monitor_configure', input);
    expect((await monitoring.settings(a.userId)).enabled).toBe(false);
    const row = await repo.get(a.userId, id);
    await first.finish();
    await expect(repo.decide(b.userId, id, row.fingerprint, 'approve')).rejects.toMatchObject({ status: 404 });
    const [one, two] = await Promise.all([repo.decide(a.userId, id, row.fingerprint, 'approve'), repo.decide(a.userId, id, row.fingerprint, 'approve')]);
    expect(one.status).toBe('executed'); expect(two.resultId).toBe(one.resultId);
    expect(await monitoring.settings(a.userId)).toMatchObject({ enabled: true, query: input.query, time: input.time, push: true });
    expect((await monitoring.settings(b.userId)).enabled).toBe(false);
    const second = await run(a.userId);
    const pending = await repo.propose(a.userId, second.runId, 'monitor', 'job_monitor_configure', { ...input, time: '09:00' });
    await second.finish(); const pendingRow = await repo.get(a.userId, pending);
    await monitoring.disable(a.userId);
    expect((await repo.decide(a.userId, pending, pendingRow.fingerprint, 'approve')).status).toBe('cancelled');
    expect((await monitoring.settings(a.userId)).enabled).toBe(false);
    const third = await run(a.userId);
    const stale = await repo.propose(a.userId, third.runId, 'monitor', 'job_monitor_configure', input);
    await third.finish(); const staleRow = await repo.get(a.userId, stale);
    sources = [{ ...source, board: 'different' }];
    expect((await repo.decide(a.userId, stale, staleRow.fingerprint, 'approve')).status).toBe('failed');
    expect((await monitoring.settings(a.userId)).enabled).toBe(false);
  });

});
