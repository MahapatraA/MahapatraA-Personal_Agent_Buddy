import { describe, expect, it, vi } from 'vitest';
import { classifyCommand, CommandRouter } from '../../src/agents/commands';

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
    expect(classifyCommand('Buddy summarise all my emails')).toEqual({ kind: 'gmail', scope: 'recent' });
    expect(classifyCommand("Can you summerise my today's Gmail?")).toEqual({ kind: 'gmail', scope: 'today' });
    expect(classifyCommand('Summarise my unread emails today')).toEqual({ kind: 'gmail', scope: 'unreadToday' });
    expect(classifyCommand('Search newly listed jobs for Backend Engineer')).toEqual({ kind: 'jobs', query: 'Backend Engineer', location: '', newOnly: true });
    expect(classifyCommand("Buddy what's on my calendar?")).toEqual({ kind: 'calendar' });
    expect(classifyCommand('Find software engineer jobs in Bengaluru')).toEqual({ kind: 'jobs', query: 'software engineer', location: 'Bengaluru' });
    expect(classifyCommand('Search jobs for Backend Engineer in India')).toEqual({ kind: 'jobs', query: 'Backend Engineer', location: 'India' });
    expect(classifyCommand('Find jobs')).toEqual({ kind: 'jobs', query: null });
    expect(classifyCommand('Read my daily briefing')).toEqual({ kind: 'briefing' });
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
      from: new Date('2030-12-31T18:30:00Z'), to: now, unreadOnly: false
    }, expect.any(AbortSignal));
    expect(result).toContain('Today (Asia/Kolkata)');
    expect(result).toContain('Interview invitation');
    await f.router.execute({ kind: 'gmail', scope: 'unreadToday' }, userId);
    expect(f.digest.summarize).toHaveBeenLastCalledWith(userId, { from: new Date('2030-12-31T18:30:00Z'), to: now, unreadOnly: true }, expect.any(AbortSignal));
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
