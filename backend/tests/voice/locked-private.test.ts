import express from 'express';
import request from 'supertest';
import { generateKeyPairSync, sign } from 'node:crypto';
import { describe, it, expect, vi } from 'vitest';
import { LockedVoiceService } from '../../src/voice/locked-voice';
import { privateProofMessage, type PrivateScope, type PrivateKind } from '../../src/voice/private-authorization';
import { PrivateReadService, type PrivateSources } from '../../src/voice/private-read';
import { createLockedVoiceRouter } from '../../src/routes/locked-voice.routes';
import { errorHandler } from '../../src/middleware/error.middleware';

function key() {
  const pair = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
  return { publicKey: pair.publicKey.export({type:'spki',format:'der'}).toString('base64url'),
    proof: (parent: string, nonce: string) => sign('sha256', Buffer.from(privateProofMessage(parent,nonce)),pair.privateKey).toString('base64url') };
}
function fixture(scopes: PrivateScope[] = ['email','event','alarm','reminder','call','memory']) {
  let now = Date.parse('2026-12-30T02:00:00Z');
  const active = vi.fn().mockResolvedValue(true);
  const generate = vi.fn().mockRejectedValue(new Error('Private read must not use AI'));
  const binding = vi.fn().mockResolvedValue('gmail-binding');
  const scan = vi.fn().mockResolvedValue({items:[{id:'a',subject:'Interview',snippet:'Tomorrow at 10 AM'},{id:'b',subject:'Assessment',snippet:'Due Friday'},{id:'c',subject:'OTP 123456',snippet:'Verification code'}],bindingId:'gmail-binding',complete:false,next:{pageToken:'next',skip:0}});
  const read = vi.fn().mockImplementation(async (_owner,id) => ({id,from:'recruiter@example.org',subject:id==='b'?'Assessment':'OTP 123456',text:id==='b'?'Due Friday':'Verification code 123456',snippet:''}));
  const calendarBinding = vi.fn().mockResolvedValue('calendar-binding');
  const calendar = vi.fn().mockResolvedValue({items:[{id:'event',title:'Dentist',start:'2026-12-30T09:00:00Z',end:'2026-12-30T10:00:00Z',allDay:false}]});
  const reminders = vi.fn().mockResolvedValue([{id:'reminder',at:'2026-12-30T12:00:00Z'}]);
  const listMemory = vi.fn().mockResolvedValue([{id:'memory',title:'Study plan'}]);
  const getMemory = vi.fn().mockResolvedValue({title:'Study plan',content:'Study graphs'});
  const sources = {gmail:{currentBinding:binding,scanInbox:scan,read},calendar:{currentConnection:calendarBinding,list:calendar},
    reminders:{pendingReminders:reminders},memory:{list:listMemory,get:getMemory}} as unknown as PrivateSources;
  const privateRead = new PrivateReadService(sources);
  const service = new LockedVoiceService(() => ({generate}),active,()=>now,undefined,undefined,privateRead);
  const registered = key();
  const issue = (owner = 'owner', family = 'family') => service.issue(owner,family,{autoRearm:true,minutes:30,chargingOnly:false,tools:{web:false,calendar:false,timezone:'Asia/Kolkata'},privateReads:{publicKey:registered.publicKey,scopes}}).token;
  const parent = issue();
  const authorize = async (token = parent) => {
    const challenge = await service.privateChallenge(token);
    return (await service.authorizePrivate(token,challenge.nonce,registered.proof(token,challenge.nonce))).token;
  };
  return {service,parent,issue,authorize,registered,active,generate,binding,scan,read,calendarBinding,calendar,reminders,listMemory,getMemory,
    advance:(ms:number)=>{now+=ms;}};
}
describe('authenticated private locked voice', () => {
  it('revokes only the matching owner/family private Memory lease, including an in-flight read',async()=>{
    const f=fixture(['memory']);
    const token=await f.authorize();
    let release!:(value:{id:string;title:string}[])=>void;
    f.listMemory.mockImplementationOnce(()=>new Promise(resolve=>{release=resolve;}));
    f.service.revokeConsent('other','family','memory');
    const pending=f.service.privateAnswer(f.parent,token,'Show my saved memories');
    const rejected=expect(pending).rejects.toMatchObject({status:401});
    await vi.waitFor(()=>expect(f.listMemory).toHaveBeenCalledOnce());
    f.service.revokeConsent('owner','family','memory');
    release([{id:'private',title:'Private note'}]);
    await rejected;
    await expect(f.service.privateAnswer(f.parent,token,'Show my saved memories')).rejects.toMatchObject({status:401});
    expect(f.generate).not.toHaveBeenCalled();
  });
  it('requires ordinary account registration and a parent-bound one-use proof on the HTTP routes', async () => {
    const f=fixture();
    const app=express();app.use(express.json());app.use('/voice',createLockedVoiceRouter(f.service));app.use(errorHandler);
    const bearer='Bearer '+f.parent;
    expect((await request(app).post('/voice/lease').set('Authorization',bearer).send({consent:true})).status).toBe(401);
    const challenge=await request(app).post('/voice/private/challenge').set('Authorization',bearer).send({});
    expect(challenge.status).toBe(200);expect(challenge.headers['cache-control']).toBe('no-store');
    const nonce=challenge.body.nonce;
    expect((await request(app).post('/voice/private/authorize').set('Authorization',bearer).send({nonce,proof:key().proof(f.parent,nonce)})).status).toBe(401);
    expect((await request(app).post('/voice/private/authorize').set('Authorization',bearer).send({nonce,proof:f.registered.proof(f.parent,nonce)})).status).toBe(401);
    const privateToken=await f.authorize();
    const reply=await request(app).post('/voice/private/answer').set('Authorization',bearer).send({privateToken,question:'Check unread emails'});
    expect(reply.status).toBe(200);expect(reply.body.reply).toContain('Assessment');
    expect(reply.body.reply).not.toContain('123456');
    expect((await request(app).post('/voice/private/answer').set('Authorization','Bearer '+privateToken).send({privateToken,question:'Check unread emails'})).status).toBe(401);
    expect((await request(app).post('/voice/answer').set('Authorization',bearer).send({question:'Tell me more'})).status).toBe(401);
    expect(f.generate).not.toHaveBeenCalled();
  });
  it('rejects a proof for another parent, expiry, replacement and an inactive refresh family', async () => {
    const f=fixture();const other=f.issue('other','other-family');
    const a=await f.service.privateChallenge(f.parent);
    const b=await f.service.privateChallenge(other);
    await expect(f.service.authorizePrivate(other,b.nonce,f.registered.proof(f.parent,b.nonce))).rejects.toMatchObject({status:401});
    f.advance(61_000);
    await expect(f.service.authorizePrivate(f.parent,a.nonce,f.registered.proof(f.parent,a.nonce))).rejects.toMatchObject({status:401});
    const privateToken=await f.authorize();f.advance(121_000);
    await expect(f.service.privateAnswer(f.parent,privateToken,'Check Gmail')).rejects.toMatchObject({status:401});
    const second=await f.authorize();f.issue();
    await expect(f.service.privateAnswer(f.parent,second,'Check Gmail')).rejects.toMatchObject({status:401});
    const otherToken=await f.authorize(other);f.active.mockResolvedValue(false);
    await expect(f.service.privateAnswer(other,otherToken,'Check Gmail')).rejects.toMatchObject({status:401});
    expect(f.scan).not.toHaveBeenCalled();
  });
  it('keeps numbered references, details, redaction and pagination within one authorized current source', async () => {
    const f=fixture();const t=await f.authorize();
    const answer=(q:string)=>f.service.privateAnswer(f.parent,t,q);
    expect((await answer('Show unread emails')).reply).toContain('1. Interview');
    expect(f.scan).toHaveBeenCalledWith('owner',expect.objectContaining({oldestUnread:true,unreadOnly:true,limit:5,expectedBinding:'gmail-binding'}),expect.anything(),expect.any(Function));
    expect((await answer('Read the second email')).reply).toContain('Due Friday');
    expect(f.read).toHaveBeenCalledWith('owner','b',expect.anything(),'gmail-binding');
    expect((await answer('Tell me more about that')).reply).toContain('Due Friday');
    expect((await answer('Read third email')).reply).not.toContain('123456');
    await answer('What other unread emails do I have?');
    expect(f.scan.mock.calls.at(-1)?.[1].cursor).toEqual({pageToken:'next',skip:0});
    expect((await answer('What is my next meeting?')).reply).toContain('Dentist');
    expect((await answer('Tell me more')).reply).toContain('Dentist');
    expect((await answer('Read second email')).reply).toContain('Due Friday');
    await expect(answer('Tell me more')).rejects.toMatchObject({status:401});
    expect(f.generate).not.toHaveBeenCalled();
  });
  it('routes a natural last-month email query only inside the authorized Gmail scope',async()=>{
    const f=fixture(['email']),token=await f.authorize();
    await f.service.privateAnswer(f.parent,token,'Show interview emails from last month');
    expect(f.scan).toHaveBeenCalledWith('owner',expect.objectContaining({from:new Date('2026-10-31T18:30:00Z'),to:new Date('2026-11-30T18:30:00Z'),historical:true,expectedBinding:'gmail-binding'}),expect.anything(),expect.any(Function));
    expect(f.generate).not.toHaveBeenCalled();
  });
  it('binds a historical filtered inbox query and its cursor to the authenticated owner', async () => {
    const f=fixture(['email','event']); const token=await f.authorize();
    const answer=(q:string)=>f.service.privateAnswer(f.parent,token,q);
    expect((await answer('Show unread emails from recruiter@example.org between 2026-12-01 and 2026-12-03')).reply).toContain('recruiter@example.org');
    const query=f.scan.mock.calls[0][1];
    expect(query).toMatchObject({from:new Date('2026-11-30T18:30:00Z'),to:new Date('2026-12-03T18:30:00Z'),filters:{sender:'recruiter@example.org'},historical:true,oldestUnread:true});
    expect((await answer('Tell me more about the assessment email')).reply).toContain('Due Friday');
    await answer('What is my next meeting?');
    await answer('More emails');
    expect(f.scan.mock.calls.at(-1)?.[1]).toMatchObject({...query,cursor:{pageToken:'next',skip:0}});
    f.read.mockResolvedValueOnce({id:'b',from:'different@example.org',subject:'Assessment',text:'private',snippet:''});
    expect((await answer('Read second email')).reply).toContain('no longer matches');
    expect((await answer('Show emails from recruiter')).reply).toContain('No broader private query');
    expect(f.scan).toHaveBeenCalledTimes(2);
    expect(f.generate).not.toHaveBeenCalled();
  });
  it('pages both halves of a Calendar provider page, revalidates the selected page and rejects ambiguous labels', async () => {
    const f=fixture(['event']); const token=await f.authorize();
    const answer=(q:string)=>f.service.privateAnswer(f.parent,token,q);
    const event=(id:number,title:string)=>({id:String(id),title,start:'2026-12-15T09:00:00Z',end:'2026-12-15T10:00:00Z',allDay:false});
    const first={items:Array.from({length:10},(_,i)=>event(i,i<2?'Interview':'Meeting '+i)),nextPageToken:'second'};
    const second={items:[event(11,'Review')]};
    f.calendar.mockImplementation(async (_o,_f,_t,page)=>page==='second'?second:first);
    expect((await answer('List Calendar events between 2026-12-10 and 2026-12-20')).reply).toContain('Interview');
    expect((await answer('Tell me more about the interview')).reply).toContain('Several items match');
    expect((await answer('Next page')).reply).toContain('Meeting 5');
    expect((await answer('Read the second meeting')).reply).toContain('Meeting 6');
    expect((await answer('Next page')).reply).toContain('Review');
    expect((await answer('Tell me more')).reply).toContain('Review');
    expect(f.calendar.mock.calls.at(-1)?.[3]).toBe('second');
    f.calendarBinding.mockResolvedValue('changed');
    expect((await answer('Read it')).reply).toContain('authorization changed');
    expect(f.generate).not.toHaveBeenCalled();
  });
  it('does not revive an old filtered source following a failed replacement and keeps local selectors scoped', async () => {
    const f=fixture(['email','call','alarm']); const token=await f.authorize();
    const answer=(q:string)=>f.service.privateAnswer(f.parent,token,q);
    await answer('Show unread emails');
    expect((await answer('Show emails from missing')).reply).toContain('No broader private query');
    expect((await answer('Read second email')).reply).toContain('List Gmail first');
    expect(await answer('Who called me?')).toMatchObject({local:{kind:'call',selector:'list'}});
    expect(await answer('List my alarms')).toMatchObject({local:{kind:'alarm',selector:'list'}});
    expect(await answer('Read second caller')).toMatchObject({local:{kind:'call',selector:'number',index:1}});
    expect(await answer('Next page')).toMatchObject({local:{kind:'call',selector:'page'}});
    expect((await answer('Call them back')).reply).toContain('read-only');
  });
  it('validates spoken sender syntax and refuses unsupported date forms rather than broadening', async () => {
    const f=fixture(['email','event']); const token=await f.authorize();
    const answer=(q:string)=>f.service.privateAnswer(f.parent,token,q);
    await answer('What emails did I receive from recruiter at example dot org yesterday?');
    expect(f.scan.mock.calls[0]?.[1]).toMatchObject({filters:{sender:'recruiter@example.org'},from:new Date('2026-12-28T18:30:00Z'),to:new Date('2026-12-29T18:30:00Z')});
    expect((await answer('Show emails in 2020')).reply).toContain('No broader');
    expect((await answer('List Calendar events during December')).reply).toContain('No broader');
    expect(f.scan).toHaveBeenCalledTimes(1);
    expect(f.calendar).not.toHaveBeenCalled();
  });
  it('encodes only a validated missed-call range, then uses local page selectors without returning history to the server', async () => {
    const f=fixture(['call','memory','reminder']); const token=await f.authorize();
    const answer=(q:string)=>f.service.privateAnswer(f.parent,token,q);
    expect(await answer('Who called me yesterday?')).toMatchObject({local:{kind:'call',selector:'list',from:Date.parse('2026-12-28T18:30:00Z'),to:Date.parse('2026-12-29T18:30:00Z'),scope:'yesterday'}});
    expect(await answer('Next page')).toEqual({reply:'Reading authorized device information.',local:{kind:'call',selector:'page'}});
    expect((await answer('Who called me between 2020-01-01 and 2025-01-01?')).reply).toContain('No broader');
    f.listMemory.mockResolvedValue(Array.from({length:7},(_,i)=>({id:'m'+i,title:'Plan '+i})));
    expect((await answer('List memories')).reply).toContain('Plan 0');
    expect((await answer('Next page')).reply).toContain('Plan 5');
    expect((await answer('Next page')).reply).toContain('No further');
    expect(f.generate).not.toHaveBeenCalled();
  });
  it('limits scopes, clears stale context on denied source or binding change, and never runs actions', async () => {
    const f=fixture(['email','call']);const t=await f.authorize();
    const answer=(q:string)=>f.service.privateAnswer(f.parent,t,q);
    expect((await answer('Check my calendar')).reply).toContain('not authorized');
    expect(f.calendar).not.toHaveBeenCalled();
    await answer('Check unread emails');f.binding.mockResolvedValue('changed');
    expect((await answer('second email')).reply).toContain('authorization changed');
    expect(f.read).not.toHaveBeenCalled();
    expect((await answer('Read it')).reply).toContain('name one private source');
    expect(await answer('Who called me?')).toMatchObject({local:{kind:'call',selector:'list'}});
    expect(await answer('Read the first one')).toMatchObject({local:{kind:'call',selector:'number',index:0}});
    expect((await answer('Call them back')).reply).toContain('read-only');
    expect(f.generate).not.toHaveBeenCalled();
  });
  it('invalidates the private capability and selections when resuming public voice after a call', async () => {
    const f=fixture(['email']);const token=await f.authorize();
    await f.service.privateAnswer(f.parent,token,'List unread emails');
    await f.service.resetConversation(f.parent,true);
    await expect(f.service.privateAnswer(f.parent,token,'Read second email')).rejects.toMatchObject({status:401});
    const fresh=await f.authorize();
    expect((await f.service.privateAnswer(f.parent,fresh,'Read second email')).reply).toContain('List Gmail first');
    expect(f.read).not.toHaveBeenCalled();
  });
  it('fences concurrent and revoked in-flight requests, and resets without retaining private context', async () => {
    const f=fixture();const t=await f.authorize();
    let resolve!: (v:unknown)=>void;
    f.scan.mockImplementationOnce(()=>new Promise(r=>{resolve=r;}));
    const read=f.service.privateAnswer(f.parent,t,'Check Gmail');
    await vi.waitFor(()=>expect(resolve).toBeTypeOf('function'));
    await expect(f.service.privateAnswer(f.parent,t,'Check Calendar')).rejects.toMatchObject({status:429});
    f.active.mockResolvedValue(false);resolve({items:[{id:'a',subject:'Private',snippet:''}],complete:true});
    await expect(read).rejects.toMatchObject({status:401});
    f.active.mockResolvedValue(true);const parent=f.issue();const next=await f.authorize(parent);
    expect((await f.service.privateAnswer(parent,next,'Check saved memories')).reply).toContain('Study plan');
    expect((await f.service.privateAnswer(parent,next,'Tell me more')).reply).toContain('Study graphs');
    expect((await f.service.privateAnswer(parent,next,'List reminders')).reply).toContain('Buddy reminders');
    await f.service.resetConversation(parent);
    await expect(f.service.privateAnswer(parent,next,'Tell me more')).rejects.toMatchObject({status:401});
    const reset=await f.authorize(parent);
    expect((await f.service.privateAnswer(parent,reset,'Tell me more')).reply).toContain('name one private source');
    expect(f.generate).not.toHaveBeenCalled();
  });
  it('cannot grant private reads through the ordinary public bearer or register an invalid key or duplicate scopes',async()=>{
    const f=fixture();
    const ordinary=f.service.issue('ordinary','family').token;
    await expect(f.service.privateChallenge(ordinary)).rejects.toMatchObject({status:401});
    for(const scopes of [[],['email','email']] as PrivateKind[][]) {
      expect(()=>f.service.issue('other','family',{autoRearm:false,minutes:15,chargingOnly:false,tools:{web:false,calendar:false,timezone:'UTC'},privateReads:{publicKey:f.registered.publicKey,scopes}})).toThrow();
    }
    expect(()=>f.service.issue('other','family',{autoRearm:false,minutes:15,chargingOnly:false,tools:{web:false,calendar:false,timezone:'UTC'},privateReads:{publicKey:'x'.repeat(120),scopes:['email']}})).toThrow();
  });
});

