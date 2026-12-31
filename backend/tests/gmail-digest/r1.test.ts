import { describe, expect, it, vi } from 'vitest';
import { planRequest, planMarker } from '../../src/agents/planner';
import { planWithContext, CONTEXT_TTL_MS, type ContextTurn } from '../../src/agents/context';
import { CommandRouter } from '../../src/agents/commands';
import { gmailResultContext } from '../../src/agents/tool-context';
import { historyWindow } from '../../src/integrations/gmail-digest/history';
import { scanInboxPages, inboxQuery } from '../../src/integrations/gmail-digest/scan';
import { ExpiredInboxCursor } from '../../src/integrations/gmail-digest/incremental';
import { buildDigest } from '../../src/integrations/gmail-digest/digest';

const now = new Date('2031-01-02T10:00:00Z');
const from = new Date('2031-01-01T10:00:00Z');
const bindingId = '00000000-0000-4000-8000-000000000001';
const mail = (id: string, subject = 'Interview invitation', snippet = 'Interview is on 2031-01-03 at 10 am.') =>
  ({ id, subject, snippet, from: 'secondary@example.org', date: '', text: 'PRIVATE BODY' });
const window = { from, to: now, unreadOnly: true };
const makeResult = (count = 1) => gmailResultContext(buildDigest({
  items: Array.from({ length: count }, (_, i) => mail(String(i))), complete: false,
  next: { pageToken: 'private-next', skip: 0 }, bindingId
}, from, now), window, 'interview')!;
const turn = (content: string, localCommand: string | null, fields: Partial<ContextTurn> = {}): ContextTurn => ({
  content, localCommand, status: 'completed', finishedAt: now, ...fields
});

