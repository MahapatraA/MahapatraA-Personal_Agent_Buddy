import { randomUUID, generateKeyPairSync, sign } from 'node:crypto';
import { eq } from 'drizzle-orm';
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { closeDatabase, getDatabase } from '../../src/db/client';
import { googleConnections, calendarConnections, notificationDevices } from '../../src/db/schema';
import { GMAIL_SCOPE } from '../../src/integrations/google/config';
import { CALENDAR_SCOPE } from '../../src/integrations/calendar/config';
import { privateProofMessage } from '../../src/voice/private-authorization';
import { createHarness, savedFact, source, mail, event } from './harness';

let h: Awaited<ReturnType<typeof createHarness>>;
const request = (h: Awaited<ReturnType<typeof createHarness>>, path: string, authorization: string, method = 'GET', body?: unknown) =>
  fetch(h.base + path, { method, headers: { Authorization: authorization, ...(body === undefined ? {} : { 'Content-Type': 'application/json' }) },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }) });

describe('mobile client → actual HTTP API → PostgreSQL', () => {
  beforeEach(async () => {
    vi.stubEnv('JOBS_ENABLED', 'true');
    vi.stubEnv('REDIS_URL', process.env.TEST_REDIS_URL ?? 'redis://127.0.0.1:6379'); // API config only; no worker started here.
    vi.stubEnv('JOB_DISCOVERY_SOURCES', JSON.stringify([source]));
    h = await createHarness();
  });
  afterEach(async () => { try { if (h) await h.close(); } finally { vi.unstubAllEnvs(); } });
  afterAll(closeDatabase);

  it('registers, rotates a stored session, isolates owners and revokes access after logout', async () => {
    const a = await h.account(), b = await h.account();
    const privateConversation = await a.api.createConversation('Private fixture');
    expect((await b.api.listConversations()).items).toEqual([]);
    await expect(b.api.listMessages(privateConversation.id)).rejects.toMatchObject({ status: 404 });
    const prior = await a.storage.read();
    const restored = h.client(a.storage);
    expect(await restored.api.restore()).toEqual(a.user);
    expect(await a.storage.read()).not.toBe(prior);
    expect((await restored.api.listConversations()).items).toContainEqual(privateConversation);
    const bearer = restored.authorization();
    expect(await restored.api.logout()).toBe(true);
    expect(await a.storage.read()).toBeNull();
    const revoked = await request(h, '/api/conversations', bearer);
    expect(revoked.status).toBe(401);
    expect(revoked.headers.get('cache-control')).toBe('no-store');
    expect(await b.api.me()).toEqual(b.user);
    expect((await fetch(h.base + '/api/health/ready')).status).toBe(200);
  });

  it('runs real agent/provider adapter, approval, memory, replay and failure flows', async () => {
    const a = await h.account(), b = await h.account();
    const c = await a.api.createConversation('Agent workflow');
    const input = { conversationId: c.id, requestId: randomUUID(), message: 'Save hiking preference', allowActions: true };
    const run = await a.api.chat(input);
    expect(run.run.status).toBe('completed');
    expect(run.message?.content).toContain('No proposed action has been executed');
    expect((await a.api.listMemory()).items).toEqual([]);
    const approval = (await a.api.listApprovals()).items[0]!;
    expect(approval.status).toBe('pending');
    expect(approval.payload).toMatchObject(savedFact);
    expect((await b.api.listApprovals()).items).toEqual([]);
    await expect(b.api.decideApproval(approval.id, approval.fingerprint, 'approve')).rejects.toMatchObject({ status: 404 });
    await expect(a.api.decideApproval(approval.id, '0'.repeat(64), 'approve')).rejects.toMatchObject({ status: 409 });
    const executed = await a.api.decideApproval(approval.id, approval.fingerprint, 'approve');
    expect(executed.status).toBe('executed');
    expect((await a.api.decideApproval(approval.id, approval.fingerprint, 'approve')).resultId).toBe(executed.resultId);
    expect((await a.api.listMemory()).items).toHaveLength(1);
    expect((await b.api.listMemory()).items).toEqual([]);
    const called = h.wire.chat.length;
    expect((await a.api.chat(input)).replayed).toBe(true);
    expect(h.wire.chat).toHaveLength(called);
    const fresh = await a.api.createConversation('Recall');
    await a.api.chat({ conversationId: fresh.id, requestId: randomUUID(), message: 'Hiking recommendations' });
    expect(JSON.stringify(h.wire.chat.at(-1))).not.toContain(savedFact.content);
    await a.api.chat({ conversationId: fresh.id, requestId: randomUUID(), message: 'Hiking recommendations', useMemory: true });
    expect(JSON.stringify(h.wire.chat.at(-1))).toContain(savedFact.content);
    const failure = await a.api.chat({ conversationId: fresh.id, requestId: randomUUID(), message: 'Fixture provider failure' });
    expect(failure.run).toMatchObject({ status: 'failed', errorCode: 'provider_failed' });
    expect((await a.api.listMessages(fresh.id)).items.map(m => m.content)).not.toContain('private fixture');
    const stream = await fetch(h.base + '/api/chat', { method: 'POST', headers: { Authorization: a.authorization(), 'Content-Type': 'application/json', Accept: 'text/event-stream' },
      body: JSON.stringify({ conversationId: fresh.id, requestId: randomUUID(), message: 'Stream fixture' }) });
    expect(stream.headers.get('content-type')).toContain('text/event-stream');
    const text = await stream.text();
    expect(text).toContain('event: accepted');
    expect(text).toContain('event: done');
    expect(text).not.toContain('private fixture');
  });

  it('links isolated read-only Gmail and Calendar, analyzes only an approved preview, and revokes credentials', async () => {
    const a = await h.account(), b = await h.account();
    const gmailUrl = await a.api.googleStart('fixture-mail@example.org');
    expect(new URL(gmailUrl).searchParams.get('scope')).toBe(GMAIL_SCOPE);
    const proof = await h.browserProof(gmailUrl, 'google');
    await expect(b.api.googleComplete(proof)).rejects.toMatchObject({ status: 400 });
    expect(await a.api.googleComplete(proof)).toMatchObject({ connected: true });
    await expect(a.api.googleComplete(proof)).rejects.toMatchObject({ status: 400 });
    expect(await b.api.googleStatus()).toMatchObject({ connected: false });
    expect((await a.api.gmailSearch('in:inbox')).items[0]).toMatchObject({ id: mail.id, text: '' });
    expect((await a.api.gmailRead(mail.id)).text).toBe(mail.text);
    const preview = await a.api.emailPreview(mail.id);
    expect(preview.input).toMatchObject({ subject: mail.subject, excerpt: mail.text });
    expect(h.wire.emailCalls).toBe(0);
    await expect(b.api.emailAnalyze(mail.id, preview.previewId, true)).rejects.toMatchObject({ status: 409 });
    expect((await request(h, '/api/integrations/google/messages/' + mail.id + '/intelligence/analyze', a.authorization(), 'POST', { previewId: preview.previewId, consent: false })).status).toBe(400);
    expect(h.wire.emailCalls).toBe(0);
    expect((await a.api.emailAnalyze(mail.id, preview.previewId, true)).summary).toBe('Team notes');
    await expect(a.api.emailAnalyze(mail.id, preview.previewId, true)).rejects.toMatchObject({ status: 409 });
    expect(h.wire.emailCalls).toBe(1);
    const calendarUrl = await a.api.calendarStart();
    expect(new URL(calendarUrl).searchParams.get('scope')).toBe(CALENDAR_SCOPE);
    expect(await a.api.calendarComplete(await h.browserProof(calendarUrl, 'calendar'))).toMatchObject({ connected: true });
    expect((await a.api.calendarEvents('2031-01-02T00:00:00Z', '2031-01-03T00:00:00Z')).items[0]).toMatchObject({ id: event.id, title: event.summary });
    const [gmailRow] = await getDatabase().select().from(googleConnections).where(eq(googleConnections.userId, a.user.id));
    const [calendarRow] = await getDatabase().select().from(calendarConnections).where(eq(calendarConnections.userId, a.user.id));
    expect(gmailRow.refreshToken).not.toContain('gmail-refresh');
    expect(calendarRow.refreshToken).not.toContain('calendar-refresh');
    expect(await a.api.googleDisconnect()).toMatchObject({ disconnected: true, revoked: true });
    expect(await a.api.calendarStatus()).toMatchObject({ connected: true });
    expect(await a.api.calendarDisconnect()).toMatchObject({ disconnected: true, revoked: true });
    expect(h.wire.providerRequests.filter(r => r.endsWith('/revoke'))).toHaveLength(2);
  });

  it('fences separate locked-alarm and Calendar background capabilities across refresh, failure, disconnect and logout',async()=>{
    const a=await h.account(), b=await h.account();
    const calendarUrl=await a.api.calendarStart();
    await a.api.calendarComplete(await h.browserProof(calendarUrl,'calendar'));
    const [connection]=await getDatabase().select().from(calendarConnections).where(eq(calendarConnections.userId,a.user.id));
    const watchPath='/api/integrations/calendar/events/alarm-watch';
    const input={connectionId:connection!.connectionId,eventIds:[event.id]};
    expect((await request(h,watchPath+'/grant',b.authorization(),'POST',{...input,consent:true})).status).toBe(401);
    const watch=await request(h,watchPath+'/grant',a.authorization(),'POST',{...input,consent:true});
    expect(watch.status).toBe(200);
    const watchToken='Bearer '+(await watch.json() as {token:string}).token;
    const watchCheck=(value:object=input)=>request(h,watchPath+'/check',watchToken,'POST',value);
    expect((await watchCheck({...input,eventIds:['not-authorized']})).status).toBe(401);
    expect((await request(h,'/api/conversations',watchToken)).status).toBe(401);
    const key=generateKeyPairSync('ec',{namedCurve:'prime256v1'});
    const voice='/api/locked-voice';
    const lease=await request(h,voice+'/lease',a.authorization(),'POST',{consent:true,autoRearm:true,tools:{web:false,calendar:false,timezone:'Asia/Kolkata'},privateReads:{publicKey:key.publicKey.export({type:'spki',format:'der'}).toString('base64url'),scopes:['alarm_edit']}});
    expect(lease.status).toBe(200);
    const {token:parent}=await lease.json() as {token:string};
    const lockedPost=(path:string,body:object,bearer='Bearer '+parent)=>request(h,voice+path,bearer,'POST',body);
    const challenge=await lockedPost('/private/challenge',{});
    expect(challenge.status).toBe(200); const {nonce}=await challenge.json() as {nonce:string};
    const proof=sign('sha256',Buffer.from(privateProofMessage(parent,nonce)),key.privateKey).toString('base64url');
    const privateGrant=await lockedPost('/private/authorize',{nonce,proof});
    expect(privateGrant.status).toBe(200); const {token:privateToken}=await privateGrant.json() as {token:string};
    const edit=()=>lockedPost('/private/alarm-edit/turn',{privateToken});
    expect((await lockedPost('/private/alarm-edit/turn',{privateToken},b.authorization())).status).toBe(401);
    // Real refresh rotation preserves the owner-bound family but never broadens either capability.
    const restored=h.client(a.storage); expect(await restored.api.restore()).toEqual(a.user);
    expect((await edit()).status).toBe(200);
    const moved=await watchCheck();expect(moved.status).toBe(200);
    expect(await moved.json()).toMatchObject({status:'available',items:[{id:event.id,state:'timed',start:'2031-01-02T10:00:00.000Z'}]});
    h.wire.alarmState='unavailable';
    expect(await (await watchCheck()).json()).toMatchObject({items:[{id:event.id,state:'unavailable'}]});
    h.wire.alarmState='cancelled';
    expect(await (await watchCheck()).json()).toMatchObject({items:[{id:event.id,state:'cancelled'}]});
    await restored.api.calendarDisconnect();
    expect(await (await watchCheck()).json()).toMatchObject({status:'connection_changed',items:[]});
    expect((await edit()).status).toBe(200); // Calendar revoke is not a different local alarm scope revoke.
    expect(await restored.api.logout()).toBe(true);
    expect((await edit()).status).toBe(401); expect((await watchCheck()).status).toBe(401);
    expect(await b.api.me()).toEqual(b.user); expect(h.wire.chat).toHaveLength(0);
  });

  it('registers and tests generic pushes, discovers jobs, reviews exact application content, and clears owner data', async () => {
    const a = await h.account(), b = await h.account(), installation = randomUUID();
    expect(await a.api.registerNotification(installation, 'fixture-device-token-1234567890', 'android')).toEqual({ registered: true });
    expect(await b.api.notificationRegistration(installation)).toEqual({ registered: false });
    expect(await a.api.testNotification(installation)).toEqual({ accepted: true });
    const results = await a.api.discoverJobs('Backend', 'Remote', true);
    expect(results).toMatchObject({ newCount: 1, notification: 'accepted' });
    const job = results.items[0]!;
    expect(job.url).toBe('https://job-boards.greenhouse.io/example/jobs/1');
    expect((await b.api.discoveredJobs()).items).toEqual([]);
    const draft = await a.api.createApplication(job.key, 'Node.js', 'Built a synthetic project');
    expect(draft.status).toBe('draft');
    await expect(b.api.reviewApplication(draft.id, draft.revision)).rejects.toMatchObject({ status: 404 });
    const review = await a.api.reviewApplication(draft.id, draft.revision);
    const updated = await a.api.editApplication(draft.id, draft.revision, 'Node.js', 'Updated project facts', 'Synthetic cover note');
    await expect(a.api.approveApplication(draft.id, draft.revision, review.token)).rejects.toMatchObject({ status: 409 });
    const next = await a.api.reviewApplication(updated.id, updated.revision);
    const approved = await a.api.approveApplication(updated.id, updated.revision, next.token);
    expect(approved.url).toBe(job.url);
    expect(approved.draft.status).toBe('handoff_approved');
    expect((await a.api.reportApplicationSubmitted(approved.draft.id, approved.draft.revision)).status).toBe('submitted_reported');
    const monitoring = await a.api.monitoringSettings();
    await a.api.configureMonitoring({ query: 'Backend', location: 'Remote', time: '09:00', timezone: 'UTC', push: true, sourceFingerprint: monitoring.currentSourceFingerprint });
    expect((await a.api.monitoringSettings()).enabled).toBe(true);
    await a.api.clearDiscoveredJobs();
    expect((await a.api.discoveredJobs()).items).toEqual([]);
    expect((await a.api.monitoringSettings()).enabled).toBe(false);
    expect((await a.api.applications()).items).toHaveLength(1);
    await a.api.deleteApplications();
    expect((await a.api.applications()).items).toEqual([]);
    expect(h.wire.pushes).toHaveLength(2);
    expect(JSON.stringify(h.wire.pushes)).not.toContain('Backend Engineer');
    expect(await a.api.logout()).toBe(true);
    expect(await getDatabase().select().from(notificationDevices).where(eq(notificationDevices.userId, a.user.id))).toEqual([]);
    expect(h.wire.providerRequests.every(r => !r.includes('job-boards.greenhouse.io'))).toBe(true); // handoff is not submission
  });
});