describe('private recurring-alarm authorization', () => {
  it('separates edit scope from read scope and validates only capability tokens on the wire', async () => {
    const read = fixture(['alarm']);
    await expect(read.service.privateAlarmEditTurn(read.parent, await read.authorize())).rejects.toMatchObject({status:401});
    const f = fixture(['alarm_edit']); const token = await f.authorize();
    const app=express(); app.use(express.json()); app.use('/voice',createLockedVoiceRouter(f.service)); app.use(errorHandler);
    const turn=(body:object, bearer=f.parent)=>request(app).post('/voice/private/alarm-edit/turn').set('Authorization','Bearer '+bearer).send(body);
    expect((await turn({privateToken:token,title:'Secret alarm',rule:{}})).status).toBe(400);
    expect((await turn({privateToken:token},token)).status).toBe(401);
    const ok=await turn({privateToken:token});
    expect(ok.status).toBe(200); expect(ok.body).toEqual({authorized:true}); expect(ok.headers['cache-control']).toBe('no-store');
    expect((await f.service.privateAnswer(f.parent,token,'Check unread emails')).reply).toMatch(/authoriz|scope/i);
    expect(f.scan).not.toHaveBeenCalled(); expect(f.generate).not.toHaveBeenCalled();
  });
  it('shares the bounded private budget and clears authorization on call recovery, replacement and revocation',async()=>{
    const f=fixture(['alarm_edit','email']); const token=await f.authorize();
    const other=f.issue('other','other-family'); const otherToken=await f.authorize(other);
    await expect(f.service.privateAlarmEditTurn(other,token)).rejects.toMatchObject({status:401});
    await f.service.privateAnswer(f.parent,token,'Show unread emails');
    for(let i=0;i<7;i++) await f.service.privateAlarmEditTurn(f.parent,token);
    await expect(f.service.privateAlarmEditTurn(f.parent,token)).rejects.toMatchObject({status:401});
    await f.service.resetConversation(other,true);
    await expect(f.service.privateAlarmEditTurn(other,otherToken)).rejects.toMatchObject({status:401});
    const fresh=await f.authorize(other); f.advance(121_000);
    await expect(f.service.privateAlarmEditTurn(other,fresh)).rejects.toMatchObject({status:401});
    const next=await f.authorize(other); f.active.mockResolvedValue(false);
    await expect(f.service.privateAlarmEditTurn(other,next)).rejects.toMatchObject({status:401});
    expect(f.generate).not.toHaveBeenCalled();
  });
  it('does not send public edit commands or stray confirmations to the model',async()=>{
    const f=fixture(['alarm_edit']);
    for (const q of ['Update my morning alarm to 7 AM','Move my alarm to 9 AM','Confirm alarm change','Confirm alarm cancellation']) {
      expect(await f.service.answerResult(f.parent,q)).toMatchObject({requiresUnlock:true});
    }
    expect(f.generate).not.toHaveBeenCalled();
  });
});

