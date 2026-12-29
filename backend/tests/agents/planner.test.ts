import { describe, expect, it, vi } from 'vitest';
import { planRequest, planMarker, executeBatch } from '../../src/agents/planner';
import { CommandRouter, type LocalCommand } from '../../src/agents/commands';

describe('unified request planner', () => {
  it.each([
    ["Hey Buddy, what emails did I get today?", { kind: 'gmail', scope: 'today' }],
    ['Do I have any unread emails?', { kind: 'gmail', scope: 'unread' }],
    ["What's on my schedule?", { kind: 'calendar' }],
    ['Could you show my calendar?', { kind: 'calendar' }],
    ['Give me my daily briefing', { kind: 'briefing' }],
    ['Find new backend engineer jobs in Bengaluru', { kind: 'jobs', query: 'backend engineer', location: 'Bengaluru', newOnly: true }],
    ['Show my job applications', { kind: 'applications' }],
    ['Are push notifications configured?', { kind: 'notifications' }],
    ['Search the web for Taj Mahal', { kind: 'web', query: 'Taj Mahal' }],
    ['Search the web for cats and dogs', { kind: 'web', query: 'cats and dogs' }],
    ['Schedule a generic reminder in 30 minutes', { kind: 'reminder', request: 'Schedule a generic reminder in 30 minutes' }],
    ['Schedule OA tomorrow at 6 pm remind me 15 minutes before', { kind: 'calendar', eventRequest: 'Schedule OA tomorrow at 6 pm remind me 15 minutes before' }],
    ['Schedule OA tomorrow at 6 pm, remind me 15 minutes before', { kind: 'calendar', eventRequest: 'Schedule OA tomorrow at 6 pm, remind me 15 minutes before' }],
    ['Schedule OA tomorrow at 6 pm and remind me 15 minutes before', { kind: 'calendar', eventRequest: 'Schedule OA tomorrow at 6 pm remind me 15 minutes before' }],
    ['Monitor backend engineer jobs in Bengaluru daily at 8 am and notify me', { kind: 'jobs', query: null, monitor: 'Monitor backend engineer jobs in Bengaluru daily at 8 am and notify me' }]
  ])('routes %s', (message, command) => {
    expect(planRequest(message as string)).toEqual({ kind: 'single', command });
  });
  it('combines independent read-only commands and marks the whole turn private', () => {
    const plan = planRequest('Hey Buddy, summarise my recent emails and show my calendar, then find backend engineer jobs in Bengaluru');
    expect(plan).toEqual({ kind: 'batch', commands: [
      { kind: 'gmail', scope: 'recent' }, { kind: 'calendar' }, { kind: 'jobs', query: 'backend engineer', location: 'Bengaluru' }
    ] });
    expect(planMarker(plan)).toBe('agent');
  });
  it.each([
    'Summarise my emails and send them',
    'Summarise my emails and schedule OA tomorrow at 6 pm',
    'Find backend jobs in India and then apply',
    'Search the web for Taj Mahal and show my calendar',
    'Show my calendar and search the web for Taj Mahal',
    'Show my calendar and call Mom',
    'Show my calendar and find jobs',
    'Show my calendar and show my Gmail and read my briefing and check notifications',
    'Do not show my calendar and read my briefing',
    'Show my calendar\nthen read my briefing',
    'Submit my job application',
    'Tailor my resume',
    'Call Mom'
  ])('clarifies without dispatch: %s', text => {
    const plan = planRequest(text);
    expect(plan.kind).toBe('clarify');
    expect(planMarker(plan)).toBe('agent');
  });
  it.each(['Tell me about calendars', '"show my calendar"', 'Do not show my calendar', 'How do I apply for a job?', 'What is the Taj Mahal?', 'What is ' + 'history '.repeat(100)])('keeps ordinary chat as chat: %s', text => expect(planRequest(text)).toEqual({ kind: 'chat' }));
  it('executes independent commands in order, continuing a failed read without leaking its error', async () => {
    const execute = vi.fn<(command: LocalCommand, signal: AbortSignal) => Promise<string>>()
      .mockRejectedValueOnce(Error('secret token')).mockResolvedValueOnce('Private event');
    const reply = await executeBatch([{ kind: 'gmail', scope: 'recent' }, { kind: 'calendar' }], execute);
    expect(reply).toContain('Gmail\nUnavailable');
    expect(reply).toContain('Calendar\nPrivate event');
    expect(reply).not.toContain('secret token');
    expect(execute.mock.calls.map(call => call[0].kind)).toEqual(['gmail', 'calendar']);
    expect(await executeBatch([{ kind: 'reminder', request: 'Remind me in 2 minutes' }], execute)).toContain('Nothing was run');
    expect(execute).toHaveBeenCalledTimes(2);
  });
  it('does not dispatch the next command after cancellation', async () => {
    const controller = new AbortController();
    const execute = vi.fn(async () => { controller.abort(); return 'late private data'; });
    await expect(executeBatch([{ kind: 'gmail' }, { kind: 'calendar' }], execute, controller.signal)).rejects.toThrow();
    expect(execute).toHaveBeenCalledOnce();
  });
  it('reads only application status for the owner and never outputs resume facts or sends notifications', async () => {
    const list = vi.fn().mockResolvedValue([{ job: { title: 'Engineer', company: 'Example' }, status: 'submission_unknown', facts: 'private resume', coverNote: 'private note' }]);
    const status = vi.fn().mockReturnValue({ enabled: true });
    const router = new CommandRouter({ applications: { list }, notifications: { status } });
    const reply = await router.execute({ kind: 'applications' }, 'owner');
    expect(list).toHaveBeenCalledExactlyOnceWith('owner');
    expect(reply).toContain('submission outcome unknown');
    expect(reply).not.toContain('private');
    expect(await router.execute({ kind: 'notifications' }, 'owner')).toContain('No notification was sent');
    expect(status).toHaveBeenCalledOnce();
  });
});
