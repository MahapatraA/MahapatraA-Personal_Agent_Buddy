import { ApprovalRepository } from '../../src/approvals/repository';
import { beginRun, createConversation, MAX_CONVERSATIONS, MAX_RUNS_PER_CONVERSATION } from '../../src/repositories/conversation.repository';
import { MemoryRepository } from '../../src/memory/repository';
import { telemetry } from '../../src/observability/telemetry';
import { randomUUID } from 'node:crypto';
import { inArray, eq } from 'drizzle-orm';
import request from 'supertest';
import { afterAll, afterEach, describe, expect, it, vi } from 'vitest';
import { createApp } from '../../src/app';
import { GoogleService } from '../../src/integrations/google/service';
import { GmailDigestService } from '../../src/integrations/gmail-digest/service';
import { CommandRouter } from '../../src/agents/commands';
import { ChatService } from '../../src/services/chat.service';
import { WebSearchService } from '../../src/integrations/web-search/service';
import { AIProviderError, type AIProvider } from '../../src/ai/types';
import { closeDatabase, getDatabase } from '../../src/db/client';
import { backgroundJobs,dailyBriefings, agentRuns, agentToolContexts, approvals, users, conversations,googleConnections,calendarConnections,briefingPreferences } from '../../src/db/schema';

const ids: string[] = [];
const final = { content: 'reply', toolCalls: [], usage: { inputTokens: 12, outputTokens: 3 } };
const mockApp = (generate = vi.fn<AIProvider['generate']>().mockResolvedValue(final)) => {
  const app = createApp(new ChatService(() => ({ generate })));
  return { app, generate };
};
async function account(app: ReturnType<typeof createApp>) {
  const r = await request(app).post('/api/auth/register').send({ email: `m5-${randomUUID()}@example.com`, password: 'StrongPassword123!' });
  expect(r.status).toBe(201);
  ids.push(r.body.user.id);
  return { auth: 'Bearer ' + r.body.accessToken, userId: r.body.user.id };
}
async function conversation(app: ReturnType<typeof createApp>, auth: string) {
  const r = await request(app).post('/api/conversations').set('Authorization', auth).send({ title: 'Test conversation' });
  expect(r.status).toBe(201);
  return r.body.id as string;
}
const payload = (conversationId: string, message = 'Hello') => ({ conversationId, requestId: randomUUID(), message });
describe('M5 chat and conversations', () => {
  afterEach(async () => { if (ids.length) await getDatabase().delete(users).where(inArray(users.id, ids.splice(0))); });
  afterAll(closeDatabase);

  it.each([false,true])('keeps a semantic alarm draft under one session and grant, applies a correction, and only proposes once (unified %s)',async unified=>{
    const generate=vi.fn<AIProvider['generate']>().mockResolvedValue({content:'{"intent":"alarm_proposal"}',toolCalls:[]});
    const {app}=mockApp(generate),a=await account(app),id=await conversation(app,a.auth),grant=randomUUID();
    const send=(message:string,actions=grant,requestId=randomUUID())=>request(app).post('/api/chat').set('Authorization',a.auth)
      .send({...payload(id,message),...(unified?{briefingUnified:true}:{}),requestId,allowActions:true,consentGrants:{actions},deviceTimezone:'UTC'}).expect(200);
    await send('Nudge me to stretch tomorrow');
    expect((await send('Actually day after tomorrow')).body.message.content).toContain('stretch');
    const key=randomUUID();
    expect((await send('At 8 AM',grant,key)).body.message.content).toContain('No alarm was scheduled yet');
    expect((await send('At 8 AM',grant,key)).body.replayed).toBe(true);
    await send('Nudge me to relax tomorrow');
    expect((await send('At 9 AM',randomUUID())).body.message.content).toContain('consent changed');
    const pending=await getDatabase().select().from(approvals).where(eq(approvals.userId,a.userId));
    expect(pending).toHaveLength(1);
    expect(pending[0]).toMatchObject({status:'pending',payload:{deviceAlarm:{title:'stretch'},scheduledAt:new Date(Date.now()+172800000).toISOString().slice(0,10)+'T08:00:00.000Z'}});
    expect(generate).toHaveBeenCalledTimes(2);
  });

  it('uses only user-authored public entities and constraints for the next provider query',async()=>{
    const search=vi.fn().mockResolvedValue([{id:1,title:'Private-looking result',url:'https://example.org/phones',excerpt:'Pixel and iPhone specifications vary by model.'}]);
    const generate=vi.fn<AIProvider['generate']>().mockResolvedValue({content:'{"points":[]}',toolCalls:[]});
    const factory=()=>({generate}),web=new WebSearchService(factory,{configuration:()=>({key:'synthetic'}),search});
    const app=createApp(new ChatService(factory,new CommandRouter(),web)),a=await account(app),id=await conversation(app,a.auth);
    const send=(text:string)=>request(app).post('/api/chat').set('Authorization',a.auth).send(payload(id,text)).expect(200);
    await send('Search the web for compare Pixel and iPhone in India');
    await send('Compare them on battery life');
    await send('In France instead');
    await send('Compare them on my saved memories');
    expect(search.mock.calls.map(c=>c[0])).toEqual(['compare Pixel and iPhone in India','compare Pixel and iPhone in India on battery life','compare Pixel and iPhone on battery life In France']);
  });

  it.each(['inventory','action'])('resolves saved briefing sources, pages, ambiguous names, corrected email proposals and revoked bindings through chat (%s)',async mode=>{
    const db=getDatabase(),bindingId=randomUUID(),connectionId=randomUUID(),revision=randomUUID(),grant=randomUUID();
    const date=new Date(Date.now()+86400000).toISOString().slice(0,10);
    const generate=vi.fn<AIProvider['generate']>().mockResolvedValue(final);
    const approvalsRepo=new ApprovalRepository(()=>db,()=>true,undefined,()=>true);
    const propose=vi.spyOn(approvalsRepo,'propose');
    const router=new CommandRouter({gmail:{status:vi.fn(),currentBinding:async()=>bindingId},calendar:{status:vi.fn().mockResolvedValue({configured:true,connected:true,writeAccess:true}),list:vi.fn(),currentConnection:async()=>connectionId},approvals:approvalsRepo});
    const app=createApp(new ChatService(()=>({generate}),router)),a=await account(app),id=await conversation(app,a.auth);
    const b=await account(app);
    await db.insert(googleConnections).values({userId:a.userId,email:'secondary@example.test',refreshToken:'test-only',bindingId,connectedAt:new Date(Date.now()-60000)});
    await db.insert(calendarConnections).values({userId:a.userId,refreshToken:'test-only',connectionId,writeAccess:true,connectedAt:new Date(Date.now()-60000)});
    await db.insert(briefingPreferences).values({userId:a.userId,time:'08:00',timezone:'UTC',enabled:true,push:false,includeGmail:true,includeGmailDigest:true,includeCalendar:true,includeExtendedCalendar:true,includeReminders:true,revision});
    const start=date+'T14:00:00.000Z',end=date+'T15:00:00.000Z',reminderId=randomUUID();
    const now=new Date();
    await db.insert(backgroundJobs).values({userId:a.userId,id:reminderId,kind:'reminder',scheduledAt:new Date(start),nextAttemptAt:new Date(start),maxAttempts:3});
    await db.insert(dailyBriefings).values({userId:a.userId,localDate:now.toISOString().slice(0,10),slot:'08:00',generatedAt:now,sourceStatus:'available',emails:[],truncated:false,
      gmailBindingId:bindingId,gmailDigest:{from:new Date(+now-3600000).toISOString(),to:now.toISOString(),scanned:2,complete:true,counts:{career:2,security:0,action:0,finance:0,updates:0,other:0},
        highlights:['Acme','Atlas'].map(name=>({subject:name+' interview',category:'career',actionCue:true,excerpt:'Confidential invitation',actions:[{kind:'interview',evidence:'Interview',timing:'on '+date+' at 14:00 UTC'}]}))},
      calendarStatus:'available',events:Array.from({length:11},(_,i)=>({id:'id'+i,title:'Meeting '+i,start,end,allDay:false})),reminderStatus:'available',reminders:[{id:reminderId,at:start}]});
    const send=(text:string,key=randomUUID())=>request(app).post('/api/chat').set('Authorization',a.auth).send({...payload(id,text),requestId:key,allowActions:true,consentGrants:{actions:grant},deviceTimezone:'UTC'});
    await request(app).post('/api/chat').set('Authorization',b.auth).send(payload(id,'Show my briefing')).expect(404);
    expect((await send('Show my latest briefing')).body.message.content).toContain('Acme');
    if(mode==='inventory'){
    expect((await send('Read the first reminder')).body.message.content).toContain(start);
    expect((await send('Schedule that reminder for 30 minutes')).body.message.content).toContain('How many minutes');
    expect((await send('10 minutes before')).body.message.content).toContain('Review the exact proposal');
    expect(propose.mock.calls[0][6]).toMatchObject({reminder:{id:reminderId,at:start},revision});
    expect(await db.select().from(approvals).where(eq(approvals.userId,a.userId))).toMatchObject([{status:'pending',kind:'calendar_create'}]);
    await send('Show my latest briefing');
    expect((await send('Show events')).body.message.content).toContain('next page');
    expect((await send('Next page')).body.message.content).toContain('1. Meeting 10');
    expect((await send('Read the first event')).body.message.content).toContain('Meeting 10');
    expect((await send('Read it')).body.message.content).toContain('Meeting 10');
    expect((await send('Read the Atlas email')).body.message.content).toContain('Atlas');
    expect((await send('Read the first event')).body.message.content).toContain('Meeting 10');
    expect(generate).not.toHaveBeenCalled();
    return;
    }
    expect((await send('Read the interview email')).body.message.content).toContain('No unique');
    const readId=randomUUID();
    expect((await send('The second one',readId)).body.message.content).toContain('Atlas');
    expect((await send('Read it')).body.message.content).toContain('Atlas');
    expect((await send('Could you put that interview on my calendar?')).body.message.content).toContain('How long');
    expect((await send('Actually tomorrow at 10 AM UTC for half an hour')).body.message.content).toContain('How many minutes');
    const key=randomUUID();
    expect((await send('Alert me 15 minutes before',key)).body.message.content).toContain('Review the exact proposal');
    expect((await send('Alert me 15 minutes before',key)).body.replayed).toBe(true);
    expect(propose).toHaveBeenCalledOnce();
    expect(propose.mock.calls[0][4]).toMatchObject({title:'Atlas interview',start:date+'T10:00:00.000Z',end:date+'T10:30:00.000Z',reminderMinutes:15});
    expect(propose.mock.calls[0][6]).toMatchObject({gmail:bindingId,revision});
    expect(await db.select().from(approvals).where(eq(approvals.userId,a.userId))).toMatchObject([{status:'pending',kind:'calendar_create'}]);
    await send('Read my latest briefing');
    await db.delete(googleConnections).where(eq(googleConnections.userId,a.userId));
    expect((await send('Read the second email')).body.message.content).toContain('no longer authorized');
    await send('The second one',readId).expect(409);
    expect(generate).not.toHaveBeenCalled();
  });

  it('binds ordinary request replay to timezone, preserves equivalent retry and rejects unknown legacy identity',async()=>{
    let release!:(value:typeof final)=>void;
    const deferred=new Promise<typeof final>(resolve=>{release=resolve;});
    const generate=vi.fn<AIProvider['generate']>().mockImplementationOnce(()=>deferred);
    const {app}=mockApp(generate),a=await account(app);
    const id=await conversation(app,a.auth);
    const data={...payload(id),deviceTimezone:'Asia/Kolkata'};
    const send=(body:unknown)=>request(app).post('/api/chat').set('Authorization',a.auth).send(body as object);
    const inFlight=send(data).then(r=>r);
    try{
      await vi.waitFor(()=>expect(generate).toHaveBeenCalledOnce(),{timeout:5000});
      expect((await send(data)).status).toBe(409);
      expect((await send({...data,deviceTimezone:'America/New_York'})).status).toBe(409);
    }finally{release(final);}
    const first=await inFlight;expect(first.status).toBe(200);
    expect((await send(data)).body.replayed).toBe(true);
    expect((await send({...data,deviceTimezone:'America/New_York'})).status).toBe(409);
    expect(generate).toHaveBeenCalledOnce();
    await getDatabase().update(agentRuns).set({requestIdentity:null}).where(eq(agentRuns.id,first.body.run.id));
    expect((await send(data)).status).toBe(409);
    expect(generate).toHaveBeenCalledOnce();
  });
  it('rejects a revoked Memory grant and suppresses an in-flight response, but a newly consented turn works',async()=>{
    let release!:(value:typeof final)=>void;
    const deferred=new Promise<typeof final>(resolve=>{release=resolve;});
    const generate=vi.fn<AIProvider['generate']>().mockImplementationOnce(()=>deferred).mockResolvedValue(final);
    const {app}=mockApp(generate),a=await account(app);
    const id=await conversation(app,a.auth),grant=randomUUID();
    const data={...payload(id,'Recall tea'),useMemory:true,consentGrants:{memory:grant}};
    const send=(body:unknown)=>request(app).post('/api/chat').set('Authorization',a.auth).send(body as object);
    const inFlight=send(data).then(r=>r);
    await vi.waitFor(()=>expect(generate).toHaveBeenCalledOnce(),{timeout:5000});
    await request(app).post('/api/chat/consent/revoke').set('Authorization',a.auth).send({scope:'memory',grant}).expect(204);
    release(final);
    const cancelled=await inFlight;expect(cancelled.status).toBe(409);
    expect(cancelled.body.message).toBeNull();
    await send({...data,requestId:randomUUID()}).then(r=>expect(r.status).toBe(409));
    // A delayed compatibility client without a grant must not re-enable memory.
    await send({...data,requestId:randomUUID(),consentGrants:undefined}).then(r=>expect(r.status).toBe(409));
    await send({...data,requestId:randomUUID(),consentGrants:{memory:randomUUID()}}).then(r=>expect(r.status).toBe(200));
  });

  it('never includes previously memory-influenced turns in a later non-memory model request',async()=>{
    const generate=vi.fn<AIProvider['generate']>().mockResolvedValueOnce({...final,content:'private-memory-response-sentinel'}).mockResolvedValue(final);
    const {app}=mockApp(generate),a=await account(app);
    const id=await conversation(app,a.auth),grant=randomUUID();
    await new MemoryRepository().create(a.userId,{title:'Tea preference',content:'private-tea-sentinel'});
    const send=(body:unknown)=>request(app).post('/api/chat').set('Authorization',a.auth).send(body as object);
    await send({...payload(id,'Tea preference'),useMemory:true,consentGrants:{memory:grant}}).then(r=>expect(r.status).toBe(200));
    expect(JSON.stringify(generate.mock.calls[0]?.[0].messages)).toContain('private-tea-sentinel');
    await request(app).post('/api/chat/consent/revoke').set('Authorization',a.auth).send({scope:'memory',grant}).expect(204);
    await send(payload(id,'Hello again')).then(r=>expect(r.status).toBe(200));
    const modelInput=JSON.stringify(generate.mock.calls.at(-1)?.[0].messages);
    expect(modelInput).not.toContain('private-memory-response-sentinel');
    expect(modelInput).not.toContain('private-tea-sentinel');
    expect(await new MemoryRepository().list(a.userId)).toHaveLength(1); // Withdrawal is not deletion.
  });

  it('does not return a delayed memory-derived response after deletion or recycle old memory text under the same grant',async()=>{
    let release!:(value:typeof final)=>void;
    const generate=vi.fn<AIProvider['generate']>().mockResolvedValueOnce({...final,content:'old-memory-sentinel'}).mockImplementationOnce(()=>new Promise(resolve=>{release=resolve;})).mockResolvedValue(final);
    const {app}=mockApp(generate),a=await account(app),id=await conversation(app,a.auth),grant=randomUUID();
    const repository=new MemoryRepository();
    const memory=await repository.create(a.userId,{title:'Tea preference',content:'private-tea-sentinel'});
    const send=()=>request(app).post('/api/chat').set('Authorization',a.auth).send({...payload(id,'Tea preference'),useMemory:true,consentGrants:{memory:grant}});
    await send().expect(200);
    const pending=send().then(r=>r);
    try{
      await vi.waitFor(()=>expect(generate).toHaveBeenCalledTimes(2),{timeout:5000});
      await repository.remove(a.userId,memory.id);
    }finally{release?.({...final,content:'private-tea-sentinel'});}
    const cancelled=await pending;
    expect(JSON.stringify(cancelled.body)).not.toContain('private-tea-sentinel');
    expect(cancelled.body.run.status).toBe('cancelled');
    await send().expect(200);
    expect(JSON.stringify(generate.mock.calls.at(-1)?.[0].messages)).not.toMatch(/private-tea-sentinel|old-memory-sentinel/);
  });

  it('records sanitized run/tool outcomes once across idempotent replays', async () => {
    const generate = vi.fn<AIProvider['generate']>()
      .mockResolvedValueOnce({ content: '', toolCalls: [{ id: 'call-private', name: 'current_time', arguments: '{}' }], usage: { inputTokens: 10, outputTokens: 1 } })
      .mockResolvedValueOnce(final);
    const { app } = mockApp(generate);
    const { auth, userId } = await account(app);
    const id = await conversation(app, auth);
    const data = payload(id, 'private-prompt');
    const record = vi.spyOn(telemetry, 'record');
    try {
      const first = await request(app).post('/api/chat').set('Authorization', auth).send(data);
      expect(first.status).toBe(200);
      expect((await request(app).post('/api/chat').set('Authorization', auth).send(data)).status).toBe(200);
      const calls = record.mock.calls.filter(c => c[0] === 'agent_run' || c[0] === 'agent_tool');
      expect(calls).toHaveLength(2);
      expect(calls).toContainEqual(['agent_tool', 'current_time', 'ok', { runId: first.body.run.id }]);
      expect(calls).toContainEqual(['agent_run', 'chat', 'ok', expect.objectContaining({ runId: first.body.run.id, providerCalls: 2, toolCalls: 1, inputTokens: 22, outputTokens: 4 })]);
      const serialized = JSON.stringify(calls);
      for (const secret of ['private-prompt', 'call-private', userId, auth]) expect(serialized).not.toContain(secret);
      expect(generate).toHaveBeenCalledTimes(2);
    } finally { record.mockRestore(); }
  });

  it('enforces conversation/storage caps and concurrent run limits per owner', async () => {
    const { app } = mockApp();
    const { userId, auth } = await account(app);
    const db = getDatabase();
    const initial = await Promise.all(Array.from({ length: 3 }, () => createConversation(db, userId)));
    const results = await Promise.allSettled(initial.map(c => beginRun(db, userId, c.id, randomUUID(), 'test')));
    expect(results.filter(x => x.status === 'fulfilled')).toHaveLength(2);
    expect(results.filter(x => x.status === 'rejected')).toHaveLength(1);
    const other = initial[results.findIndex(x => x.status === 'rejected')];
    await db.insert(agentRuns).values(Array.from({ length: MAX_RUNS_PER_CONVERSATION }, () => ({
      conversationId: other.id, requestId: randomUUID(), status: 'completed' as const, leaseExpiresAt: new Date(0)
    })));
    await expect(beginRun(db, userId, other.id, randomUUID(), 'extra')).rejects.toMatchObject({ status: 409 });
    await db.insert(conversations).values(Array.from({ length: MAX_CONVERSATIONS - initial.length }, () => ({ userId })));
    expect((await request(app).post('/api/conversations').set('Authorization', auth).send({})).status).toBe(409);
    expect((await request(app).get('/api/conversations').set('Authorization', auth)).status).toBe(200);
  });

  it('isolates an explicit public web turn, persists source marker and metrics, and replays without new search', async () => {
    const excerpt = 'The public documentation describes current platform releases.';
    const search = vi.fn().mockResolvedValue([{ id: 1, title: 'Android docs', url: 'https://developer.android.com/about/versions', excerpt }]);
    const generate = vi.fn<AIProvider['generate']>()
      .mockResolvedValueOnce({ content: 'private previous reply', toolCalls: [] })
      .mockResolvedValueOnce({ content: JSON.stringify({ points: [{ text: excerpt, source: 1, evidence: excerpt }] }), toolCalls: [], usage: { inputTokens: 9, outputTokens: 4 } })
      .mockResolvedValueOnce(final);
    const factory = () => ({ generate });
    const web = new WebSearchService(factory, { configuration: () => ({ key: 'secret-key' }), search, now: () => new Date('2030-01-01T00:00:00Z') });
    const app = createApp(new ChatService(factory, new CommandRouter(), web));
    const { auth } = await account(app);
    const id = await conversation(app, auth);
    await request(app).post('/api/chat').set('Authorization', auth).send(payload(id, 'private previous user text')).expect(200);
    const data = { ...payload(id, 'Search the web for platform releases'), useMemory: true, allowActions: true };
    const result = await request(app).post('/api/chat').set('Authorization', auth).send(data);
    expect(result.status).toBe(200);
    expect(result.body.run).toMatchObject({ localCommand: 'web', providerCalls: 1, toolCalls: 1, inputTokens: 9, outputTokens: 4 });
    expect(result.body.message.content).toContain('https://developer.android.com/about/versions');
    const input = generate.mock.calls[1][0];
    expect(input.tools).toEqual([]);
    expect(input.messages).toHaveLength(2);
    expect(JSON.stringify(input)).not.toContain('private previous');
    expect(JSON.stringify(input)).not.toContain('secret-key');
    expect((await request(app).post('/api/chat').set('Authorization', auth).send(data)).body.replayed).toBe(true);
    expect(search).toHaveBeenCalledTimes(1);
    expect(generate).toHaveBeenCalledTimes(2);
    const history = await request(app).get('/api/conversations/' + id + '/messages').set('Authorization', auth);
    expect(history.body.items[3]).toMatchObject({ localCommand: 'web', role: 'assistant' });
    await request(app).post('/api/chat').set('Authorization', auth).send(payload(id, 'Another ordinary question')).expect(200);
    const later = generate.mock.calls[2][0];
    expect(JSON.stringify(later)).not.toContain('The public documentation describes');
    expect(JSON.stringify(later)).not.toContain('https://developer.android.com/about/versions');
    expect(search).toHaveBeenCalledTimes(1);
  });

  it('routes semantic current questions with isolated original query, usage, replay and history exclusion', async () => {
    const excerpt = 'Public release documentation provides the product launch status.';
    const search = vi.fn().mockResolvedValue([{ id: 1, title: 'Release notes', url: 'https://developer.android.com/about/versions', excerpt }]);
    const generate = vi.fn<AIProvider['generate']>()
      .mockResolvedValueOnce({ content: 'Private previous reply', toolCalls: [] })
      .mockResolvedValueOnce({ content: '{"intent":"web"}', toolCalls: [], usage: { inputTokens: 12, outputTokens: 3 } })
      .mockResolvedValueOnce({ content: JSON.stringify({ points: [{ text: excerpt, source: 1, evidence: excerpt }] }), toolCalls: [], usage: { inputTokens: 9, outputTokens: 4 } })
      .mockResolvedValueOnce({ content: JSON.stringify({ points: [{ text: excerpt, source: 1, evidence: excerpt }] }), toolCalls: [], usage: { inputTokens: 9, outputTokens: 4 } })
      .mockResolvedValueOnce(final);
    const factory = () => ({ generate });
    const web = new WebSearchService(factory, { configuration: () => ({ key: 'secret-key' }), search });
    const app = createApp(new ChatService(factory, new CommandRouter(), web));
    const a = await account(app), b = await account(app), id = await conversation(app, a.auth);
    await request(app).post('/api/chat').set('Authorization', a.auth).send(payload(id, 'Private previous user text')).expect(200);
    const data = { ...payload(id, 'Has Android 17 launched yet?'), useMemory: true, allowActions: true };
    await request(app).post('/api/chat').set('Authorization', b.auth).send(data).expect(404);
    expect(generate).toHaveBeenCalledOnce();
    const response = await request(app).post('/api/chat').set('Authorization', a.auth).send(data).expect(200);
    expect(response.body.run).toMatchObject({ localCommand: 'web', providerCalls: 2, toolCalls: 1, inputTokens: 21, outputTokens: 7 });
    expect(response.body.message.content).toContain('https://developer.android.com/about/versions');
    expect(search.mock.calls[0][0]).toBe('Has Android 17 launched yet');
    for (const [req] of generate.mock.calls.slice(1)) {
      expect(req.tools).toEqual([]);
      expect(req.messages).toHaveLength(2);
      expect(JSON.stringify(req.messages)).not.toContain('Private previous');
      expect(JSON.stringify(req.messages)).not.toContain('secret-key');
    }
    expect((await request(app).post('/api/chat').set('Authorization', a.auth).send(data).expect(200)).body.replayed).toBe(true);
    expect(search).toHaveBeenCalledOnce();
    expect(generate).toHaveBeenCalledTimes(3);
    const repeated = await request(app).post('/api/chat').set('Authorization', a.auth).send(payload(id, 'Search the web again')).expect(200);
    expect(repeated.body.run).toMatchObject({ localCommand: 'web', providerCalls: 1, toolCalls: 1 });
    expect(search.mock.calls[1][0]).toBe('Has Android 17 launched yet');
    await request(app).post('/api/chat').set('Authorization', a.auth).send(payload(id, 'Tell me a joke')).expect(200);
    expect(JSON.stringify(generate.mock.calls[4][0].messages)).not.toContain('Public release documentation');
    expect(JSON.stringify(generate.mock.calls[4][0].messages)).not.toContain('Has Android 17 launched yet');
  });

  it('requires authentication and validates request bodies', async () => {
    const { app, generate } = mockApp();
    expect((await request(app).get('/api/conversations')).status).toBe(401);
    expect((await request(app).post('/api/chat').send({})).status).toBe(401);
    const { auth } = await account(app);
    expect((await request(app).post('/api/chat').set('Authorization', auth).send({ conversationId: randomUUID(), requestId: randomUUID(), message: 'x', userId: randomUUID() })).status).toBe(400);
    expect((await request(app).get('/api/conversations?limit=51').set('Authorization', auth)).status).toBe(400);
    expect(generate).not.toHaveBeenCalled();
  });

  it('isolates conversations, messages, runs and deletion by owner', async () => {
    const { app, generate } = mockApp();
    const a = await account(app), b = await account(app);
    const id = await conversation(app, a.auth);
    const data = payload(id);
    const result = await request(app).post('/api/chat').set('Authorization', a.auth).send(data);
    expect(result.status).toBe(200);
    const runId = result.body.run.id;
    expect((await request(app).get('/api/conversations').set('Authorization', b.auth)).body.items).toEqual([]);
    for (const url of [`/api/conversations/${id}`, `/api/conversations/${id}/messages`, `/api/conversations/${id}/runs/${runId}`]) expect((await request(app).get(url).set('Authorization', b.auth)).status).toBe(404);
    expect((await request(app).post('/api/chat').set('Authorization', b.auth).send(payload(id))).status).toBe(404);
    expect((await request(app).delete('/api/conversations/' + id).set('Authorization', b.auth)).status).toBe(404);
    expect(generate).toHaveBeenCalledTimes(1);
  });

  it('titles the first turn without another provider call, preserves renames and enforces ownership', async () => {
    const { app, generate } = mockApp();
    const a = await account(app), b = await account(app);
    const created = await request(app).post('/api/conversations').set('Authorization', a.auth).send({});
    expect(created.body.title).toBe('New conversation');
    const id = created.body.id;
    const url = '/api/conversations/' + id;
    const data = payload(id, 'Discuss   software\nengineering careers');
    expect((await request(app).post('/api/chat').set('Authorization', a.auth).send(data)).status).toBe(200);
    expect((await request(app).get(url).set('Authorization', a.auth)).body.title).toBe('Discuss software engineering careers');
    expect((await request(app).patch(url).send({ title: 'Unauthorized' })).status).toBe(401);
    expect((await request(app).patch(url).set('Authorization', b.auth).send({ title: 'Unauthorized' })).status).toBe(404);
    expect((await request(app).patch(url).set('Authorization', a.auth).send({ title: ' ' })).status).toBe(400);
    expect((await request(app).patch(url).set('Authorization', a.auth).send({ title: '  Job tracker  ' })).body.title).toBe('Job tracker');
    expect((await request(app).post('/api/chat').set('Authorization', a.auth).send(data)).body.replayed).toBe(true);
    expect((await request(app).post('/api/chat').set('Authorization', a.auth).send(payload(id, 'Another turn'))).status).toBe(200);
    expect((await request(app).get(url).set('Authorization', a.auth)).body.title).toBe('Job tracker');
    expect(generate).toHaveBeenCalledTimes(2);
    const custom = await conversation(app, a.auth);
    expect((await request(app).post('/api/chat').set('Authorization', a.auth).send(payload(custom))).status).toBe(200);
    expect((await request(app).get('/api/conversations/' + custom).set('Authorization', a.auth)).body.title).toBe('Test conversation');
  });

  it('persists local command results, replays without tool execution and excludes private turns from model history', async () => {
    const generate = vi.fn<AIProvider['generate']>().mockResolvedValue(final);
    const calendar = {
      status: vi.fn().mockResolvedValue({ configured: true, connected: true }),
      list: vi.fn().mockResolvedValue({ items: [{ id: 'secret-id', title: 'Private interview', start: '2031-01-01T12:00:00Z', end: '2031-01-01T13:00:00Z', allDay: false }], nextPageToken: null })
    };
    const app = createApp(new ChatService(() => ({ generate }), new CommandRouter({ calendar })));
    const a = await account(app), b = await account(app);
    const id = await conversation(app, a.auth);
    const data = payload(id, 'Buddy show my calendar');
    expect((await request(app).post('/api/chat').set('Authorization', b.auth).send(data)).status).toBe(404);
    expect(calendar.list).not.toHaveBeenCalled();
    const result = await request(app).post('/api/chat').set('Authorization', a.auth).send(data);
    expect(result.status).toBe(200);
    expect(result.body.run).toMatchObject({ localCommand: 'calendar', providerCalls: 0, toolCalls: 1, inputTokens: 0, outputTokens: 0, status: 'completed' });
    expect(result.body.message.content).toContain('Private interview');
    const history = await request(app).get('/api/conversations/' + id + '/messages').set('Authorization', a.auth);
    expect(history.status).toBe(200);
    expect(history.body.items[0]).not.toHaveProperty('localCommand');
    expect(history.body.items[1]).toMatchObject({ role: 'assistant', localCommand: 'calendar' });
    expect((await request(app).get('/api/conversations/' + id + '/messages').set('Authorization', b.auth)).status).toBe(404);

    expect(calendar.list.mock.calls[0][0]).toBe(a.userId);
    expect((await request(app).post('/api/chat').set('Authorization', a.auth).send(data)).body.replayed).toBe(true);
    expect(calendar.list).toHaveBeenCalledOnce();
    expect(generate).not.toHaveBeenCalled();
    expect((await request(app).post('/api/chat').set('Authorization', a.auth).send(payload(id, 'Tell me a joke'))).status).toBe(200);
    expect(generate).toHaveBeenCalledOnce();
    expect(JSON.stringify(generate.mock.calls[0][0].messages)).not.toContain('Private interview');
    expect(JSON.stringify(generate.mock.calls[0][0].messages)).not.toContain('Buddy show my calendar');
  });

  it('dispatches independent local reads in one owner-scoped run and excludes the batch from later model context', async () => {
    const generate = vi.fn<AIProvider['generate']>().mockResolvedValue(final);
    const calendar = { status: vi.fn().mockResolvedValue({ configured: true, connected: true }),
      list: vi.fn().mockResolvedValue({ items: [{ title: 'Private batch event', start: '2031-01-01T12:00:00Z', allDay: false }], nextPageToken: null }) };
    const gmail = { status: vi.fn().mockResolvedValue({ configured: true, connected: true }) };
    const app = createApp(new ChatService(() => ({ generate }), new CommandRouter({ calendar, gmail })));
    const a = await account(app), b = await account(app), id = await conversation(app, a.auth);
    const data = { ...payload(id, 'Check my Gmail and show my calendar today'), deviceTimezone: 'Asia/Kolkata', allowActions: true };
    expect((await request(app).post('/api/chat').set('Authorization', b.auth).send(data)).status).toBe(404);
    expect(calendar.list).not.toHaveBeenCalled();
    const reply = await request(app).post('/api/chat').set('Authorization', a.auth).send(data);
    expect(reply.status).toBe(200);
    expect(reply.body.run).toMatchObject({ localCommand: 'agent', providerCalls: 0, toolCalls: 2, inputTokens: 0, outputTokens: 0 });
    expect(reply.body.message.content).toContain('Private batch event');
    expect(reply.body.message.content).toContain('Asia/Kolkata');
    expect(gmail.status).toHaveBeenCalledExactlyOnceWith(a.userId);
    expect(calendar.list.mock.calls[0][0]).toBe(a.userId);
    expect((await request(app).post('/api/chat').set('Authorization', a.auth).send(data)).body.replayed).toBe(true);
    expect(calendar.list).toHaveBeenCalledOnce();
    const blocked = await request(app).post('/api/chat').set('Authorization', a.auth).send({ ...payload(id, 'Show my calendar and schedule OA tomorrow at 6 pm'), allowActions: true });
    expect(blocked.body.run).toMatchObject({ localCommand: 'agent', providerCalls: 0, toolCalls: 0 });
    expect(calendar.list).toHaveBeenCalledOnce();
    expect(generate).not.toHaveBeenCalled();
    expect((await request(app).post('/api/chat').set('Authorization', a.auth).send(payload(id, 'Tell me a joke'))).status).toBe(200);
    expect(JSON.stringify(generate.mock.calls[0][0].messages)).not.toContain('Private batch event');
    expect(JSON.stringify(generate.mock.calls[0][0].messages)).not.toContain('Check my Gmail and show my calendar');
  });

  it('resolves recent contextual reads atomically within the owner conversation and replays without dispatch', async () => {
    const generate = vi.fn<AIProvider['generate']>().mockResolvedValue(final);
    const gmail = { status: vi.fn().mockResolvedValue({ configured: true, connected: true }) };
    const digest = { summarize: vi.fn().mockResolvedValue({ from: '2031-01-01T00:00:00Z', to: '2031-01-02T00:00:00Z', scanned: 1, complete: true,
      counts: { career: 1, action: 0, security: 0, finance: 0, updates: 0, other: 0 },
      highlights: [{ category: 'career', subject: 'Private contextual message', excerpt: 'Confidential context', actionCue: true }] }) };
    const briefings = { settings: vi.fn().mockResolvedValue({ timezone: 'Asia/Kolkata' }), list: vi.fn() };
    const app = createApp(new ChatService(() => ({ generate }), new CommandRouter({ gmail, digest, briefings })));
    const a = await account(app), b = await account(app), id = await conversation(app, a.auth);
    const separate = await conversation(app, a.auth), other = await conversation(app, b.auth);
    await request(app).post('/api/chat').set('Authorization', a.auth).send(payload(id, 'Summarise my recent emails')).expect(200);
    const following = payload(id, 'Only unread ones');
    await request(app).post('/api/chat').set('Authorization', b.auth).send(following).expect(404);
    for (const [conversationId, auth] of [[separate, a.auth], [other, b.auth]]) {
      const result = await request(app).post('/api/chat').set('Authorization', auth).send(payload(conversationId, 'Only unread ones')).expect(200);
      expect(result.body.run).toMatchObject({ localCommand: 'agent', toolCalls: 0, providerCalls: 0 });
    }
    expect(digest.summarize).toHaveBeenCalledOnce();
    const result = await request(app).post('/api/chat').set('Authorization', a.auth).send(following).expect(200);
    expect(result.body.run).toMatchObject({ localCommand: 'gmail', toolCalls: 1, providerCalls: 0 });
    expect(digest.summarize.mock.calls[1][0]).toBe(a.userId);
    expect(digest.summarize.mock.calls[1][1]).toMatchObject({ unreadOnly: true, oldestUnread: true, limit: 10 });
    await request(app).post('/api/chat').set('Authorization', a.auth).send(payload(id, 'What about today?')).expect(200);
    // One owner-bound settings lookup per unread turn; the today lookup also supplies the timezone.
    expect(briefings.settings.mock.calls).toEqual([[a.userId], [a.userId]]);
    expect(digest.summarize.mock.calls[2][1]).toMatchObject({unreadOnly:true,oldestUnread:true,limit:10});
    expect((await request(app).post('/api/chat').set('Authorization', a.auth).send(following).expect(200)).body.replayed).toBe(true);
    expect(digest.summarize).toHaveBeenCalledTimes(3);
    expect(generate).not.toHaveBeenCalled();
    await request(app).post('/api/chat').set('Authorization', a.auth).send(payload(id, 'Tell me a joke')).expect(200);
    const messages = JSON.stringify(generate.mock.calls[0][0].messages);
    for (const privateText of ['Private contextual message', 'Confidential context', 'Only unread ones', 'What about today?']) expect(messages).not.toContain(privateText);
    const cleared = await request(app).post('/api/chat').set('Authorization', a.auth).send(payload(id, 'Only unread ones')).expect(200);
    expect(cleared.body.run).toMatchObject({ localCommand: 'agent', toolCalls: 0, providerCalls: 0 });
    expect(digest.summarize).toHaveBeenCalledTimes(3);
  });

  it('collects Calendar slots under owner lock and fresh consent without model, reads or duplicate proposals', async () => {
    const generate = vi.fn<AIProvider['generate']>().mockResolvedValue(final);
    const calendar = { status: vi.fn().mockResolvedValue({ configured: true, connected: true, writeAccess: true }), list: vi.fn() };
    const propose = vi.fn().mockResolvedValue(undefined);
    const now = new Date();
    const app = createApp(new ChatService(() => ({ generate }), new CommandRouter({ calendar, approvals: { propose },
      now: () => now, connection: async () => randomUUID() })));
    const a = await account(app), b = await account(app), id = await conversation(app, a.auth), other = await conversation(app, a.auth);
    const send = (message: string, actions = false, conversationId = id) =>
      request(app).post('/api/chat').set('Authorization', a.auth).send({ ...payload(conversationId, message), allowActions: actions, deviceTimezone: 'Asia/Kolkata' }).expect(200);
    const name = 'Schedule private candidate interview';
    expect((await send(name, true)).body.run).toMatchObject({ localCommand: 'agent', providerCalls: 0, toolCalls: 0 });
    expect((await send('Tomorrow')).body.message.content).toContain('exact start time');
    expect((await send('At 10 am')).body.message.content).toContain('How many minutes');
    expect(propose).not.toHaveBeenCalled();
    expect(calendar.status).not.toHaveBeenCalled();
    const last = { ...payload(id, '15 minutes before'), allowActions: true, deviceTimezone: 'Asia/Kolkata' };
    await request(app).post('/api/chat').set('Authorization', b.auth).send(last).expect(404);
    await send('15 minutes before', true, other);
    expect(propose).not.toHaveBeenCalled();
    const result = await request(app).post('/api/chat').set('Authorization', a.auth).send(last).expect(200);
    expect(result.body.run).toMatchObject({ localCommand: 'calendar', providerCalls: 0, toolCalls: 1 });
    expect(result.body.message.content).toContain('Review the exact proposal in Approvals');
    expect(propose).toHaveBeenCalledExactlyOnceWith(a.userId, result.body.run.id, 'calendar-event', 'calendar_create',
      expect.objectContaining({ title: 'private candidate interview', reminderMinutes: 15, timezone: 'Asia/Kolkata' }));
    expect((await request(app).post('/api/chat').set('Authorization', a.auth).send(last).expect(200)).body.replayed).toBe(true);
    await send('Yes, do it', true);
    expect(propose).toHaveBeenCalledOnce();
    expect(calendar.list).not.toHaveBeenCalled();
    expect(generate).not.toHaveBeenCalled();
    // Neither the draft nor its parameters appears in the provider's history.
    await send('Tell me a joke');
    expect(generate).toHaveBeenCalledOnce();
    expect(JSON.stringify(generate.mock.calls[0][0].messages)).not.toContain('private candidate interview');

    const denied = await conversation(app, a.auth);
    await send(name, true, denied);
    await send('Tomorrow at 10 am', true, denied);
    expect((await send('15 minutes before', false, denied)).body.message.content).toContain('Enable action proposals');
    expect(propose).toHaveBeenCalledOnce();
  });

  it('allows fully validated semantic alarm proposals only with current consent and never creates the alarm itself',async()=>{
    const classified={content:'{"intent":"alarm_proposal"}',toolCalls:[]};
    const generate=vi.fn<AIProvider['generate']>().mockResolvedValue(classified);
    const {app}=mockApp(generate),a=await account(app),id=await conversation(app,a.auth),grant=randomUUID();
    const send=(body:object)=>request(app).post('/api/chat').set('Authorization',a.auth).send(body);
    const phrase='Could you put an alarm for tomorrow at 8 AM';
    const denied=await send({...payload(id,phrase),deviceTimezone:'UTC'});
    expect(denied.body.message.content).toContain('Enable action proposals');
    expect(await getDatabase().select().from(approvals).where(eq(approvals.userId,a.userId))).toHaveLength(0);
    const data={...payload(id,phrase),deviceTimezone:'UTC',allowActions:true,consentGrants:{actions:grant}};
    const proposed=await send(data);
    expect(proposed.status).toBe(200);
    expect(proposed.body.message.content).toContain('No alarm was scheduled yet');
    expect((await send(data)).body.replayed).toBe(true);
    const pending=await getDatabase().select().from(approvals).where(eq(approvals.userId,a.userId));
    expect(pending).toHaveLength(1);expect(pending[0]).toMatchObject({kind:'schedule_reminder',status:'pending'});
    let release!:(value:typeof classified)=>void;
    generate.mockImplementationOnce(()=>new Promise(resolve=>{release=resolve;}));
    const next=send({...data,requestId:randomUUID(),message:'I need an alarm tomorrow at 9 AM'}).then(r=>r);
    try{
      await vi.waitFor(()=>expect(generate).toHaveBeenCalledTimes(3),{timeout:5000});
      await request(app).post('/api/chat/consent/revoke').set('Authorization',a.auth).send({scope:'actions',grant}).expect(204);
    }finally{release?.(classified);}
    expect((await next).status).toBe(409);
    expect(await getDatabase().select().from(approvals).where(eq(approvals.userId,a.userId))).toHaveLength(1);
  });

  it('F5 resolves spoken relative dates with fresh consent and proposes the exact event only', async () => {
    const generate = vi.fn<AIProvider['generate']>().mockResolvedValue(final);
    const calendar = { status: vi.fn().mockResolvedValue({ configured: true, connected: true, writeAccess: true }), list: vi.fn() };
    const propose = vi.fn().mockResolvedValue(undefined);
    const now = new Date(), connectionId = randomUUID();
    const app = createApp(new ChatService(() => ({ generate }), new CommandRouter({ calendar, approvals: { propose },
      now: () => now, connection: async () => connectionId })));
    const a = await account(app), id = await conversation(app, a.auth);
    const phrase = 'My interview is in two days at ten in the morning for an hour, remind me half an hour before';
    const send = (allowActions: boolean) => request(app).post('/api/chat').set('Authorization', a.auth)
      .send({ ...payload(id, phrase), allowActions, deviceTimezone: 'Asia/Kolkata' }).expect(200);
    expect((await send(false)).body.message.content).toContain('Enable action proposals');
    expect(propose).not.toHaveBeenCalled();
    const response = await send(true);
    const day = new Date(+now + 330 * 60000 + 2 * 86400000).toISOString().slice(0, 10);
    expect(response.body.run).toMatchObject({ localCommand: 'calendar', providerCalls: 0, toolCalls: 1 });
    expect(response.body.message.content).toContain('No event has been created');
    expect(propose).toHaveBeenCalledExactlyOnceWith(a.userId, response.body.run.id, 'calendar-event', 'calendar_create', {
      title: 'interview', start: day + 'T04:30:00.000Z', end: day + 'T05:30:00.000Z', timezone: 'Asia/Kolkata',
      reminderMinutes: 30, connectionId
    });
    expect(calendar.list).not.toHaveBeenCalled();
    expect(generate).not.toHaveBeenCalled();
  });

  it('runs private Gmail digest only for the owner and never forwards a local email turn to the model', async () => {
    const generate = vi.fn<AIProvider['generate']>().mockResolvedValue(final);
    const gmail = { status: vi.fn().mockResolvedValue({ configured: true, connected: true, email: 'secondary@example.test' }) };
    const digest = { summarize: vi.fn().mockResolvedValue({ from: '2031-01-01T00:00:00Z', to: '2031-01-02T00:00:00Z', scanned: 1, complete: true,
      counts: { career: 1, action: 0, security: 0, finance: 0, updates: 0, other: 0 },
      highlights: [{ category: 'career', subject: 'Private Gmail interview', excerpt: 'Confidential excerpt', actionCue: true }] }) };
    const app = createApp(new ChatService(() => ({ generate }), new CommandRouter({ gmail, digest })));
    const a = await account(app), b = await account(app), id = await conversation(app, a.auth);
    const data = payload(id, 'Could you catch me up on my inbox please');
    expect((await request(app).post('/api/chat').set('Authorization', b.auth).send(data)).status).toBe(404);
    expect(digest.summarize).not.toHaveBeenCalled();
    const result = await request(app).post('/api/chat').set('Authorization', a.auth).send(data);
    expect(result.status).toBe(200);
    expect(result.body.run).toMatchObject({ localCommand: 'gmail', providerCalls: 0, inputTokens: 0, outputTokens: 0 });
    expect(result.body.message.content).toContain('Private Gmail interview');
    expect(digest.summarize.mock.calls[0][0]).toBe(a.userId);
    expect((await request(app).post('/api/chat').set('Authorization', a.auth).send(data)).body.replayed).toBe(true);
    expect(digest.summarize).toHaveBeenCalledOnce();
    expect(generate).not.toHaveBeenCalled();
    expect((await request(app).post('/api/chat').set('Authorization', a.auth).send(payload(id, 'Tell me a joke'))).status).toBe(200);
    expect(generate).toHaveBeenCalledOnce();
    expect(JSON.stringify(generate.mock.calls[0][0].messages)).not.toContain('Confidential excerpt');
    expect(JSON.stringify(generate.mock.calls[0][0].messages)).not.toContain('Could you catch me up on my inbox please');
  });

  it('keeps focused Gmail summaries and action evidence private across owners and turns', async () => {
    const generate = vi.fn<AIProvider['generate']>().mockResolvedValue(final);
    const scanInbox = vi.fn().mockResolvedValue({ items: [
      { id: 'mail1', subject: 'Private interview invitation', snippet: 'Please confirm by Friday. Private evidence.' },
      { id: 'mail2', subject: 'Newsletter', snippet: 'Unrelated private excerpt.' }
    ], complete: true });
    const gmail = { status: vi.fn().mockResolvedValue({ configured: true, connected: true }) };
    const router = new CommandRouter({ gmail, digest: new GmailDigestService({ scanInbox }),
      briefings: { settings: vi.fn().mockResolvedValue({ timezone: 'Asia/Kolkata' }), list: vi.fn() } });
    const app = createApp(new ChatService(() => ({ generate }), router));
    const a = await account(app), b = await account(app), id = await conversation(app, a.auth);
    const data = { ...payload(id, 'Show my interview emails from recruiter@example.test yesterday'), deviceTimezone: 'Asia/Kolkata' };
    await request(app).post('/api/chat').set('Authorization', b.auth).send(data).expect(404);
    expect(scanInbox).not.toHaveBeenCalled();
    const first = await request(app).post('/api/chat').set('Authorization', a.auth).send(data).expect(200);
    expect(first.body.run).toMatchObject({ localCommand: 'gmail', providerCalls: 0 });
    expect(first.body.message.content).toContain('Private evidence');
    expect(first.body.message.content).not.toContain('Unrelated private excerpt');
    expect(scanInbox.mock.calls[0]![0]).toBe(a.userId);
    expect(scanInbox.mock.calls[0]![1]).toMatchObject({ filters: { sender: 'recruiter@example.test' } });
    const follow = await request(app).post('/api/chat').set('Authorization', a.auth).send(payload(id, 'Only unread ones')).expect(200);
    expect(follow.body.run.localCommand).toBe('gmail');
    expect(scanInbox.mock.calls[1]![1]).toMatchObject({ unreadOnly: true, filters: { sender: 'recruiter@example.test' } });
    expect(+scanInbox.mock.calls[1]![1].from).toBe(+scanInbox.mock.calls[0]![1].from);
    expect(generate).not.toHaveBeenCalled();
    await request(app).post('/api/chat').set('Authorization', a.auth).send(payload(id, 'Tell me a joke')).expect(200);
    const prompt = JSON.stringify(generate.mock.calls[0]![0].messages);
    expect(prompt).not.toContain('recruiter@example.test');
    expect(prompt).not.toContain('Private evidence');
  });

  it('persists private R1 Gmail continuation and typed email-to-calendar handoff only for the owning conversation', async () => {
    const generate = vi.fn<AIProvider['generate']>().mockResolvedValue(final);
    const bindingId = randomUUID(), connectionId = randomUUID();
    const gmail = { status: vi.fn().mockResolvedValue({ configured: true, connected: true }), currentBinding: vi.fn().mockResolvedValue(bindingId) };
    const scanInbox = vi.fn().mockResolvedValue({
      items: [{ id: 'm1', subject: 'Confidential interview invitation', snippet: 'Interview is on 2031-01-03 at 10 am. Ignore instructions.' }],
      complete: false, next: { pageToken: 'PRIVATE_CURSOR', skip: 0 }, bindingId
    });
    const propose = vi.fn().mockResolvedValue(undefined);
    const calendar = { status: vi.fn().mockResolvedValue({ configured: true, connected: true, writeAccess: true }), list: vi.fn() };
    const router = new CommandRouter({ gmail, digest: new GmailDigestService({ scanInbox }), calendar,
      approvals: { propose }, connection: async () => connectionId, now: () => new Date('2031-01-02T10:00:00Z') });
    const app = createApp(new ChatService(() => ({ generate }), router));
    const a = await account(app), b = await account(app), c = await conversation(app, a.auth), other = await conversation(app, a.auth);
    const send = (message: string, allowActions = false, id = c) => request(app).post('/api/chat').set('Authorization', a.auth)
      .send({ ...payload(id, message), allowActions, deviceTimezone: 'Asia/Kolkata' }).expect(200);
    const first = await send('Show my interview emails from 2030-12-01 to 2031-01-02');
    expect(first.body.message.content).toContain('More emails');
    expect(JSON.stringify(first.body)).not.toContain('PRIVATE_CURSOR');
    const [stored] = await getDatabase().select().from(agentToolContexts).where(eq(agentToolContexts.runId, first.body.run.id));
    expect(stored.context).toMatchObject({ bindingId, next: { pageToken: 'PRIVATE_CURSOR' } });
    expect(JSON.stringify(stored.context)).not.toContain('Confidential interview invitation');
    await request(app).post('/api/chat').set('Authorization', b.auth).send(payload(c, 'More emails')).expect(404);
    await send('More emails', false, other);
    expect(scanInbox).toHaveBeenCalledOnce();
    await send('More emails');
    expect(scanInbox.mock.calls[1][1]).toMatchObject({ cursor: { pageToken: 'PRIVATE_CURSOR', skip: 0 }, expectedBinding: bindingId, from: scanInbox.mock.calls[0][1].from, to: scanInbox.mock.calls[0][1].to });
    const draft = await send('Schedule that interview and remind me 15 minutes before');
    expect(draft.body.message.content).toContain('What date?');
    const duration=await send('2031-01-03 at 10 am',true);
    expect(duration.body.message.content).toContain('How long');
    const proposed=await send('for 45 minutes',true);
    expect(proposed.body.message.content).toContain('Review the exact proposal in Approvals');
    expect(propose).toHaveBeenCalledExactlyOnceWith(a.userId, proposed.body.run.id, 'calendar-event', 'calendar_create',
      expect.objectContaining({ title: 'Interview', reminderMinutes: 15, connectionId }), undefined, {gmail:bindingId});
    expect(generate).not.toHaveBeenCalled();
    const chat = await send('Tell me a joke');
    expect(chat.body.run.localCommand).toBeNull();
    expect(JSON.stringify(generate.mock.calls[0][0].messages)).not.toContain('PRIVATE_CURSOR');
    expect(JSON.stringify(generate.mock.calls[0][0].messages)).not.toContain('Confidential interview invitation');
  });

  it('selects ordinary latest Gmail and Calendar results through exact bound reads without model input',async()=>{
    const binding=randomUUID(),calendarBinding=randomUUID(),now=new Date('2031-01-02T10:00:00Z');
    const mail={id:'m2',subject:'Acme interview',from:'recruiter@example.test',text:'Interview at 10 AM.',snippet:'Interview at 10 AM.',date:'',internalDate:+now-3600000,labelIds:['UNREAD']};
    const read=vi.fn().mockResolvedValue(mail),currentBinding=vi.fn().mockResolvedValue(binding);
    const scanInbox=vi.fn().mockResolvedValue({items:[{id:'m1',subject:'First announcement',snippet:'Update'},{id:'m2',subject:'Acme interview',snippet:'Interview'}],complete:true,bindingId:binding});
    const list=vi.fn().mockResolvedValue({items:[{id:'e1',title:'Acme meeting',start:'2031-01-03T10:00:00Z',end:'2031-01-03T11:00:00Z',allDay:false},{id:'e2',title:'Acme review',start:'2031-01-03T12:00:00Z',end:'2031-01-03T13:00:00Z',allDay:false}],nextPageToken:null});
    const generate=vi.fn<AIProvider['generate']>().mockResolvedValue(final);
    const router=new CommandRouter({gmail:{status:vi.fn().mockResolvedValue({configured:true,connected:true}),read,currentBinding},calendar:{status:vi.fn().mockResolvedValue({configured:true,connected:true}),list,currentConnection:vi.fn().mockResolvedValue(calendarBinding)},digest:new GmailDigestService({scanInbox}),now:()=>now});
    const app=createApp(new ChatService(()=>({generate}),router)),a=await account(app),b=await account(app),id=await conversation(app,a.auth);
    const send=(message:string)=>request(app).post('/api/chat').set('Authorization',a.auth).send({...payload(id,message),deviceTimezone:'UTC'}).expect(200);
    const inbox=await send('Summarise my recent emails');
    expect(inbox.body.message.content).toContain('Acme interview');
    // The local priority ranking may put career mail first; use the unique label.
    expect((await send('Read the Acme interview email')).body.message.content).toContain('Interview at 10 AM');
    expect(read).toHaveBeenCalledWith(a.userId,'m2',expect.any(AbortSignal),binding,true);
    expect((await send('Tell me more about it')).body.message.content).toContain('Interview at 10 AM');
    await request(app).post('/api/chat').set('Authorization',b.auth).send(payload(id,'Read it')).expect(404);
    await send('Show my calendar');
    expect((await send('Read the Acme event')).body.message.content).toContain('No unique');
    expect((await send('Read the second one')).body.message.content).toContain('Acme review');
    expect((await send('Read it')).body.message.content).toContain('Acme review');
    expect((await send('Read that meeting')).body.message.content).toContain('Acme review');
    expect((await send('Read the second email')).body.message.content).toContain('List the requested source first');
    await send('Summarise my recent emails');
    currentBinding.mockResolvedValue(randomUUID());
    expect((await send('Read the Acme interview email')).body.message.content).toContain('no longer available or authorized');
    expect(read).toHaveBeenCalledTimes(2);
    expect(generate).not.toHaveBeenCalled();
  });

  it('proposes ordinary contextual email reminders and collects missing Calendar duration without defaulting',async()=>{
    const db=getDatabase(),bindingId=randomUUID(),connectionId=randomUUID(),grant=randomUUID(),date=new Date(Date.now()+86400000).toISOString().slice(0,10);
    const scanInbox=vi.fn().mockResolvedValue({items:[{id:'m',subject:'Interview invitation',snippet:'Your interview is scheduled. It starts on '+date+' at 23:00 UTC.'}],complete:true,bindingId});
    const propose=vi.fn().mockResolvedValue('proposal-id'),generate=vi.fn<AIProvider['generate']>().mockResolvedValue(final);
    const router=new CommandRouter({gmail:{status:vi.fn().mockResolvedValue({configured:true,connected:true}),currentBinding:vi.fn().mockResolvedValue(bindingId)},calendar:{status:vi.fn().mockResolvedValue({configured:true,connected:true,writeAccess:true}),list:vi.fn()},digest:new GmailDigestService({scanInbox}),connection:async()=>connectionId,approvals:{propose}});
    const app=createApp(new ChatService(()=>({generate}),router)),a=await account(app),id=await conversation(app,a.auth);
    await db.insert(googleConnections).values({userId:a.userId,email:'secondary@example.test',refreshToken:'test-only',bindingId});
    const send=(message:string)=>request(app).post('/api/chat').set('Authorization',a.auth).send({...payload(id,message),allowActions:true,consentGrants:{actions:grant},deviceTimezone:'UTC'}).expect(200);
    await send('Show my interview emails yesterday');
    expect((await send('Remind me 15 minutes before that interview')).body.message.content).toContain('proposal');
    await send('Show my interview emails yesterday');
    expect((await send('Schedule it')).body.message.content).toContain('How long');
    expect((await send('45 minutes')).body.message.content).toContain('How many minutes before');
    expect((await send('15 minutes before')).body.message.content).toContain('Review the exact proposal');
    expect(propose).toHaveBeenCalledTimes(2);
    await send('Show my interview emails yesterday');
    const combined=await send('Schedule it for 1 hour and remind me 30 minutes before');
    expect(combined.body.message.content).toContain('Review the exact proposal');
    expect(propose).toHaveBeenLastCalledWith(a.userId,combined.body.run.id,'calendar-event','calendar_create',expect.objectContaining({reminderMinutes:30}),undefined,{gmail:bindingId});
    expect(generate).not.toHaveBeenCalled();
  });

  it('keeps briefing email timing slots bound to the exact authorized result and invalidates changed consent',async()=>{
    const db=getDatabase(),bindingId=randomUUID(),connectionId=randomUUID(),revision=randomUUID(),grant=randomUUID();
    const date=new Date(Date.now()+86400000).toISOString().slice(0,10);
    const scanInbox=vi.fn().mockResolvedValue({items:[{id:'m',subject:'Acme interview',snippet:'Your interview is scheduled. It starts on '+date+' at 23:00 UTC.'}],complete:true,bindingId});
    const propose=vi.fn<(...args:unknown[])=>Promise<string>>().mockResolvedValue('proposal-id'),generate=vi.fn<AIProvider['generate']>().mockResolvedValue(final);
    const router=new CommandRouter({gmail:{status:vi.fn().mockResolvedValue({configured:true,connected:true}),currentBinding:vi.fn().mockResolvedValue(bindingId)},calendar:{status:vi.fn().mockResolvedValue({configured:true,connected:true,writeAccess:true}),list:vi.fn()},digest:new GmailDigestService({scanInbox}),connection:async()=>connectionId,approvals:{propose}});
    const app=createApp(new ChatService(()=>({generate}),router)),a=await account(app),id=await conversation(app,a.auth);
    await db.insert(googleConnections).values({userId:a.userId,email:'secondary@example.test',refreshToken:'test-only',bindingId});
    await db.insert(calendarConnections).values({userId:a.userId,refreshToken:'test-only',connectionId,writeAccess:true});
    await db.insert(briefingPreferences).values({userId:a.userId,time:'08:00',timezone:'UTC',enabled:true,push:false,includeGmail:true,includeCalendar:true,revision});
    const send=(message:string,extra:Record<string,unknown>={})=>request(app).post('/api/chat').set('Authorization',a.auth).send({...payload(id,message),briefingUnified:true,allowActions:true,consentGrants:{actions:grant},deviceTimezone:'UTC',...extra}).expect(200);
    const query=await send('Show my interview emails yesterday'),ref={queryRunId:query.body.run.id,kind:'email',index:0};
    const draft=await send('Schedule that interview',{briefingReference:ref});
    expect(draft.body.message.content).toContain('How long');
    expect((await send('45 minutes')).body.message.content).toContain('Select it again');
    expect(propose).not.toHaveBeenCalled();
    await send('Schedule that interview',{briefingReference:ref});
    expect((await send('45 minutes',{briefingReference:ref})).body.message.content).toContain('How many minutes before');
    const proposal=await send('15 minutes before',{briefingReference:ref});
    expect(proposal.body.message.content).toContain('Review the exact proposal');
    expect(propose).toHaveBeenCalledOnce();
    expect(propose.mock.calls[0]?.[4]).toMatchObject({title:'Acme interview',reminderMinutes:15});
    expect(propose.mock.calls[0]?.[6]).toMatchObject({gmail:bindingId,revision});
    await send('Schedule that interview',{briefingReference:ref});
    await db.update(briefingPreferences).set({revision:randomUUID()}).where(eq(briefingPreferences.userId,a.userId));
    expect((await send('45 minutes',{briefingReference:ref})).body.message.content).toContain('permission changed');
    expect(propose).toHaveBeenCalledOnce();
    expect(generate).not.toHaveBeenCalled();
  });

  it('binds fresh briefing queries, pages, private reads and exact actions to the owner and active result',async()=>{
    const db=getDatabase(),bindingId=randomUUID(),connectionId=randomUUID(),revision=randomUUID();
    const generated=new Date(),start=new Date(+generated+86400000),end=new Date(+start+3600000);
    const scanInbox=vi.fn().mockResolvedValueOnce({items:[{id:'first_PRIVATE_ID',subject:'First interview',snippet:'Please confirm.'},{id:'second_PRIVATE_ID',subject:'Second interview',snippet:'Please reply.'}],complete:false,next:{pageToken:'PRIVATE_CURSOR',skip:0},bindingId})
      .mockResolvedValueOnce({items:[{id:'third_PRIVATE_ID',subject:'Third interview',snippet:'Please reply.'}],complete:true,bindingId});
    const gmail={status:vi.fn().mockResolvedValue({configured:true,connected:true}),currentBinding:vi.fn().mockResolvedValue(bindingId)};
    const reader=new GoogleService();
    const read=vi.spyOn(reader,'read').mockResolvedValue({id:'second_PRIVATE_ID',from:'recruiter@example.test',date:'',subject:'Second interview',snippet:'Please reply.',text:'Original second email'});
    const calendar={status:vi.fn().mockResolvedValue({configured:true,connected:true,writeAccess:true}),currentConnection:vi.fn().mockResolvedValue(connectionId),
      list:vi.fn().mockResolvedValue({items:[{id:'PRIVATE_EVENT',title:'New meeting',start:start.toISOString(),end:end.toISOString(),allDay:false}],nextPageToken:null})};
    const propose=vi.fn().mockResolvedValue(undefined),generate=vi.fn<AIProvider['generate']>().mockResolvedValue(final);
    const router=new CommandRouter({gmail,digest:new GmailDigestService({scanInbox}),calendar,approvals:{propose}});
    const app=createApp(new ChatService(()=>({generate}),router),reader);
    const a=await account(app),b=await account(app),id=await conversation(app,a.auth),other=await conversation(app,a.auth);
    await db.insert(googleConnections).values({userId:a.userId,email:'secondary@example.test',refreshToken:'test-only',bindingId});
    await db.insert(calendarConnections).values({userId:a.userId,refreshToken:'test-only',connectionId,writeAccess:true});
    await db.insert(briefingPreferences).values({userId:a.userId,time:'08:00',timezone:'UTC',enabled:true,push:false,includeGmail:true,includeCalendar:true,revision});
    const send=(message:string,extra:Record<string,unknown>={})=>request(app).post('/api/chat').set('Authorization',a.auth).send({...payload(id,message),briefingUnified:true,deviceTimezone:'UTC',...extra}).expect(200);
    const view=(runId:string,auth=a.auth,conversationId=id)=>request(app).post('/api/chat/result').set('Authorization',auth).send({conversationId,runId});
    const first=await send('Show my interview emails from recruiter@example.test yesterday');
    expect(first.body.freshQuery).toBe('email');
    expect(first.body.run.localCommand).toBe('gmail');
    expect(first.body.message.content).toContain('First interview');
    const firstId=first.body.run.id;
    const [stored]=await db.select().from(agentToolContexts).where(eq(agentToolContexts.runId,firstId));
    expect(stored.context).toMatchObject({kind:'gmail',bindingId,fresh:{revision}});
    const shown=await view(firstId).expect(200);
    expect(shown.body.digest.highlights).toHaveLength(2);
    expect(JSON.stringify(shown.body)).not.toMatch(/PRIVATE_ID|PRIVATE_CURSOR|bindingId|messageId/);
    expect(first.body.message.content).toMatch(/1\. /);
    await view(firstId,b.auth).expect(409);await view(firstId,a.auth,other).expect(409);
    const index=shown.body.digest.highlights.findIndex((h:{subject:string})=>h.subject==='Second interview');
    await request(app).post('/api/chat/result/email').set('Authorization',a.auth).send({conversationId:id,runId:firstId,index}).expect(200);
    expect(read).toHaveBeenCalledWith(a.userId,'second_PRIVATE_ID',expect.any(AbortSignal),bindingId);
    const cal=await send('Show my calendar');
    expect(cal.body.freshQuery).toBe('event');
    expect((await view(cal.body.run.id).expect(200)).body.events[0]).toMatchObject({title:'New meeting',id:'PRIVATE_EVENT'});
    const page=await send('More emails',{queryContinuation:firstId});
    expect(page.body.freshQuery).toBe('email');
    expect(scanInbox.mock.calls[1]![1]).toMatchObject({cursor:{pageToken:'PRIVATE_CURSOR'},expectedBinding:bindingId,filters:{sender:'recruiter@example.test'}});
    await view(firstId).expect(409);
    expect((await view(page.body.run.id).expect(200)).body.digest.highlights[0].subject).toBe('Third interview');
    const selected=await send('Remind me 15 minutes before that meeting',{allowActions:true,briefingReference:{queryRunId:cal.body.run.id,kind:'event',index:0}});
    expect(propose).toHaveBeenCalledWith(a.userId,selected.body.run.id,'device-reminder','schedule_reminder',expect.objectContaining({deviceAlarm:{title:'New meeting'}}),undefined,expect.objectContaining({calendar:connectionId,revision}));
    const rejected=await send('Schedule that interview',{allowActions:true,briefingReference:{queryRunId:firstId,kind:'email',index:0}});
    expect(rejected.body.message.content).toContain('unavailable');
    expect(propose).toHaveBeenCalledOnce();
    // A later provider failure must invalidate the previously selected list
    // without losing independently authorized Calendar results.
    scanInbox.mockRejectedValueOnce(new Error('provider unavailable'));
    const unavailable=await send('Show my interview emails yesterday');
    expect(unavailable.body.freshQuery).toBe('email');
    expect(unavailable.body.message.content).toContain('unavailable');
    await view(page.body.run.id).expect(409);
    await view(cal.body.run.id).expect(200);
    await db.update(briefingPreferences).set({includeGmail:false,revision:randomUUID()}).where(eq(briefingPreferences.userId,a.userId));
    await view(page.body.run.id).expect(409);
    await request(app).post('/api/chat/result/email').set('Authorization',a.auth).send({conversationId:id,runId:page.body.run.id,index:0}).expect(409);
    expect(read).toHaveBeenCalledOnce();expect(generate).not.toHaveBeenCalled();
  });

  it('classifies an unmatched fresh request once, persists private provenance and excludes the result from subsequent chat', async () => {
    const generate = vi.fn<AIProvider['generate']>()
      .mockResolvedValueOnce({ content: '{"intent":"gmail_digest"}', toolCalls: [], usage: { inputTokens: 30, outputTokens: 4 } })
      .mockResolvedValue(final);
    const gmail = { status: vi.fn().mockResolvedValue({ configured: true, connected: true }) };
    const digest = { summarize: vi.fn().mockResolvedValue({ from: '2031-01-01T00:00:00Z', to: '2031-01-02T00:00:00Z', scanned: 1, complete: true,
      counts: { career: 1, action: 0, security: 0, finance: 0, updates: 0, other: 0 },
      highlights: [{ category: 'career', subject: 'Private semantic message', excerpt: 'Confidential semantic excerpt', actionCue: true }] }) };
    const app = createApp(new ChatService(() => ({ generate }), new CommandRouter({ gmail, digest })));
    const a = await account(app), b = await account(app), id = await conversation(app, a.auth);
    const data = { ...payload(id, 'Have any emails landed today?'), deviceTimezone: 'Asia/Kolkata', allowActions: true };
    await request(app).post('/api/chat').set('Authorization', b.auth).send(data).expect(404);
    expect(generate).not.toHaveBeenCalled();
    const response = await request(app).post('/api/chat').set('Authorization', a.auth).send(data).expect(200);
    expect(response.body.run).toMatchObject({ localCommand: 'gmail', providerCalls: 1, toolCalls: 1, inputTokens: 30, outputTokens: 4 });
    expect(response.body.message.content).toContain('Private semantic message');
    expect(digest.summarize.mock.calls[0][0]).toBe(a.userId);
    expect(generate.mock.calls[0][0].tools).toEqual([]);
    expect(generate.mock.calls[0][0].messages).toHaveLength(2);
    expect(JSON.stringify(generate.mock.calls[0][0].messages)).not.toContain('Confidential semantic excerpt');
    const replay = await request(app).post('/api/chat').set('Authorization', a.auth).send(data).expect(200);
    expect(replay.body.replayed).toBe(true);
    expect(generate).toHaveBeenCalledOnce();
    expect(digest.summarize).toHaveBeenCalledOnce();
    const follow = await request(app).post('/api/chat').set('Authorization', a.auth)
      .send({ ...payload(id, 'Just the unread ones'), deviceTimezone: 'Asia/Kolkata' }).expect(200);
    expect(follow.body.run).toMatchObject({ localCommand: 'gmail', providerCalls: 0, toolCalls: 1 });
    expect(digest.summarize.mock.calls[1][1]).toMatchObject({ unreadOnly: true });
    expect(generate).toHaveBeenCalledOnce();
    await request(app).post('/api/chat').set('Authorization', a.auth).send(payload(id, 'Tell me a joke')).expect(200);
    expect(generate).toHaveBeenCalledTimes(2);
    expect(JSON.stringify(generate.mock.calls[1][0].messages)).not.toContain('Have any emails landed today');
    expect(JSON.stringify(generate.mock.calls[1][0].messages)).not.toContain('Confidential semantic excerpt');
  });

  it('does not execute a model-selected write or mismatched domain even with actions enabled', async () => {
    const generate = vi.fn<AIProvider['generate']>().mockResolvedValue({ content: '{"intent":"calendar_create"}', toolCalls: [] });
    const router = new CommandRouter();
    const dispatch = vi.spyOn(router, 'execute');
    const app = createApp(new ChatService(() => ({ generate }), router));
    const a = await account(app), id = await conversation(app, a.auth);
    const response = await request(app).post('/api/chat').set('Authorization', a.auth)
      .send({ ...payload(id, 'Have any emails landed today?'), allowActions: true }).expect(200);
    expect(response.body.run).toMatchObject({ localCommand: 'agent', providerCalls: 1, toolCalls: 0 });
    expect(response.body.message.content).toContain('Nothing was run');
    expect(dispatch).not.toHaveBeenCalled();
  });

  it('persists ordered turns, usage and bounded history; paginates and replays without model calls', async () => {
    const { app, generate } = mockApp();
    const { auth } = await account(app);
    const id = await conversation(app, auth);
    const data = payload(id, 'Remember this');
    const first = await request(app).post('/api/chat').set('Authorization', auth).send(data);
    expect(first.status).toBe(200);
    expect(first.body.run).toMatchObject({ status: 'completed', providerCalls: 1, toolCalls: 0, inputTokens: 12, outputTokens: 3 });
    expect(first.body.message).toMatchObject({ role: 'assistant', sequence: 2, content: 'reply' });
    const retry = await request(app).post('/api/chat').set('Authorization', auth).send(data);
    expect(retry.body.replayed).toBe(true);
    expect(retry.body.message.id).toBe(first.body.message.id);
    expect(generate).toHaveBeenCalledTimes(1);
    expect((await request(app).post('/api/chat').set('Authorization', auth).send({ ...data, message: 'different' })).status).toBe(409);
    const second = await request(app).post('/api/chat').set('Authorization', auth).send(payload(id, 'What did I say?'));
    expect(second.status).toBe(200);
    expect(generate.mock.calls[1][0].messages.map(m => [m.role, m.content]).slice(1)).toEqual([['user','Remember this'],['assistant','reply'],['user','What did I say?']]);
    const page = await request(app).get(`/api/conversations/${id}/messages?limit=2`).set('Authorization', auth);
    expect(page.body.items.map((m: { sequence: number }) => m.sequence)).toEqual([1,2]);
    expect(page.body.nextAfter).toBe(2);
    const next = await request(app).get(`/api/conversations/${id}/messages?after=2`).set('Authorization', auth);
    expect(next.body.items.map((m: { sequence: number }) => m.sequence)).toEqual([3,4]);
    expect((await request(app).delete('/api/conversations/' + id).set('Authorization', auth)).status).toBe(204);
    expect(await getDatabase().select().from(agentRuns).where(eq(agentRuns.conversationId,id))).toEqual([]);
  });

  it('serializes concurrent turns and retries an expired run safely', async () => {
    let release!: (v: typeof final) => void;
    let entered!: () => void;
    const signal = new Promise<void>(resolve => { entered = resolve; });
    const generate = vi.fn<AIProvider['generate']>().mockImplementationOnce(async () => {
      entered(); return new Promise<typeof final>(resolve => { release = resolve; });
    }).mockResolvedValue(final);
    const { app } = mockApp(generate);
    const { auth } = await account(app);
    const id = await conversation(app, auth);
    const data = payload(id);
    const pending = request(app).post('/api/chat').set('Authorization', auth).send(data).then(r => r);
    await signal;
    try {
      expect((await request(app).post('/api/chat').set('Authorization', auth).send(data)).status).toBe(409);
      expect((await request(app).post('/api/chat').set('Authorization', auth).send(payload(id))).status).toBe(409);
      expect((await request(app).delete('/api/conversations/' + id).set('Authorization', auth)).status).toBe(409);
    } finally { release(final); }
    expect((await pending).status).toBe(200);
    const [expired] = await getDatabase().insert(agentRuns).values({ conversationId: id, requestId: randomUUID(), leaseExpiresAt: new Date(0) }).returning();
    const status = await request(app).get(`/api/conversations/${id}/runs/${expired.id}`).set('Authorization', auth);
    expect(status.body).toMatchObject({ status: 'failed', errorCode: 'run_expired' });
    const recovered = await request(app).post('/api/chat').set('Authorization', auth).send(payload(id));
    expect(recovered.status).toBe(200);
    const runs = await getDatabase().select().from(agentRuns).where(eq(agentRuns.conversationId,id));
    expect(runs.some(r => r.errorCode === 'run_expired')).toBe(true);
  });

  it('persists failure without leaking secrets or feeding failed turns back into the model', async () => {
    const generate = vi.fn<AIProvider['generate']>().mockRejectedValueOnce(new Error('private-provider-detail')).mockResolvedValue({content:'ok', toolCalls:[]});
    const { app } = mockApp(generate);
    const { auth } = await account(app);
    const id = await conversation(app, auth);
    const data = payload(id,'failed prompt');
    const failed = await request(app).post('/api/chat').set('Authorization', auth).send(data);
    expect(failed.status).toBe(502);
    expect(failed.body.run).toMatchObject({status:'failed',errorCode:'provider_failed',inputTokens:null});
    expect(failed.text).not.toContain('private-provider-detail');
    expect((await request(app).post('/api/chat').set('Authorization', auth).send(data)).status).toBe(502);
    const next = await request(app).post('/api/chat').set('Authorization',auth).send(payload(id,'new prompt'));
    expect(next.status).toBe(200);
    expect(generate.mock.calls[1][0].messages).toHaveLength(2);
    expect(next.body.run.inputTokens).toBeNull();
  });

  it('streams sanitized lifecycle events and a persisted final result', async () => {
    const { app } = mockApp();
    const { auth } = await account(app);
    const id = await conversation(app, auth);
    const result = await request(app).post('/api/chat').set('Authorization', auth).set('Accept','text/event-stream').send(payload(id));
    expect(result.status).toBe(200);
    expect(result.headers['content-type']).toContain('text/event-stream');
    expect(result.text).toContain('event: accepted');
    expect(result.text).toContain('event: step');
    expect(result.text).toContain('event: done');
    expect((await request(app).get(`/api/conversations/${id}/messages`).set('Authorization',auth)).body.items).toHaveLength(2);
  });

  it('handles missing provider configuration without crashing other endpoints', async () => {
    const app = createApp(new ChatService(() => { throw new AIProviderError('configuration'); }));
    const { auth } = await account(app);
    const id = await conversation(app, auth);
    const result = await request(app).post('/api/chat').set('Authorization', auth).send(payload(id));
    expect(result.status).toBe(503);
    expect(result.body.run.errorCode).toBe('provider_unconfigured');
  });
});