describe('R1 historical, account-bound and cross-tool context', () => {
  it.each([
    ['Summarize emails from 2030-12-01 to 2030-12-31', { start: '2030-12-01', end: '2030-12-31' }],
    ['Show my unread interview emails between 2030-12-01 and 2030-12-31', { start: '2030-12-01', end: '2030-12-31' }],
    ['Show my emails since 2030-12-01', { start: '2030-12-01' }],
    ['Show my emails on 2030-12-01', { start: '2030-12-01', end: '2030-12-01' }],
    ['Show my emails from last 30 days', { days: 30 }]
  ])('parses explicit history: %s', (message, history) => {
    expect(planRequest(message)).toMatchObject({ kind: 'single', command: { kind: 'gmail', history } });
  });
  it('honors an explicitly all-date inbox request without changing recent or today', () => {
    expect(planRequest('Summarise all my emails')).toEqual({ kind: 'single', command: { kind: 'gmail', scope: 'recent', allHistory: true } });
    expect(planRequest('Summarise all my unread emails today')).toEqual({ kind: 'single', command: { kind: 'gmail', scope: 'unreadToday' } });
    expect(planRequest('Summarise my recent emails')).toEqual({ kind: 'single', command: { kind: 'gmail', scope: 'recent' } });
  });
  it('rejects invalid dates, injection, inverted or excessive history; uses local-day boundaries', () => {
    for (const text of ['Show my emails from 2030-02-30 to 2030-03-01', 'Show my emails from 2030-12-02 to 2030-12-01',
      'Show my emails from last 99999 days', 'Show my emails since 2030-12-01 OR in:trash', 'Show today’s emails since 2030-12-01'])
      expect(planRequest(text).kind).toBe('clarify');
    const w = historyWindow({ start: '2030-12-01', end: '2030-12-31' }, now, 'Asia/Kolkata')!;
    expect(w.from.toISOString()).toBe('2030-11-30T18:30:00.000Z');
    expect(w.to.toISOString()).toBe('2030-12-31T18:30:00.000Z');
    expect(inboxQuery({ ...w, historical: true })).toContain('after:' + +w.from/1000);
    expect(historyWindow({ start: '2031-01-03' }, now, 'Asia/Kolkata')).toBeNull();
    expect(historyWindow({ start: '2020-01-01', end: '2030-01-01' }, now, 'Asia/Kolkata')).not.toBeNull();
    expect(planRequest('Show my emails from last 999 days')).toMatchObject({ kind: 'single', command: { history: { days: 999 } } });
    const dst = historyWindow({ start: '2030-03-10', end: '2030-03-10' }, now, 'America/New_York')!;
    expect(+dst.to - +dst.from).toBe(23 * 3600000);
  });
  it('continues a capped scan from the exact cursor without skipping the rest of a partially consumed page', async () => {
    const search = vi.fn().mockImplementation(async (_query, token) => token === 'next'
      ? { items: [mail('6'), mail('7')], nextPageToken: null }
      : { items: ['1','2','3','4','5'].map(id => mail(id)), nextPageToken: 'next' });
    const signal = new AbortController().signal;
    const first = await scanInboxPages(search, { ...window, limit: 3 }, signal);
    expect(first.items.map(m => m.id)).toEqual(['1','2','3']);
    expect(first.next).toEqual({ pageToken: null, skip: 3 });
    const second = await scanInboxPages(search, { ...window, limit: 3, cursor: first.next }, signal);
    expect(second.items.map(m => m.id)).toEqual(['4','5','6']);
    const third = await scanInboxPages(search, { ...window, limit: 3, cursor: second.next }, signal);
    expect(third.items.map(m => m.id)).toEqual(['7']);
    expect(third.complete).toBe(true);
    expect(search.mock.calls.every(call => call[0] === search.mock.calls[0][0])).toBe(true);
  });
  it('uses only the latest completed local result for continuation and never includes snippets or email subjects in context', () => {
    const result = makeResult();
    const previous = turn('Show my interview emails', 'gmail', { toolContext: result });
    expect(JSON.stringify(result)).not.toContain('Interview invitation');
    expect(JSON.stringify(result)).not.toContain('PRIVATE BODY');
    expect(planWithContext('More emails', [previous], now)).toEqual({ kind: 'single', command: { kind: 'gmail', continuation: result } });
    for (const turns of [[], [turn(previous.content, 'gmail')], [{ ...previous, status: 'failed' }],
      [{ ...previous, finishedAt: new Date(+now - CONTEXT_TTL_MS - 1) }], [previous, turn('Reset task context', 'agent')]])
      expect(planWithContext('More emails', turns, now).kind).toBe('clarify');
  });
  it('transfers an evidenced interview type, requires user-authored timing and fresh action permission; blocks account switching', async () => {
    const previous = turn('Show my interview emails', 'gmail', { toolContext: makeResult() });
    const request = 'Schedule that interview and remind me 15 minutes before';
    const draft = planWithContext(request, [previous], now);
    expect(draft).toMatchObject({ kind: 'clarify', content: expect.stringContaining('What date?') });
    const dateDraft=turn('Tomorrow at 10 am','agent');
    expect(planWithContext(dateDraft.content,[previous,turn(request,planMarker(draft))],now)).toMatchObject({kind:'clarify',content:expect.stringContaining('How long')});
    const completed = planWithContext('for 45 minutes', [previous, turn(request, planMarker(draft)),dateDraft], now);
    expect(completed).toMatchObject({ kind: 'single', command: { kind: 'calendar', sourceBinding: bindingId, eventRequest: expect.stringContaining('15 minutes before') } });
    if (completed.kind !== 'single' || completed.command.kind !== 'calendar') throw Error('Expected calendar');
    const propose = vi.fn().mockResolvedValue(undefined), currentBinding = vi.fn().mockResolvedValue(bindingId);
    const router = new CommandRouter({ now: () => now,
      gmail: { status: vi.fn(), currentBinding },
      calendar: { status: vi.fn().mockResolvedValue({ configured: true, connected: true, writeAccess: true }), list: vi.fn() },
      approvals: { propose }, connection: async () => bindingId });
    const run = { id: 'run', allowActions: false, deviceTimezone: 'Asia/Kolkata' };
    expect(await router.execute(completed.command, 'owner', undefined, run)).toContain('Enable action proposals');
    expect(propose).not.toHaveBeenCalled();
    currentBinding.mockResolvedValueOnce('switched');
    expect(await router.execute(completed.command, 'owner', undefined, { ...run, allowActions: true })).toContain('connection changed');
    expect(propose).not.toHaveBeenCalled();
    expect(await router.execute(completed.command, 'owner', undefined, { ...run, allowActions: true })).toContain('Review the exact proposal');
    expect(propose).toHaveBeenCalledExactlyOnceWith('owner', 'run', 'calendar-event', 'calendar_create', expect.objectContaining({ title: 'Interview', start: '2031-01-03T04:30:00.000Z', reminderMinutes: 15 }), undefined, {gmail:bindingId});
    expect(planWithContext('Schedule that interview using the email date and time in my timezone, for 45 minutes remind me 15 minutes before', [previous], now))
      .toMatchObject({ kind: 'single', command: { kind: 'calendar', sourceBinding: bindingId, eventRequest: expect.stringContaining('2031-01-03 at 10 am') } });
    expect(planWithContext(request, [], now).kind).toBe('clarify');
    expect(planWithContext(request, [turn(previous.content, 'gmail', { toolContext: makeResult(2) })], now)).toMatchObject({ kind: 'clarify', content: expect.stringContaining('Several') });
  });
});

