import { describe, expect, it, vi } from 'vitest';
import { CONTEXT_TTL_MS, planWithContext, type ContextTurn } from '../../src/agents/context';
import { CommandRouter } from '../../src/agents/commands';
import { planMarker } from '../../src/agents/planner';

const now = new Date('2026-12-27T12:00:00Z');
const turn = (content: string, localCommand: string | null, fields: Partial<ContextTurn> = {}): ContextTurn =>
  ({ content, localCommand, status: 'completed', finishedAt: now, ...fields });
const job = turn('Find backend engineer jobs in Bengaluru', 'jobs');

describe('same-conversation contextual task planning', () => {
  it('preserves the existing generic reminder route even with a calendar draft', () => {
    expect(planWithContext('Schedule fixture reminder', [], now)).toEqual({ kind: 'chat' });
    expect(planWithContext('Schedule fixture reminder', [turn('Schedule interview tomorrow', 'agent')], now)).toEqual({ kind: 'chat' });
    expect(planWithContext('Schedule a calendar event called Medication reminder', [], now).kind).toBe('clarify');
  });
  it('refines a search and chains explicit follow-ups from user filters only', () => {
    expect(planWithContext('Same jobs in Pune', [job], now)).toEqual({ kind: 'single', command: { kind: 'jobs', query: 'backend engineer', location: 'Pune' } });
    expect(planWithContext('Only new ones', [job, turn('Same jobs in Pune', 'jobs')], now))
      .toEqual({ kind: 'single', command: { kind: 'jobs', query: 'backend engineer', location: 'Pune', newOnly: true } });
    expect(planWithContext('Same location but for frontend developer jobs', [job], now))
      .toEqual({ kind: 'single', command: { kind: 'jobs', query: 'frontend developer', location: 'Bengaluru' } });
    expect(planWithContext('For software engineer in Kolkata', [turn('Find jobs', 'jobs')], now))
      .toEqual({ kind: 'single', command: { kind: 'jobs', query: 'software engineer', location: 'Kolkata' } });
    expect(planWithContext('Find designer jobs in Mumbai', [job], now))
      .toEqual({ kind: 'single', command: { kind: 'jobs', query: 'designer', location: 'Mumbai' } });
  });
  it('refines Gmail digest filters without reading previous assistant data', () => {
    const initial = turn('Summarise my recent emails', 'gmail');
    expect(planWithContext('Only unread ones', [initial], now)).toEqual({ kind: 'single', command: { kind: 'gmail', scope: 'unread' } });
    expect(planWithContext('What about today?', [initial, turn('Only unread ones', 'gmail')], now)).toEqual({ kind: 'single', command: { kind: 'gmail', scope: 'unreadToday' } });
    expect(planWithContext('Last 24 hours', [initial, turn('Only unread ones', 'gmail'), turn('What about today?', 'gmail')], now))
      .toEqual({ kind: 'single', command: { kind: 'gmail', scope: 'unread' } });
    expect(planWithContext('Only unread ones', [turn('Check Gmail', 'gmail')], now).kind).toBe('clarify');
  });
  it('resolves calendar day filters and obtains exact IANA day windows', async () => {
    expect(planWithContext('What about tomorrow?', [turn('Show my calendar', 'calendar')], now))
      .toEqual({ kind: 'single', command: { kind: 'calendar', window: 'tomorrow' } });
    expect(planWithContext('Show my calendar today', [], now)).toEqual({ kind: 'single', command: { kind: 'calendar', window: 'today' } });
    const list = vi.fn().mockResolvedValue({ items: [], nextPageToken: null });
    const router = new CommandRouter({ now: () => now, calendar: { status: vi.fn().mockResolvedValue({ configured: true, connected: true }), list },
      briefings: { settings: vi.fn().mockResolvedValue({ timezone: 'Asia/Kolkata' }), list: vi.fn() } });
    expect(await router.execute({ kind: 'calendar', window: 'tomorrow' }, 'owner')).toContain('2026-12-28, Asia/Kolkata');
    expect(list).toHaveBeenCalledExactlyOnceWith('owner', new Date('2026-12-27T18:30:00Z'), new Date('2026-12-28T18:30:00Z'), undefined, expect.any(AbortSignal));
  });
  it('collects a named event and explicit date/time in separate turns without executing a write', async () => {
    const draft = 'Schedule a calendar event called OA';
    const detail = 'Tomorrow at 6 pm, remind me 15 minutes before';
    expect(planWithContext(draft, [], now)).toMatchObject({ kind: 'clarify', content: expect.stringContaining('What date?') });
    const plan = planWithContext(detail, [turn(draft, 'agent')], now);
    expect(plan).toEqual({ kind: 'single', command: { kind: 'calendar', draftDayEnteredAt: +now,
      eventRequest: 'Schedule a calendar event called OA tomorrow at 6 pm remind me 15 minutes before' } });
    expect(planWithContext(detail, [turn(draft, 'calendar')], now)).toEqual(plan); // legacy named draft
    expect(planWithContext(detail, [turn(draft, 'agent'), turn(detail, 'calendar')], now).kind).toBe('clarify');
    expect(planWithContext(detail, [turn('Summarise my emails', 'gmail')], now).kind).toBe('clarify');
    expect(planWithContext('Repeat that request', [turn(draft, 'calendar')], now).kind).toBe('clarify');
    const propose = vi.fn().mockResolvedValue(undefined);
    const router = new CommandRouter({ now: () => now, calendar: { status: vi.fn().mockResolvedValue({ configured: true, connected: true, writeAccess: true }), list: vi.fn() },
      approvals: { propose }, connection: async () => '00000000-0000-4000-8000-000000000001',
      briefings: { settings: vi.fn().mockResolvedValue({ timezone: 'Asia/Kolkata' }), list: vi.fn() } });
    expect(await router.execute({ kind: 'calendar', draftTitle: 'OA' }, 'owner')).toContain('No event was created');
    if (plan.kind !== 'single' || plan.command.kind !== 'calendar') throw Error('unexpected plan');
    expect(await router.execute(plan.command, 'owner', undefined, { id: 'event1', allowActions: false })).toContain('Enable action proposals');
    expect(propose).not.toHaveBeenCalled();
    expect(await router.execute(plan.command, 'owner', undefined, { id: 'event2', allowActions: true })).toContain('Review the exact proposal in Approvals');
    expect(propose).toHaveBeenCalledExactlyOnceWith('owner', 'event2', 'calendar-event', 'calendar_create', expect.objectContaining({ title: 'OA', start: '2026-12-28T12:30:00.000Z', reminderMinutes: 15 }));
  });
  it('collects one missing slot at a time and never reuses a completed, cancelled or stale draft', () => {
    const history: ContextTurn[] = [];
    const step = (message: string) => {
      const plan = planWithContext(message, history, now);
      history.push(turn(message, planMarker(plan)));
      return plan;
    };
    expect(step('Schedule an interview')).toMatchObject({ kind: 'clarify', content: expect.stringContaining('What date?') });
    expect(step('Tomorrow')).toMatchObject({ kind: 'clarify', content: expect.stringContaining('exact start time') });
    expect(step('At 10')).toMatchObject({ kind: 'clarify', content: expect.stringContaining('ambiguous') });
    expect(step('Ten am')).toMatchObject({ kind: 'clarify', content: expect.stringContaining('How many minutes') });
    expect(step('Fifteen minutes before')).toEqual({ kind: 'single', command: { kind: 'calendar',
      eventRequest: 'Schedule a calendar event called interview tomorrow at 10 am remind me 15 minutes before', draftDayEnteredAt: +now } });
    expect(step('Yes, do it').kind).toBe('clarify');
    expect(step('15 minutes before').kind).toBe('clarify');
    const incomplete = [turn('Schedule my interview tomorrow at 10 am', 'agent')];
    for (const interruption of [turn('Cancel event', 'agent'), turn('Reset task context', 'agent'), turn('Tell me a joke', null),
      turn('Tomorrow', 'agent', { status: 'failed' })])
      expect(planWithContext('15 minutes before', [...incomplete, interruption], now).kind).not.toBe('single');
    expect(planWithContext('15 minutes before', [turn(incomplete[0].content, 'agent', { finishedAt: new Date(+now - CONTEXT_TTL_MS - 1) })], now).kind).not.toBe('single');
    expect(planWithContext('Show my calendar', incomplete, now)).toEqual({ kind: 'single', command: { kind: 'calendar' } });
    expect(planWithContext('Remind me in 30 minutes', incomplete, now)).toMatchObject({ kind: 'single', command: { kind: 'reminder', deviceAlarm: { title: 'Reminder', when: 'in 30 minutes' } } });
  });

  it('rejects mixed actions, invalid fields and local-day rollover before creating a proposal', async () => {
    const draft = turn('Schedule interview tomorrow at 10 am', 'agent', { createdAt: new Date('2026-12-27T18:20:00Z') });
    const later = new Date('2026-12-27T18:40:00Z');
    const base = { ...draft, finishedAt: new Date('2026-12-27T18:20:00Z') };
    for (const fragment of ['15 minutes before and send an email', 'Remind me 50000 minutes before', 'confirm event', 'yes'])
      expect(planWithContext(fragment, [base], later).kind).not.toBe('single');
    const p = planWithContext('15 minutes before', [base], later);
    const propose = vi.fn();
    const router = new CommandRouter({ now: () => later, calendar: { status: vi.fn().mockResolvedValue({ configured: true, connected: true, writeAccess: true }), list: vi.fn() },
      approvals: { propose }, connection: async () => '00000000-0000-4000-8000-000000000001',
      briefings: { settings: vi.fn().mockResolvedValue({ timezone: 'Asia/Kolkata' }), list: vi.fn() } });
    if (p.kind !== 'single' || p.command.kind !== 'calendar') throw Error('expected proposal plan');
    expect(await router.execute(p.command, 'owner', undefined, { id: 'r', allowActions: true })).toContain('local date changed');
    expect(propose).not.toHaveBeenCalled();
  });

  it('reconstructs validated F1/F2 read intents, preserving filters and requiring an explicit public repeat', () => {
    const gmail = turn('Have any emails landed today?', 'gmail');
    expect(planWithContext('Just the unread ones', [gmail], now)).toEqual({ kind: 'single', command: { kind: 'gmail', scope: 'unreadToday' } });
    expect(planWithContext('Only the last five', [gmail, turn('Just the unread ones', 'gmail')], now))
      .toEqual({ kind: 'single', command: { kind: 'gmail', scope: 'unreadToday', limit: 5, withinRecent: true } });
    expect(planWithContext('Only the last five', [turn('Summarise my recent emails', 'gmail')], now))
      .toEqual({ kind: 'single', command: { kind: 'gmail', scope: 'recent', limit: 5, withinRecent: true } });
    expect(planWithContext('Summarise my last 5 emails', [], now)).toEqual({ kind: 'single', command: { kind: 'gmail', scope: 'recent', limit: 5 } });
    expect(planWithContext('Only unread ones', [turn('Have any emails landed today?', 'calendar')], now).kind).toBe('clarify');
    const web = turn('Has Android 17 launched yet?', 'web', { toolCalls: 1 });
    expect(planWithContext('Search the web again', [web], now)).toEqual({ kind: 'single', command: { kind: 'web', query: 'Has Android 17 launched yet' } });
    expect(planWithContext('Search the web again', [{ ...web, toolCalls: 0 }], now).kind).toBe('clarify');
    expect(planWithContext('Search the web again', [turn('Has my account been hacked yet?', 'web', { toolCalls: 1 })], now).kind).toBe('clarify');
  });

  it('uses fresh intent and fresh allowActions for a monitoring proposal, including a retry', async () => {
    const message = 'Monitor these jobs daily at 8 am and notify me';
    const plan = planWithContext(message, [job], now);
    expect(plan).toEqual({ kind: 'single', command: { kind: 'jobs', query: null, monitor: 'Monitor backend engineer jobs in Bengaluru daily at 8 am and notify me' } });
    expect(planWithContext(message, [job, turn(message, 'jobs')], now)).toEqual(plan);
    if (plan.kind !== 'single' || plan.command.kind !== 'jobs') throw Error('unexpected plan');
    const propose = vi.fn().mockResolvedValue(undefined);
    const router = new CommandRouter({ approvals: { propose }, jobsEnabled: () => true, jobs: {
      status: vi.fn().mockReturnValue({ configured: true, sources: [{ provider: 'greenhouse', board: 'example', company: 'Example' }] }),
      preview: vi.fn(), previewNew: vi.fn()
    }, briefings: { settings: vi.fn().mockResolvedValue({ timezone: 'Asia/Kolkata' }), list: vi.fn() } });
    expect(await router.execute(plan.command, 'owner', undefined, { id: 'run1', allowActions: false })).toContain('Enable action proposals');
    expect(propose).not.toHaveBeenCalled();
    expect(await router.execute(plan.command, 'owner', undefined, { id: 'run2', allowActions: true })).toContain('Review in Approvals');
    expect(propose).toHaveBeenCalledExactlyOnceWith('owner', 'run2', 'job-monitor', 'job_monitor_configure', expect.objectContaining({ query: 'backend engineer', location: 'Bengaluru', time: '08:00', push: true, timezone: 'Asia/Kolkata' }));
    expect(planWithContext('Yes, do it', [job, turn(message, 'jobs')], now).kind).toBe('clarify');
    expect(planWithContext('Repeat that request', [job, turn(message, 'jobs')], now).kind).toBe('clarify');
  });
  it('never carries private data into public web search or repeats implicit writes', () => {
    expect(planWithContext('Search the web again', [turn('Summarise my emails', 'gmail')], now).kind).toBe('clarify');
    expect(planWithContext('Search the web again', [turn('Search the web for the Taj Mahal', 'web')], now))
      .toEqual({ kind: 'single', command: { kind: 'web', query: 'the Taj Mahal' } });
    expect(planWithContext('Repeat that request', [turn('Remind me in 30 minutes', 'reminder')], now).kind).toBe('clarify');
    expect(planWithContext('Schedule it', [turn('Show my calendar', 'calendar')], now).kind).toBe('clarify');
    expect(planWithContext('Apply to them', [job], now).kind).toBe('clarify');
  });
  it('does not guess based on missing, stale, failed, ambiguous or inconsistent context', () => {
    const histories: ContextTurn[][] = [
    [],
    [turn('Find backend engineer jobs in Bengaluru', 'jobs', { finishedAt: new Date(+now - CONTEXT_TTL_MS - 1) })],
    [job, turn('Same jobs in Pune', 'jobs', { status: 'failed' })],
    [job, turn('Tell me a joke', null)],
    [job, turn('Show my calendar and check Gmail', 'agent')],
    [job, turn('Reset task context', 'agent')],
    [turn('Find backend engineer jobs in Bengaluru', 'calendar')],
    [job, ...Array.from({ length: 6 }, () => turn('Same jobs in Pune', 'jobs'))]
    ];
    for (const history of histories) expect(planWithContext('Same jobs in Pune', history, now).kind).toBe('clarify');
  });
  it('leaves ordinary general conversation untouched and marks tool follow-ups private', () => {
    expect(planWithContext('What about tomorrow?', [turn('Tell me about weather', null)], now)).toEqual({ kind: 'chat' });
    expect(planMarker(planWithContext('Only unread ones', [turn('Summarise my emails', 'gmail')], now))).toBe('gmail');
    expect(planMarker(planWithContext('Same jobs in Pune', [], now))).toBe('agent');
  });
});