it('retains explicit timezone-aware historical calendar weeks and private Gmail date filters',async()=>{
 const f=fixture(['email','event']);const token=await f.authorize();
 const answer=(q:string)=>f.service.privateAnswer(f.parent,token,q);
 await answer('Show emails from recruiter@example.org last week');
 expect(f.scan.mock.calls[0]?.[1]).toMatchObject({filters:{sender:'recruiter@example.org'},from:new Date('2026-12-20T18:30:00Z'),to:new Date('2026-12-27T18:30:00Z')});
 await answer('List Calendar events last month');
 expect(f.calendar.mock.calls[0]?.slice(1,3)).toEqual([new Date('2026-10-31T18:30:00Z'),new Date('2026-11-30T18:30:00Z')]);
 await answer('List Calendar events next week');
 expect(f.calendar.mock.calls[1]?.slice(1,3)).toEqual([new Date('2027-01-03T18:30:00Z'),new Date('2027-01-10T18:30:00Z')]);
 await answer('List Calendar events last year');
 expect(f.calendar.mock.calls[2]?.slice(1,3)).toEqual([new Date('2024-12-31T18:30:00Z'),new Date('2025-12-31T18:30:00Z')]);
 await answer('Show emails last Monday');
 expect(f.scan.mock.calls[1]?.[1]).toMatchObject({from:new Date('2026-12-27T18:30:00Z'),to:new Date('2026-12-28T18:30:00Z')});
 expect(f.generate).not.toHaveBeenCalled();
});