describe('R3 consolidated historical inbox scan', () => {
  it('automatically combines multiple pages beyond 25, keeping the legacy digest bound', async () => {
    const search = vi.fn().mockImplementation(async (_q, token) => {
      const page = Number(token ?? 0);
      return {items:Array.from({length:25},(_, i)=>mail(String(page*25+i))),nextPageToken:page===2?null:String(page+1)};
    });
    const w = {...window, historical:true as const, aggregate:true as const, from:new Date('2020-01-01')};
    const scan = await scanInboxPages(search,w,new AbortController().signal);
    expect(search).toHaveBeenCalledTimes(3);
    expect(scan.complete).toBe(true);
    expect(buildDigest(scan,w.from,w.to,'interview',true)).toMatchObject({scanned:75,complete:true,matched:75,counts:{career:75}});
    expect(buildDigest(scan,w.from,w.to).scanned).toBe(25);
  });
  it('retains cumulative counts only across continuation and flags incomplete scans', async () => {
    const w = {...window,aggregate:true as const,limit:2};
    const search = vi.fn().mockResolvedValue({items:[mail('1'),mail('2'),mail('3')],nextPageToken:null});
    const signal = new AbortController().signal;
    const scan = await scanInboxPages(search,w,signal);
    const a = gmailResultContext(buildDigest({...scan,bindingId},from,now,'interview',true),w,'interview')!;
    expect(a.next).toEqual({pageToken:null,skip:2});
    const next = await scanInboxPages(search,{...w,cursor:a.next},signal);
    const b = gmailResultContext(buildDigest({...next,bindingId},from,now,'interview',true),w,'interview',a.totals)!;
    expect(b.totals).toMatchObject({scanned:3,matched:3,counts:{career:3}});
    expect(next.complete).toBe(true);
    expect(JSON.stringify(b)).not.toContain('Interview invitation');
  });
});


it('carries a typed Gmail interview cue into a standalone alarm draft, requiring explicit time, same binding and approval', async () => {
  const previous = turn('Show my interview emails', 'gmail', {toolContext: makeResult()});
  const request = 'Remind me about that interview';
  const draft = planWithContext(request,[previous],now);
  expect(draft).toMatchObject({kind:'clarify',content:expect.stringContaining('When should the alarm ring')});
  const completed = planWithContext('In 20 minutes',[previous,turn(request,planMarker(draft))],now);
  expect(completed).toMatchObject({kind:'single',command:{kind:'reminder',sourceBinding:bindingId,deviceAlarm:{title:'Check interview',when:'in 20 minutes'}}});
  expect(planWithContext(request,[],now).kind).toBe('clarify');
  if (completed.kind !== 'single' || completed.command.kind !== 'reminder') throw Error('Expected reminder');
  const propose=vi.fn().mockResolvedValue(undefined), currentBinding=vi.fn().mockResolvedValue(bindingId);
  const router=new CommandRouter({now:()=>now,gmail:{status:vi.fn(),currentBinding},approvals:{propose}});
  const run={id:'run',allowActions:false,deviceTimezone:'Asia/Kolkata'};
  expect(await router.execute(completed.command,'owner',undefined,run)).toContain('Enable action proposals');
  currentBinding.mockResolvedValueOnce('changed');
  expect(await router.execute(completed.command,'owner',undefined,{...run,allowActions:true})).toContain('connection changed');
  expect(propose).not.toHaveBeenCalled();
  expect(await router.execute(completed.command,'owner',undefined,{...run,allowActions:true})).toContain('No alarm was scheduled yet');
  expect(propose).toHaveBeenCalledOnce();
});

