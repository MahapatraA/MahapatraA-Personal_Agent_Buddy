import { describe, expect, it, vi } from 'vitest';
import { classifyCommand, CommandRouter } from '../../src/agents/commands';
import {planRequest} from '../../src/agents/planner';

const userId = '00000000-0000-4000-8000-000000000001';
const source = { provider: 'greenhouse' as const, board: 'example', company: 'Example' };
const now = new Date('2031-01-01T00:00:00Z');
function fixture() {
  const gmail = { status: vi.fn().mockResolvedValue({ configured: true, connected: true, email: 'private@example.test' }) };
  const calendar = { status: vi.fn().mockResolvedValue({ configured: true, connected: true }),
    list: vi.fn().mockResolvedValue({ items: [{ id: 'secret-id', title: 'Private appointment', start: '2031-01-01T12:00:00+05:30', end: '2031-01-01T13:00:00+05:30', allDay: false }], nextPageToken: 'private-page' }) };
  const jobs = { previewNew: vi.fn(), status: vi.fn().mockReturnValue({ configured: true, sources: [source] }),
    preview: vi.fn().mockResolvedValue({ items: [{ ...source, key: 'greenhouse:example:123', title: 'Backend Engineer', location: 'Bengaluru', url: 'https://job-boards.greenhouse.io/example/jobs/123', observedAt: now }],
      sources: [{ ...source, status: 'partial' }], truncated: false }) };
  const briefings = { settings: vi.fn().mockResolvedValue({ timezone: 'Asia/Kolkata' }), list: vi.fn().mockResolvedValue([{ localDate: '2031-01-01', sourceStatus: 'available', calendarStatus: 'not_requested', emails: [{ id: 'saved-id', subject: 'Saved header', from: 'secret-sender', text: 'secret-body' }] }]) };
  const digest = { summarize: vi.fn().mockResolvedValue({ from: now.toISOString(), to: now.toISOString(), scanned: 1, complete: true,
    counts: { career: 1, action: 0, security: 0, finance: 0, updates: 0, other: 0 },
    highlights: [{ category: 'career', subject: 'Interview invitation', excerpt: 'Please confirm', actionCue: true }] }) };
  return { router: new CommandRouter({ gmail, calendar, jobs, briefings, digest, now: () => now }), gmail, calendar, jobs, briefings, digest };
}
describe('explicit local commands', () => {
  it('understands common spoken and typed requests', () => {
    expect(classifyCommand('Hey Buddy, summarise my recent emails!')).toEqual({ kind: 'gmail', scope: 'recent' });
    expect(classifyCommand('Summerise my latest gmails')).toEqual({ kind: 'gmail', scope: 'recent' });
    expect(classifyCommand('Buddy, summarise my last 5 emails')).toEqual({ kind: 'gmail', scope: 'recent', limit: 5 });
    expect(classifyCommand('Give me a summary of my inbox')).toEqual({ kind: 'gmail', scope: 'recent' });
    expect(classifyCommand('Buddy summarise all my emails')).toEqual({ kind: 'gmail', scope: 'recent', allHistory: true });
    expect(classifyCommand("Can you summerise my today's Gmail?")).toEqual({ kind: 'gmail', scope: 'today' });
    expect(classifyCommand('Summarise my unread emails today')).toEqual({ kind: 'gmail', scope: 'unreadToday' });
    expect(classifyCommand('Search newly listed jobs for Backend Engineer')).toEqual({ kind: 'jobs', query: 'Backend Engineer', location: '', newOnly: true });
    expect(classifyCommand("Buddy what's on my calendar?")).toEqual({ kind: 'calendar' });
    expect(classifyCommand('Find software engineer jobs in Bengaluru')).toEqual({ kind: 'jobs', query: 'software engineer', location: 'Bengaluru' });
    expect(classifyCommand('Search jobs for Backend Engineer in India')).toEqual({ kind: 'jobs', query: 'Backend Engineer', location: 'India' });
    expect(classifyCommand('Find jobs')).toEqual({ kind: 'jobs', query: null });
    expect(classifyCommand('Read my daily briefing')).toEqual({ kind: 'briefing' });
  });
  it('uses a bounded all-date inbox query only for an explicit count', async () => {
    const f = fixture();
    const reply = await f.router.execute(classifyCommand('Buddy, summarise my last 5 emails')!, userId);
    expect(f.digest.summarize).toHaveBeenCalledWith(userId, { from: new Date(0), to: now, unreadOnly: false, presentationLimit:10, limit: 5, latest: true }, expect.any(AbortSignal));
    expect(reply).toContain('Up to 5 messages in Gmail result order');
  });
  it('shows only career-related highlights and discloses bounded keyword estimates', async () => {
    const f = fixture();
    f.digest.summarize.mockResolvedValue({ from: now.toISOString(), to: now.toISOString(), scanned: 3, complete: false,
      counts: { career: 2, action: 0, security: 0, finance: 1, updates: 0, other: 0 },
      highlights: [{ category: 'career', subject: 'Interview invitation', excerpt: 'Please confirm', actionCue: true },
        { category: 'finance', subject: 'Private bank statement', excerpt: 'Sensitive', actionCue: false }] });
    const reply = await f.router.execute({ kind: 'gmail', scope: 'today', focus: 'career' }, userId);
    expect(reply).toContain('Possible career-related emails: 2 of 3');
    expect(reply).toContain('not verified recruiter identities');
    expect(reply).toContain('Partial scan');
    expect(reply).toContain('Some matching highlights were omitted');
    expect(reply).toContain('Interview invitation');
    expect(reply).not.toContain('Private bank statement');
    expect(f.digest.summarize.mock.calls[0][0]).toBe(userId);
  });
  it('does not run tools for quoted, mixed, or indirect instructions', () => {
    for (const text of ['Explain how to search jobs', 'Summarise my emails and send them', '"show my calendar"', 'Find backend jobs in India and then apply', 'Search jobs for https://evil.example', 'Remember my calendar', 'x'.repeat(351)]) {
      expect(classifyCommand(text), text).toBeNull();
    }
  });
  it('returns owner-scoped, bounded Calendar data without IDs or page tokens', async () => {
    const f = fixture();
    const reply = await f.router.execute({ kind: 'calendar' }, userId);
    expect(f.calendar.status).toHaveBeenCalledWith(userId);
    expect(f.calendar.list).toHaveBeenCalledWith(userId, now, new Date(now.getTime() + 7 * 86400000), undefined, expect.any(AbortSignal));
    expect(reply).toContain('Private appointment');
    expect(reply).toContain('More events');
    expect(reply).not.toContain('secret-id');
    expect(reply).not.toContain('private-page');
  });
  it('does not read Gmail content or expose account email', async () => {
    const f = fixture();
    const reply = await f.router.execute({ kind: 'gmail' }, userId);
    expect(f.gmail.status).toHaveBeenCalledWith(userId);
    expect(reply).toContain('No email contents');
    expect(reply).not.toContain('private@example.test');
    expect(f.calendar.list).not.toHaveBeenCalled();
  });
  it('summarizes only an explicit requested Gmail window, locally and for the authenticated owner', async () => {
    const f = fixture();
    const command = classifyCommand("Buddy summarise today's Gmail");
    expect(command).toEqual({ kind: 'gmail', scope: 'today' });
    const result = await f.router.execute(command!, userId);
    expect(f.digest.summarize).toHaveBeenCalledWith(userId, {
      from: new Date('2030-12-31T18:30:00Z'), to: now, unreadOnly: false, presentationLimit:10, aggregate: true
    }, expect.any(AbortSignal));
    expect(result).toContain('Today (Asia/Kolkata)');
    expect(result).toContain('Interview invitation');
    await f.router.execute({ kind: 'gmail', scope: 'unreadToday' }, userId);
    expect(f.digest.summarize).toHaveBeenLastCalledWith(userId, { from: new Date('2030-12-31T18:30:00Z'), to: now, unreadOnly: true, presentationLimit:10, oldestUnread:true,limit:10 }, expect.any(AbortSignal));
    f.digest.summarize.mockClear();
    await f.router.execute({ kind: 'gmail' }, userId);
    expect(f.digest.summarize).not.toHaveBeenCalled();
    f.gmail.status.mockResolvedValueOnce({ configured: true, connected: false, email: null });
    await f.router.execute({ kind: 'gmail', scope: 'recent' }, userId);
    expect(f.digest.summarize).not.toHaveBeenCalled();
  });
  it('returns source-validated job previews and discloses partial coverage', async () => {
    const f = fixture();
    const reply = await f.router.execute({ kind: 'jobs', query: 'Backend Engineer', location: 'Bengaluru' }, userId);
    expect(f.jobs.preview).toHaveBeenCalledWith({ query: 'Backend Engineer', location: 'Bengaluru' });
    expect(reply).toContain('https://job-boards.greenhouse.io/example/jobs/123');
    expect(reply).toContain('unavailable');
    expect(reply).toContain('not verified');
    expect(reply).toContain('No applications or notifications');
    f.jobs.preview.mockResolvedValueOnce({ items: [], sources: [{ ...source, status: 'unavailable' }], truncated: false });
    expect(await f.router.execute({ kind: 'jobs', query: 'Backend Engineer', location: '' }, userId)).toContain('No reliable search results');
  });
  it('reads saved briefing headers without copying sender, body or fetching mail', async () => {
    const f = fixture();
    const reply = await f.router.execute({ kind: 'briefing' }, userId);
    expect(f.briefings.list).toHaveBeenCalledWith(userId);
    expect(reply).toContain('2031-01-01');
    expect(reply).toContain('Saved header');
    expect(reply).not.toContain('secret-sender');
    expect(reply).not.toContain('secret-body');
    expect(f.digest.summarize).not.toHaveBeenCalled();
  });
  it('does not proceed on disconnected tools, failure, or cancellation', async () => {
    const f = fixture();
    f.calendar.status.mockResolvedValueOnce({ configured: true, connected: false });
    expect(await f.router.execute({ kind: 'calendar' }, userId)).toContain('not connected');
    expect(f.calendar.list).not.toHaveBeenCalled();
    f.calendar.list.mockRejectedValueOnce(new Error('private credential'));
    const failure = await f.router.execute({ kind: 'calendar' }, userId);
    expect(failure).toContain('unavailable');
    expect(failure).not.toContain('credential');
    const abort = new AbortController(); abort.abort();
    await expect(f.router.execute({ kind: 'gmail' }, userId, abort.signal)).rejects.toThrow();
    expect(f.gmail.status).not.toHaveBeenCalled();
  });
});

