import express from 'express';
import request from 'supertest';
import { createBriefingsRouter } from '../../src/routes/briefings.routes';
import { errorHandler } from '../../src/middleware/error.middleware';
import { signAccessToken } from '../../src/utils/jwt';
import { randomUUID } from 'node:crypto';
import { afterAll, afterEach, describe, expect, it, vi } from 'vitest';
import { and, eq, inArray } from 'drizzle-orm';
import { getDatabase, closeDatabase } from '../../src/db/client';
import { backgroundJobs, discoveredJobs, googleConnections, refreshTokens, users,dailyBriefings,briefingPreferences } from '../../src/db/schema';
import { BriefingRepository } from '../../src/briefings/repository';
import { beginRun,createConversation,finishRun } from '../../src/repositories/conversation.repository';
import { gmailResultContext,freshGmailContext } from '../../src/agents/tool-context';
import { JobRepository } from '../../src/jobs/repository';
const repo = new BriefingRepository(), jobs = new JobRepository();
const ids: string[] = [];
const before = new Date('2031-01-02T07:59:00Z'), due = new Date('2031-01-02T08:00:00Z');
const config = { enabled: true, time: '08:00', timezone: 'UTC', push: false };
async function account() {
  const id = randomUUID(); ids.push(id);
  await getDatabase().insert(users).values({ id, email: id + '@example.org', passwordHash: 'test' });
  await getDatabase().insert(googleConnections).values({ userId: id, email: id + '@example.org', bindingId: randomUUID(), refreshToken: 'test-only' });
  return id;
}
async function scheduled(userId: string) {
  return getDatabase().select().from(backgroundJobs).where(and(eq(backgroundJobs.userId, userId), eq(backgroundJobs.kind, 'briefing')));
}
describe('briefing persistence', () => {
  afterEach(async () => { if (ids.length) await getDatabase().delete(users).where(inArray(users.id, ids.splice(0))); });
  afterAll(closeDatabase);
  it('binds semantic and selected email reads to the owner snapshot, checks consent after provider completion and rejects arbitrary content fields',async()=>{
    const a=await account(),b=await account();
    const auth=async(userId:string)=>{
      const familyId=randomUUID();
      await getDatabase().insert(refreshTokens).values({userId,familyId,tokenHash:randomUUID(),expiresAt:new Date(Date.now()+3600000)});
      return 'Bearer '+signAccessToken(userId,familyId);
    };
    const aa=await auth(a),bb=await auth(b);
    const {bindingId}=await repo.incrementalState(a);
    await repo.configure(a,{...config,includeGmailDigest:true},before);
    const settings=(await repo.freshSettings(a))!;
    const slot='manual-'+randomUUID(), key={day:'2031-01-02',slot};
    const digest={from:before.toISOString(),to:due.toISOString(),scanned:1,complete:true,counts:{career:1,action:0,security:0,finance:0,updates:0,other:0},
      highlights:[{category:'career' as const,subject:'Private interview',excerpt:'Private excerpt',actionCue:true,messageId:'mail-1'}]};
    await repo.storeManual(a,{...key,revision:settings.revision},{sourceStatus:'available',emails:[],truncated:false,gmailDigest:digest,gmailBindingId:bindingId},due);
    const classifier=vi.fn().mockResolvedValue({intent:'detail',target:{kind:'email',selector:'number',index:0}});
    const reader={read:vi.fn().mockResolvedValue({id:'mail-1',from:'hr@example.org',subject:'Interview',date:'',text:'Original body',snippet:''})};
    const app=express();app.use(express.json());app.use('/briefings',createBriefingsRouter(repo,()=>true,undefined,undefined,classifier,reader));app.use(errorHandler);
    const post=(path:string,token:string,body:object)=>request(app).post('/briefings/'+path).set('Authorization',token).send(body);
    expect((await post('access',aa,key)).body).toMatchObject({gmail:true,calendar:false});
    expect((await post('access',bb,key)).status).toBe(409);
    const input={snapshot:key,question:'Read the first email',consent:true,sources:[{kind:'email',count:1,matches:[]}]};
    expect((await post('resolve',bb,input)).status).toBe(409);
    expect((await post('resolve',aa,{...input,sources:[{...input.sources[0],excerpt:'Private excerpt'}]})).status).toBe(400);
    expect(classifier).not.toHaveBeenCalled();
    expect((await post('resolve',aa,input)).status).toBe(200);
    expect(JSON.stringify(classifier.mock.calls)).not.toContain('Private excerpt');
    expect((await post('email',bb,{snapshot:key,index:0})).status).toBe(409);
    expect((await post('email',aa,{snapshot:key,index:1})).status).toBe(404);
    expect((await post('email',aa,{snapshot:key,index:0})).body.text).toBe('Original body');
    expect(reader.read).toHaveBeenCalledExactlyOnceWith(a,'mail-1',expect.any(AbortSignal),bindingId);
    reader.read.mockImplementationOnce(async()=>{
      await repo.configure(a,{...config,includeGmailDigest:false},due);
      return {id:'mail-1',subject:'Interview',snippet:'',text:'DO NOT RETURN',from:'',date:''};
    });
    const denied=await post('email',aa,{snapshot:key,index:0});
    expect(denied.status).toBe(409);expect(JSON.stringify(denied.body)).not.toContain('DO NOT RETURN');
    expect((await post('resolve',aa,input)).status).toBe(409);
    await repo.clear(a);
    expect((await post('access',aa,key)).status).toBe(409);
  });
  it('authorizes semantic descriptors against fresh results independently of the older snapshot and rechecks after classification',async()=>{
    const owner=await account(),db=getDatabase(),familyId=randomUUID();
    await db.insert(refreshTokens).values({userId:owner,familyId,tokenHash:randomUUID(),expiresAt:new Date(Date.now()+3600000)});
    const auth='Bearer '+signAccessToken(owner,familyId);
    const {bindingId}=await repo.incrementalState(owner);
    await repo.configure(owner,{...config,includeGmailDigest:true},before);
    const settings=(await repo.freshSettings(owner))!;
    const key={day:'2031-01-02',slot:'manual-'+randomUUID()};
    const digest={from:before.toISOString(),to:due.toISOString(),scanned:1,complete:true,bindingId,counts:{career:1,action:0,security:0,finance:0,updates:0,other:0},
      highlights:[{category:'career' as const,subject:'Private new interview',excerpt:'Fresh excerpt',actionCue:true,messageId:'mail-1'}]};
    await repo.storeManual(owner,{...key,revision:settings.revision},{sourceStatus:'available',emails:[],truncated:false,gmailDigest:digest,gmailBindingId:bindingId},due);
    await db.update(dailyBriefings).set({gmailBindingId:randomUUID()}).where(eq(dailyBriefings.userId,owner));
    const conversationId=(await createConversation(db,owner)).id;
    const run=await beginRun(db,owner,conversationId,randomUUID(),'Show interview emails',false,false,'gmail',false,false,true,undefined,undefined,undefined,{sessionId:familyId});
    const context=freshGmailContext(gmailResultContext(digest,{from:before,to:due})!,digest,settings.revision);
    await finishRun(db,owner,conversationId,run.run.id,{status:'completed',content:'Fresh results'},{providerCalls:0,toolCalls:1,inputTokens:0,outputTokens:0},undefined,context,'email');
    const classifier=vi.fn().mockResolvedValue({intent:'detail',target:{kind:'email',selector:'matched'}});
    const app=express();app.use(express.json());app.use('/briefings',createBriefingsRouter(repo,()=>true,undefined,undefined,classifier));app.use(errorHandler);
    const input={snapshot:key,question:'Tell me about the interview',consent:true,sources:[{kind:'email',count:1,matches:[0]}],queryContext:{conversationId,email:run.run.id}};
    const post=(body:object)=>request(app).post('/briefings/resolve').set('Authorization',auth).send(body);
    const {queryContext,...old}=input;
    await post(old).expect(409);
    await post({...input,sources:[{kind:'email',count:2,matches:[1]}]}).expect(409);
    await post({...input,queryContext:{...queryContext,conversationId:randomUUID()}}).expect(409);
    const otherFamily=randomUUID();
    await db.insert(refreshTokens).values({userId:owner,familyId:otherFamily,tokenHash:randomUUID(),expiresAt:new Date(Date.now()+3600000)});
    await request(app).post('/briefings/resolve').set('Authorization','Bearer '+signAccessToken(owner,otherFamily)).send(input).expect(409);
    expect(classifier).not.toHaveBeenCalled();
    await post(input).expect(200);
    expect(classifier).toHaveBeenCalledExactlyOnceWith(old);
    classifier.mockImplementationOnce(async()=>{
      await db.update(briefingPreferences).set({revision:randomUUID(),includeGmail:false}).where(eq(briefingPreferences.userId,owner));
      return {intent:'detail',target:{kind:'email',selector:'matched'}};
    });
    await post(input).expect(409);
  });
  it('commits incremental processing only with the saved snapshot and fences concurrent runs and other mailboxes',async()=>{
    const user=await account(), other=await account();
    await repo.configure(user,{...config,includeGmailDigest:true,incrementalGmailBatch:5},before);
    const settings=await repo.freshSettings(user);
    const {bindingId}=await repo.incrementalState(user);
    const batch={bindingId,items:[],ids:['id-a'],previouslyReviewed:0,complete:false,cursor:{start:10,end:100}};
    const data={sourceStatus:'available' as const,emails:[],truncated:true};
    const input={day:'2031-01-02',slot:'manual-'+randomUUID(),revision:settings!.revision};
    const [saved, racing]=await Promise.all([repo.storeManual(user,input,data,due,{batch}),repo.storeManual(user,{...input,slot:'manual-'+randomUUID()},data,due,{batch})]);
    expect([saved,racing].filter(Boolean)).toHaveLength(1);
    expect(await repo.knownUnread(user,bindingId,['id-a'])).toEqual(new Set(['id-a']));
    expect(await repo.knownUnread(other,bindingId,['id-a'])).toEqual(new Set());
    expect((await repo.incrementalState(user)).checkpoint?.cursor).toEqual(batch.cursor);
    await repo.clear(user);
    expect(await repo.knownUnread(user,bindingId,['id-a'])).toEqual(new Set());
    expect((await repo.incrementalState(user)).checkpoint).toBeUndefined();
  });
  it('keeps scanned but omitted mail pending and acknowledges only displayed highlights under current consent',async()=>{
    const owner=await account(),other=await account();
    await repo.configure(owner,{...config,includeGmailDigest:true,incrementalGmailBatch:5},before);
    const revision=(await repo.freshSettings(owner))!.revision;
    const {bindingId}=await repo.incrementalState(owner);
    const key={day:'2031-01-02',slot:'manual-'+randomUUID()};
    const digest={from:before.toISOString(),to:due.toISOString(),scanned:2,complete:true,counts:{career:1,action:0,security:0,finance:0,updates:0,other:1},
      highlights:[{category:'career' as const,subject:'Interview',excerpt:'',actionCue:true,messageId:'shown'}]};
    const batch={bindingId,items:[],ids:['shown','omitted','security'],redactedIds:['security'],previouslyReviewed:0,complete:true,cursor:{start:100,end:100}};
    await repo.storeManual(owner,{...key,revision},{sourceStatus:'available',emails:[],truncated:true,gmailBindingId:bindingId,gmailDigest:digest,incrementalReview:{previouslyReviewed:0,newReviewed:2,sweepComplete:true}},due,{batch});
    expect(await repo.unpresentedUnread(owner,bindingId,5)).toEqual(['omitted','shown']);
    expect(await repo.unpresentedUnread(other,bindingId,5)).toEqual([]);
    await expect(repo.acknowledgeGmailHighlights(other,key,[0])).rejects.toThrow();
    await expect(repo.acknowledgeGmailHighlights(owner,key,[1])).rejects.toThrow();
    await Promise.all([repo.acknowledgeGmailHighlights(owner,key,[0]),repo.acknowledgeGmailHighlights(owner,key,[0])]);
    expect(await repo.presentedCount(owner,bindingId,['shown','omitted'])).toBe(1);
    expect(await repo.unpresentedUnread(owner,bindingId,5)).toEqual(['omitted']);
    await repo.configure(owner,{...config,includeGmailDigest:true,incrementalGmailBatch:5},due);
    await expect(repo.acknowledgeGmailHighlights(owner,key,[0])).rejects.toThrow();
    await repo.clear(owner);
    await expect(repo.acknowledgeGmailHighlights(owner,key,[0])).rejects.toThrow();
  });
  it('resumes a saved aggregate inbox window without broadening the scope, and binds replay to the snapshot',async()=>{
    const owner=await account(),other=await account();
    await repo.configure(owner,{...config,includeGmailDigest:true,includeExtendedGmailDigest:true},before);
    const pref=(await repo.freshSettings(owner))!,{bindingId}=await repo.incrementalState(owner);
    const key={day:'2031-01-02',slot:'manual-'+randomUUID()};
    const digest={from:before.toISOString(),to:due.toISOString(),scanned:12,complete:true,counts:{career:1,action:0,security:0,finance:0,updates:11,other:0},
      highlights:[{category:'career' as const,subject:'Interview',excerpt:'',actionCue:true,messageId:'shown'}]};
    await repo.storeManual(owner,{...key,revision:pref.revision},{sourceStatus:'available',emails:[],truncated:true,gmailBindingId:bindingId,gmailDigest:digest},due);
    const db=getDatabase(),chat=await createConversation(db,owner),requestId=randomUUID();
    const started=await beginRun(db,owner,chat.id,requestId,'More emails',false,false,null,true,false,true,undefined,'UTC',undefined,undefined,key);
    expect(started.replayed).toBe(false);
    if(started.replayed)throw Error('expected new run');
    expect(started.plan).toMatchObject({kind:'single',command:{kind:'gmail',continuation:{bindingId,sourceRevision:pref.revision,window:{from:digest.from,to:digest.to,presentationLimit:10},next:{pageToken:null,skip:0,reviewedHashes:[expect.stringMatching(/^[a-f0-9]{64}$/)]}}}});
    await finishRun(db,owner,chat.id,started.run.id,{status:'completed',content:'Page'},{providerCalls:0,toolCalls:1,inputTokens:0,outputTokens:0});
    expect((await beginRun(db,owner,chat.id,requestId,'More emails',false,false,null,true,false,true,undefined,'UTC',undefined,undefined,key)).replayed).toBe(true);
    await expect(beginRun(db,owner,chat.id,requestId,'More emails',false,false,null,true,false,true,undefined,'UTC',undefined,undefined,{...key,slot:'08:00'})).rejects.toThrow();
    const otherChat=await createConversation(db,other);
    const denied=await beginRun(db,other,otherChat.id,randomUUID(),'More emails',false,false,null,true,false,true,undefined,'UTC',undefined,undefined,key);
    expect(denied).toMatchObject({replayed:false,plan:{kind:'clarify'}});
    await repo.clear(owner);
    expect(await beginRun(db,owner,chat.id,randomUUID(),'More emails',false,false,null,true,false,true,undefined,'UTC',undefined,undefined,key)).toMatchObject({replayed:false,plan:{kind:'clarify'}});
  });
  it('schedules once under concurrent dispatchers, saves once, and isolates and deletes history', async () => {
    const user = await account(), other = await account();
    expect((await repo.configure(user, config, before)).nextRunAt).toEqual(due);
    await Promise.all([repo.schedule(due), repo.schedule(due)]);
    const [row, duplicate] = await scheduled(user); expect(row).toBeTruthy(); expect(duplicate).toBeUndefined();
    expect((await repo.settings(user)).nextRunAt?.toISOString()).toBe('2031-01-03T08:00:00.000Z');
    const job = (await jobs.claim({ id: row.id, attempt: 1 }, due))!;
    const setting = (await repo.active(job))!;
    const data = { sourceStatus: 'available' as const, emails: [], truncated: false };
    expect(await repo.store(job, setting, data, due)).toBe(true);
    expect(await repo.store(job, setting, data, due)).toBe(false);
    expect(await repo.list(user)).toHaveLength(1);
    expect(await repo.list(other)).toEqual([]);
    await repo.clear(user);
    expect(await repo.active(job)).toBeNull();
    expect(await repo.list(user)).toEqual([]);
    expect((await repo.settings(user)).enabled).toBe(false);
  });
  it('persists separate same-day slots, prevents concurrent duplication, isolates saved jobs and invalidates queued slots', async () => {
    const user = await account(), other = await account();
    const midday = new Date('2031-01-02T12:00:00Z'), evening = new Date('2031-01-02T18:00:00Z');
    await getDatabase().insert(discoveredJobs).values([user,other].map((userId,i)=>({userId,key:'greenhouse:example:123',provider:'greenhouse' as const,board:'example',company:'Example',title:i?'Private other role':'Engineer',location:'Remote',url:'https://job-boards.greenhouse.io/example/jobs/123',observedAt:before,discoveredAt:before})));
    expect(await repo.recentJobs(user,due)).toEqual({jobs:[{title:'Engineer',company:'Example',location:'Remote'}],truncated:false});
    await repo.configure(user,{...config,includeGmail:false,includeJobs:true,times:['08:00','12:00','18:00']},before);
    for (const at of [due,midday]) {
      await Promise.all([repo.schedule(at),repo.schedule(at)]);
      const row = (await scheduled(user)).find(j => +j.scheduledAt === +at)!;
      const job = (await jobs.claim({id:row.id,attempt:1},at))!;
      const setting = (await repo.active(job))!;
      const data = {sourceStatus:'not_requested' as const,emails:[],truncated:false,jobsStatus:'available' as const,jobs:[{title:'Engineer',company:'Example',location:'Remote'}]};
      expect(await repo.store(job,setting,data,at)).toBe(true);
      expect(await repo.store(job,setting,data,at)).toBe(false);
    }
    expect((await repo.list(user)).map(b=>b.slot)).toEqual(['12:00','08:00']);
    expect(await repo.list(other)).toEqual([]);
    expect((await repo.settings(user)).nextRunAt).toEqual(evening);
    await repo.schedule(evening); const pending = (await scheduled(user)).find(j=>+j.scheduledAt===+evening)!;
    await repo.clear(user); expect(await repo.active(pending)).toBeNull();
    expect(await repo.list(user)).toEqual([]);
  });
  it('defaults to metadata-only and isolates opted-in digest snapshots, clearing consent with history', async () => {
    const user = await account(), other = await account();
    expect((await repo.configure(user, config, before)).includeGmailDigest).toBe(false);
    expect((await repo.configure(user, { ...config, includeGmailDigest: true }, before)).includeExtendedGmailDigest).toBe(false);
    expect((await repo.configure(user, { ...config, includeGmailDigest: true, includeExtendedGmailDigest: true }, before)).includeExtendedGmailDigest).toBe(true);
    await repo.schedule(due);
    const [row] = await scheduled(user);
    const job = (await jobs.claim({ id: row.id, attempt: 1 }, due))!;
    const setting = (await repo.active(job))!;
    expect(setting.includeGmailDigest).toBe(true);
    expect(setting.includeExtendedGmailDigest).toBe(true);
    const gmailDigest = { from: before.toISOString(), to: due.toISOString(), scanned: 1, complete: true,
      counts: { career: 1, action: 0, security: 0, finance: 0, updates: 0, other: 0 },
      highlights: [{ category: 'career' as const, subject: 'Private interview', excerpt: 'Confirm', actionCue: true }] };
    expect(await repo.store(job, setting, { sourceStatus: 'available', emails: [], truncated: false, gmailDigest }, due)).toBe(true);
    expect((await repo.list(user))[0].gmailDigest).toEqual(gmailDigest);
    expect(await repo.list(other)).toEqual([]);
    await repo.clear(user);
    expect((await repo.settings(user)).includeGmailDigest).toBe(false);
    expect((await repo.settings(user)).includeExtendedGmailDigest).toBe(false);
    expect(await repo.active(job)).toBeNull();
    expect(await repo.list(user)).toEqual([]);
  });
  it('invalidates running work when consent changes and skips stale schedules', async () => {
    const user = await account(); await repo.configure(user, config, before);
    await repo.schedule(due); const [row] = await scheduled(user);
    const job = (await jobs.claim({ id: row.id, attempt: 1 }, due))!;
    const setting = (await repo.active(job))!;
    await repo.configure(user, { ...config, enabled: false }, due);
    expect(await repo.store(job, setting, { sourceStatus: 'available', emails: [], truncated: false }, due)).toBe(false);
    const other = await account(); await repo.configure(other, config, before);
    await repo.schedule(new Date('2031-01-03T16:00:00Z'));
    expect(await scheduled(other)).toEqual([]);
    expect((await repo.settings(other)).nextRunAt?.toISOString()).toBe('2031-01-04T08:00:00.000Z');
  });
});