it('F5 keeps natural date/time followups bound to an active draft only', () => {
  const prior = [turn('Schedule interview', 'agent'), turn('Next Friday', 'agent'), turn('At ten in the morning', 'agent')];
  const plan = planWithContext('Half an hour before', prior, now);
  expect(plan).toEqual({ kind: 'single', command: { kind: 'calendar', draftDayEnteredAt: +now,
    eventRequest: 'Schedule a calendar event called interview next friday at 10 am remind me 30 minutes before' } });
  const completed = [...prior, turn('Half an hour before', 'calendar')];
  expect(planWithContext('Next Monday at noon', completed, now).kind).toBe('clarify');
  expect(planWithContext('Half an hour before', completed, now).kind).toBe('clarify');
  expect(planWithContext('Remind me in 20 minutes', prior, now).kind).toBe('single');
});

it('reuses only a valid public query for a temporal follow-up',()=>{
 const publicTurn=turn('Search the web for weather in Kolkata today','web',{toolCalls:1});
 expect(planWithContext('What about tomorrow?',[publicTurn],now)).toMatchObject({kind:'single',command:{kind:'web',query:'weather in Kolkata tomorrow'}});
 expect(planWithContext('What about in Delhi?',[publicTurn],now)).toMatchObject({kind:'single',command:{kind:'web',query:'weather in Delhi today'}});
 expect(planWithContext('When will it rain?',[publicTurn],now)).toMatchObject({kind:'single',command:{kind:'web',query:expect.stringContaining('weather in Kolkata today')}});
 expect(planWithContext('What about tomorrow?',[publicTurn,turn('Show my emails','gmail')],now)).not.toMatchObject({kind:'single',command:{kind:'web'}});
});

it('carries a bounded comparison over multiple public turns, replaces constraints and rejects private refinements',()=>{
 const rows=[turn('Search the web for compare Pixel 9 and iPhone 16 in India under 80000','web',{toolCalls:1})];
 const ask=(q:string)=>planWithContext(q,rows,now);
 const refine=(q:string,query:string)=>{
   expect(ask(q)).toMatchObject({kind:'single',command:{kind:'web',query}});
   rows.push(turn(q,'web',{toolCalls:1}));
 };
 refine('Compare them on battery life','compare Pixel 9 and iPhone 16 in India under 80000 on battery life');
 refine('Under 60000 instead','compare Pixel 9 and iPhone 16 in India on battery life Under 60000');
 expect(ask('What about the third one?').kind).toBe('clarify');
 expect(ask('Compare them on my saved memories').kind).toBe('clarify');
 refine('What about the second one?','iPhone 16 in India on battery life Under 60000');
});