import { parseReminderRequest } from '../../src/agents/commands';

describe('local generic reminder', () => {
  it('resolves relative and local wall times, rejects ambiguous, missing and distant times', () => {
    expect(classifyCommand('Buddy remind me in 30 minutes')).toEqual({ kind: 'reminder', request: 'remind me in 30 minutes' });
    expect(classifyCommand('Remind me in 30 minutes and send email')).toBeNull();
    expect(parseReminderRequest('Remind me in 30 minutes', now, 'Asia/Kolkata')).toBe('2031-01-01T00:30:00.000Z');
    expect(parseReminderRequest('Remind me tomorrow at 6 pm', now, 'Asia/Kolkata')).toBe('2031-01-02T12:30:00.000Z');
    for (const text of ['Remind me at 6', 'Remind me in 0 minutes', 'Remind me in 721 hours', 'Remind me at 00:00', 'Remind me at 25:00'])
      expect(parseReminderRequest(text, now, 'UTC')).toBeNull();
    expect(parseReminderRequest('Remind me 2031-11-02 at 1:30 am', new Date('2031-11-01T00:00:00Z'), 'America/New_York')).toBeNull();
  });
  it('only proposes a generic push reminder after explicit action opt-in', async () => {
    const propose = vi.fn();
    const router = new CommandRouter({ now: () => now, jobsEnabled: () => true, briefings: fixture().briefings, approvals: { propose } });
    const command = classifyCommand('Remind me in 30 minutes')!;
    expect(await router.execute(command, userId, undefined, { id: 'run', allowActions: false })).toContain('No reminder was scheduled');
    expect(propose).not.toHaveBeenCalled();
    expect(await router.execute(command, userId, undefined, { id: 'run', allowActions: true })).toContain('Review in Approvals');
    expect(propose).toHaveBeenCalledExactlyOnceWith(userId, 'run', 'generic-reminder', 'schedule_reminder', { scheduledAt: '2031-01-01T00:30:00.000Z' });
  });
});