describe('P2 scoped historical queries',()=>{
  it('routes natural calendar periods and counted filtered unread requests',()=>{
    expect(planRequest('Who emailed me yesterday?')).toMatchObject({kind:'single',command:{kind:'gmail',period:'yesterday',includeSender:true}});
    expect(planRequest('Show me interview emails from last month.')).toMatchObject({kind:'single',command:{kind:'gmail',history:{period:'lastMonth'},focus:'interview'}});
    expect(planRequest('Find assessment emails from the last two weeks.')).toMatchObject({kind:'single',command:{kind:'gmail',history:{days:14},focus:'assessment'}});
    expect(planRequest('Show 5 unread emails from recruiter@example.org with subject "Interview" from last month')).toMatchObject({kind:'single',command:{kind:'gmail',scope:'unread',limit:5,filters:{sender:'recruiter@example.org',subject:'Interview'},history:{period:'lastMonth'}}});
    expect(historyWindow({period:'lastMonth'},new Date('2026-12-31T10:00:00Z'),'Asia/Kolkata')).toMatchObject({from:new Date('2026-10-31T18:30:00Z'),to:new Date('2026-11-30T18:30:00Z')});
  });
  it('matches only a unique sender from the current binding-scoped result',()=>{
    const d=buildDigest({items:[mail('1')],complete:true,bindingId},from,now,undefined,false,true,true);
    const result=gmailResultContext(d,window)!;
    const previous=turn('Who emailed me yesterday?','gmail',{toolContext:result});
    expect(planWithContext('Show unread emails from this sender',[previous],now)).toMatchObject({kind:'single',command:{kind:'gmail',filters:{sender:'secondary@example.org'},expectedBinding:bindingId}});
    expect(planWithContext('Show unread emails from this sender',[],now)).toMatchObject({kind:'clarify'});
  });
  it('limits presentation per page and continues without silently discarding the eleventh item',async()=>{
    const rows=Array.from({length:12},(_,i)=>mail('m'+i));
    const search=vi.fn(async(_q:string,t?:string,_s?:AbortSignal,size=5)=>{
      const at=Number(t??0);return {items:rows.slice(at,at+size),nextPageToken:at+size<rows.length?String(at+size):null};
    });
    const w={...window,aggregate:true as const,presentationLimit:10};
    const first=await scanInboxPages(search,w,AbortSignal.timeout(1000),undefined,id=>id.padEnd(64,'a').replace(/m/g,'a'));
    expect(first.items).toHaveLength(10);expect(first.complete).toBe(false);
    const second=await scanInboxPages(search,{...w,cursor:first.next},AbortSignal.timeout(1000),undefined,id=>id.padEnd(64,'a').replace(/m/g,'a'));
    expect(second.items.map(x=>x.id)).toEqual(['m10','m11']);expect(second.complete).toBe(true);
  });
  it('ranks an interview ahead of ten routine review cues and retains literal adjacent timing without inventing commitment',()=>{
    const routine=Array.from({length:10},(_,i)=>mail('r'+i,'Routine update','Please review the document.'));
    const interview=mail('interview','Interview invitation','Your interview is scheduled. It will be on 2031-01-03 at 10 AM UTC.');
    const d=buildDigest({items:[...routine,interview],complete:true},from,now);
    expect(d.highlights[0]).toMatchObject({messageId:'interview',actions:expect.arrayContaining([expect.objectContaining({kind:'interview',timing:'on 2031-01-03 at 10 AM UTC'})])});
    expect(d.highlights.length).toBe(10);
  });
});

it('recovers an expired ordinary historical cursor without redisclosing already presented IDs',async()=>{
  const rows=[mail('a'),mail('b'),mail('c')];
  const key=(id:string)=>id.repeat(64);
  const search=vi.fn(async(_q:string,token?:string)=>{
    if(token==='expired')throw new ExpiredInboxCursor('expired');
    return {items:token==='next'?[rows[1],rows[2]]:rows.slice(0,2),nextPageToken:token?'': 'next'};
  });
  const w={...window,aggregate:true as const,presentationLimit:2,cursor:{pageToken:'expired',skip:0,reviewedHashes:[key('a')]}};
  const result=await scanInboxPages(search,w,AbortSignal.timeout(1000),undefined,key);
  expect(result.items.map(x=>x.id)).toEqual(['b','c']);expect(result.complete).toBe(true);
  expect(search.mock.calls.map(c=>c[1])).toEqual(['expired',undefined,'next']);
});
