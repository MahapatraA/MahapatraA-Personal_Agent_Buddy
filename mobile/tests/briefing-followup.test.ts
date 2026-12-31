import { describe, expect, it, vi } from 'vitest';
import { briefingFollowup } from '../src/briefing-followup';
import type { Briefing, ChatResult } from '../src/api';
const item: Briefing = { localDate: '2031-01-02', slot: '08:00', generatedAt: '2031-01-02T08:00:00Z', sourceStatus: 'available',
  emails: [{ id: 'x', from: 'private sender', subject: 'Private subject', date: 'today' }], truncated: false, gmailDigest: null,
  calendarStatus: 'not_requested', events: [], calendarTruncated: false };
const result = { run: { status: 'completed' }, message: { content: 'Hello' }, replayed: false } as ChatResult;
function fixture() {
  let id: string | undefined;
  return { current: vi.fn(() => true), conversationId: () => id, create: vi.fn(async () => ({ id: 'conversation' })),
    remember: vi.fn((value: string) => { id = value; }), chat: vi.fn(async () => result),
    requestId: () => 'request', timezone: () => 'Asia/Kolkata' };
}
describe('briefing follow-up routing', () => {
  it('answers local topics repeatedly, and never sends briefing data even with AI consent', async () => {
    const f = fixture();
    expect(await briefingFollowup(item, 'Buddy, summarise my latest emails', true, f)).toMatchObject({kind:'local', text: expect.stringContaining('Private subject')});
    expect(await briefingFollowup(item, 'What is my schedule?', true, f)).toMatchObject({kind:'local'});
    expect(await briefingFollowup(item, 'End briefing', true, f)).toEqual({kind:'stop'});
    expect(f.create).not.toHaveBeenCalled(); expect(f.chat).not.toHaveBeenCalled();
  });
  it('requires explicit consent for general questions, and sends only the utterance with actions and memory off', async () => {
    const f = fixture();
    expect(await briefingFollowup(item, 'What is Taj Mahal?', false, f)).toEqual({kind:'draft',text:'What is Taj Mahal?'});
    expect(f.chat).not.toHaveBeenCalled();
    expect(await briefingFollowup(item, 'What is Taj Mahal?', true, f)).toEqual({kind:'ai',text:'Hello'});
    expect(await briefingFollowup(item, 'Tell me more', true, f)).toEqual({kind:'ai',text:'Hello'});
    expect(f.create).toHaveBeenCalledOnce();
    expect(f.chat).toHaveBeenLastCalledWith({conversationId:'conversation',requestId:'request',message:'Tell me more',useMemory:false,allowActions:false,deviceTimezone:'Asia/Kolkata',briefingUnified:true});
    expect(JSON.stringify(f.chat.mock.calls)).not.toContain('Private subject');
  });
  it('does not send after revocation during conversation creation', async () => {
    const f = fixture(); f.create.mockImplementation(async () => { f.current.mockReturnValue(false); return {id:'old'}; });
    expect(await briefingFollowup(item, 'Question', true, f)).toEqual({kind:'stale'});
    expect(f.chat).not.toHaveBeenCalled(); expect(f.remember).not.toHaveBeenCalled();
  });
  it('does not read late, replayed or incomplete AI results', async () => {
    const f = fixture(); f.chat.mockImplementationOnce(async () => { f.current.mockReturnValue(false); return result; });
    expect(await briefingFollowup(item, 'Question', true, f)).toEqual({kind:'stale'});
    f.current.mockReturnValue(true); f.chat.mockResolvedValueOnce({...result,replayed:true});
    expect(await briefingFollowup(item, 'Question', true, f)).toEqual({kind:'unavailable'});
  });
});

describe('R2 interactive briefing action mode', () => {
  it('sends only the exact utterance to the scoped local route, not briefing content or memory', async () => {
    const f = fixture();
    f.chat.mockResolvedValueOnce({ ...result, run: { ...result.run, id: 'action-run' } });
    expect(await briefingFollowup(item, 'Remind me to check interview in 30 minutes', false, f, true)).toEqual({kind:'action',text:'Hello',runId:'action-run'});
    expect(f.chat).toHaveBeenCalledExactlyOnceWith({conversationId:'conversation',requestId:'request',message:'Remind me to check interview in 30 minutes',useMemory:false,allowActions:true,deviceTimezone:'Asia/Kolkata',briefingActionOnly:true});
    expect(JSON.stringify(f.chat.mock.calls)).not.toContain('Private subject');
    expect(await briefingFollowup(item, 'End briefing', false, f, true)).toEqual({kind:'stop'});
  });
  it('does not expose late results after the action session ends', async () => {
    const f=fixture();f.chat.mockImplementationOnce(async()=>{f.current.mockReturnValue(false);return result;});
    expect(await briefingFollowup(item,'Set an alarm in 30 minutes',false,f,true)).toEqual({kind:'stale'});
  });
});

it('unifies optional AI, exact proposal scope and memory without sharing the briefing', async () => {
  const f = fixture();
  await briefingFollowup(item,'Set an alarm in 30 minutes',false,f,true);
  expect(await briefingFollowup(item,'What is the Taj Mahal?',true,f,true,true)).toEqual({kind:'ai',text:'Hello'});
  expect(f.create).toHaveBeenCalledOnce();
  expect(f.chat).toHaveBeenLastCalledWith({conversationId:'conversation',requestId:'request',message:'What is the Taj Mahal?',useMemory:true,allowActions:true,deviceTimezone:'Asia/Kolkata',briefingUnified:true});
  expect(JSON.stringify(f.chat.mock.calls)).not.toContain('Private subject');
});