describe('device time across tools', () => {
  const run = { id: 'local', allowActions: true, deviceTimezone: 'Asia/Kolkata' };
  it('uses the phone date after midnight even if briefing defaults to UTC', async () => {
    const { gmail, calendar, briefings, digest } = fixture();
    briefings.settings.mockResolvedValue({ timezone: 'UTC' });
    const instant = new Date('2030-12-31T19:30:00Z');
    const router = new CommandRouter({ gmail, calendar, briefings, digest, now: () => instant });
    await router.execute({ kind: 'gmail', scope: 'today' }, userId, undefined, run);
    expect(digest.summarize).toHaveBeenCalledWith(userId, expect.objectContaining({ from: new Date('2030-12-31T18:30:00Z'), to: instant }), expect.any(AbortSignal));
    await router.execute({ kind: 'calendar', window: 'tomorrow' }, userId, undefined, run);
    expect(calendar.list).toHaveBeenCalledWith(userId, new Date('2031-01-01T18:30:00Z'), new Date('2031-01-02T18:30:00Z'), undefined, expect.any(AbortSignal));
  });
  it('proposes the local reminder and monitoring time without changing the briefing zone', async () => {
    const { jobs, briefings } = fixture();
    briefings.settings.mockResolvedValue({ timezone: 'UTC' });
    const propose = vi.fn();
    const router = new CommandRouter({ jobs, briefings, jobsEnabled: () => true, approvals: { propose }, now: () => now });
    const reply = await router.execute({ kind: 'reminder', request: 'Remind me tomorrow at 10 am' }, userId, undefined, run);
    expect(reply).toMatch(/10:00:00\s*AM.*Asia\/Kolkata/);
    expect(propose).toHaveBeenCalledWith(userId, run.id, 'generic-reminder', 'schedule_reminder', { scheduledAt: '2031-01-02T04:30:00.000Z' });
    await router.execute({ kind: 'jobs', query: null, monitor: 'Monitor developer jobs daily at 8 am' }, userId, undefined, run);
    expect(propose).toHaveBeenCalledWith(userId, run.id, 'job-monitor', 'job_monitor_configure', expect.objectContaining({ timezone: 'Asia/Kolkata', time: '08:00' }));
  });
});

it('recognizes explicit historical Calendar event windows without changing Gmail grammar',()=>{
  expect(planRequest('Show Calendar events between 2030-12-01 and 2030-12-03')).toEqual({kind:'single',command:{kind:'calendar',calendarHistory:{start:'2030-12-01',end:'2030-12-03'}}});
  expect(planRequest('Show my calendar yesterday')).toEqual({kind:'single',command:{kind:'calendar',window:'yesterday'}});
  expect(planRequest('Show my meetings in the last seven days')).toEqual({kind:'single',command:{kind:'calendar',calendarHistory:{days:7}}});
});
