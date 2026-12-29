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