it('answers email-detail questions against the accepted snapshot without sending private context', async () => {
  const f = fixture();
  const snapshot = {...item, gmailDigest: { from:item.generatedAt, to:item.generatedAt, scanned:60, complete:false,
    counts:{career:10,action:2,security:0,finance:0,updates:0,other:48}, highlights:[
      {category:'career' as const,subject:'Interview invitation',excerpt:'Check the original email',actionCue:true, actions:[{kind:'interview' as const,evidence:'Interview invitation'}]},
      {category:'other' as const, subject:'Other mail',excerpt:'Other text',actionCue:false}
    ]}};
  expect(await briefingFollowup(snapshot,'Any interview emails today?',true,f)).toMatchObject({kind:'local',text:expect.stringContaining('Interview invitation')});
  expect(await briefingFollowup(snapshot,'Read email highlight two',true,f)).toMatchObject({kind:'local',text:expect.stringContaining('Other mail')});
  expect(await briefingFollowup(snapshot,'Which emails need action?',true,f)).toMatchObject({kind:'local',text:expect.stringContaining('Interview invitation')});
  expect(await briefingFollowup(snapshot,'Read remaining email highlights',true,f)).toMatchObject({kind:'local',text:expect.stringContaining('Other messages may match')});
  expect(f.chat).not.toHaveBeenCalled(); expect(f.create).not.toHaveBeenCalled();
});

it('recovers a completed replay only for an explicitly retained request UUID',async()=>{
  const f=fixture();
  f.chat.mockResolvedValueOnce({...result,replayed:true});
  expect(await briefingFollowup(item,'Question',true,{...f,recovering:true})).toEqual({kind:'ai',text:'Hello'});
});

it('uses the server-confirmed query identity and sends only the explicit continuation reference',async()=>{
 const f=fixture();
 f.chat.mockResolvedValueOnce({...result,run:{...result.run,id:'new-run',localCommand:'calendar'},freshQuery:'event'});
 expect(await briefingFollowup(item,'More events',true,f,true,false,undefined,true,'prior-run')).toEqual({kind:'action',text:'Hello',runId:'new-run',query:{kind:'event',runId:'new-run'}});
 expect(f.chat).toHaveBeenCalledExactlyOnceWith({conversationId:'conversation',requestId:'request',message:'More events',useMemory:false,allowActions:true,deviceTimezone:'Asia/Kolkata',queryContinuation:'prior-run',briefingUnified:true});
});

it('returns a draft continuation flag only for the exact reference and echoes that reference on a slot turn',async()=>{
 const f=fixture(),ref={queryRunId:'latest-query',kind:'email' as const,index:1};
 f.chat.mockResolvedValueOnce({...result,emailDraftPending:true});
 expect(await briefingFollowup(item,'Schedule that interview',true,f,true,false,ref)).toMatchObject({emailDraftPending:true});
 await briefingFollowup(item,'45 minutes',true,f,true,false,ref);
 expect(f.chat).toHaveBeenLastCalledWith(expect.objectContaining({message:'45 minutes',briefingReference:ref,allowActions:true}));
 const unrelated=fixture();unrelated.chat.mockResolvedValueOnce({...result,emailDraftPending:true});
 expect(await briefingFollowup(item,'Hello',true,unrelated,true)).not.toHaveProperty('emailDraftPending');
});

it('retains user-authored contextual action slots and restores pending flag in action-only mode', async()=>{
 const {contextualActionIntent}=await import('../src/briefing-followup');
 expect(contextualActionIntent('Schedule it for 1 hour and remind me 30 minutes before')).toMatchObject({mode:'calendar'});
 expect(contextualActionIntent('Remind me 1 hour before it')).toMatchObject({mode:'reminder'});
 expect(contextualActionIntent('Schedule it for 45 minutes and send an email')).toBeNull();
 const f=fixture(),ref={day:'2031-01-02',slot:'08:00',index:0,kind:'email' as const};
 f.chat.mockResolvedValueOnce({...result,emailDraftPending:true});
 expect(await briefingFollowup(item,'Schedule that interview',false,f,true,false,ref)).toMatchObject({emailDraftPending:true});
});

it('preserves voice timing corrections and the exact email reference without copying the snapshot',async()=>{
 const {contextualActionIntent,emailSlot}=await import('../src/briefing-followup');
 const ref={kind:'email' as const,index:0,day:item.localDate,slot:'08:00'};
 const f=fixture();
 expect(contextualActionIntent('Could you put that interview on my calendar?')).toMatchObject({mode:'calendar',kind:'interview'});
 const text='Actually tomorrow at 10 AM UTC for half an hour and alert me 15 minutes before';
 expect(emailSlot(text)).toBe(true);
 expect(emailSlot('read another email')).toBe(false);
 await briefingFollowup(item,text,true,f,true,false,ref);
 expect(f.chat).toHaveBeenCalledWith(expect.objectContaining({message:text,allowActions:true,briefingReference:ref}));
 expect(JSON.stringify(f.chat.mock.calls)).not.toContain('Private subject');
});
