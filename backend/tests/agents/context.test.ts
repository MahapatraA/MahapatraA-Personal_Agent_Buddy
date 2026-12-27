import { describe, expect, it, vi } from 'vitest';
import { CONTEXT_TTL_MS, planWithContext, type ContextTurn } from '../../src/agents/context';
import { CommandRouter } from '../../src/agents/commands';
import { planMarker } from '../../src/agents/planner';

const now = new Date('2026-12-27T12:00:00Z');
const turn = (content: string, localCommand: string | null, fields: Partial<ContextTurn> = {}): ContextTurn =>
  ({ content, localCommand, status: 'completed', finishedAt: now, ...fields });
const job = turn('Find backend engineer jobs in Bengaluru', 'jobs');

describe('same-conversation contextual task planning', () => {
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
    expect(planWithContext(draft, [], now)).toEqual({ kind: 'single', command: { kind: 'calendar', draftTitle: 'OA' } });
    const plan = planWithContext(detail, [turn(draft, 'calendar')], now);
    expect(plan).toEqual({ kind: 'single', command: { kind: 'calendar', draftTitle: 'OA',
      eventRequest: 'Schedule a calendar event called OA Tomorrow at 6 pm remind me 15 minutes before' } });
    expect(planWithContext(detail, [turn(draft, 'calendar'), turn(detail, 'calendar')], now)).toEqual(plan);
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
