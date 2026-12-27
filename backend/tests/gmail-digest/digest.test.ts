import { describe, expect, it, vi } from 'vitest';
import { buildDigest, formatDigest, MAX_DIGEST_MESSAGES } from '../../src/integrations/gmail-digest/digest';
import { inboxQuery, scanInboxPages } from '../../src/integrations/gmail-digest/scan';
import { GmailDigestService } from '../../src/integrations/gmail-digest/service';
import { localDayStart } from '../../src/briefings/schedule';
const from = new Date('2031-01-01T08:00:00Z'), to = new Date('2031-01-02T08:00:00Z');
const mail = (id: string, subject = 'News', snippet = 'Example excerpt') => ({ id, subject, snippet, from: 'private@example.test', date: 'today', text: 'SECRET FULL BODY' });
describe('bounded private Gmail digest', () => {
  it('counts categories, prioritizes career/action cues and hides security details', () => {
    const scan = { items: [mail('1','Newsletter'), mail('2','Interview invitation','Please confirm by Friday'), mail('3','Your OTP 123456','Code 123456'), mail('4','Invoice','Payment link https://example.test/token'), mail('2','Interview invitation','Please confirm by Friday')], complete: true };
    const digest = buildDigest(scan, from, to);
    expect(digest.scanned).toBe(4);
    expect(digest.counts).toEqual({ career: 1, action: 0, security: 1, finance: 1, updates: 1, other: 0 });
    expect(digest.highlights[0]).toMatchObject({ category: 'career', actionCue: true });
    const rendered = formatDigest(digest);
    expect(rendered).toContain('Please confirm by Friday');
    for (const secret of ['123456', 'SECRET FULL BODY', 'private@example.test', 'https://example.test/token']) expect(rendered).not.toContain(secret);
    expect(rendered).toContain('No content was sent to an AI provider');
  });
  it('bounds scanned messages and highlights and discloses partial coverage', () => {
    const digest = buildDigest({ items: Array.from({ length: 50 }, (_, i) => mail(String(i), 'x'.repeat(400), 'x'.repeat(700))), complete: true }, from, to);
    expect(digest.scanned).toBe(MAX_DIGEST_MESSAGES);
    expect(digest.highlights).toHaveLength(10);
    expect(digest.highlights[0].subject.length).toBe(160);
    expect(digest.highlights[0].excerpt.length).toBe(220);
    expect(digest.complete).toBe(false);
    expect(formatDigest(digest)).toContain('Partial scan');
  });
  it('uses only bounded inbox search fields and local timezone midnight', () => {
    expect(inboxQuery({ from, to })).toBe('in:inbox after:' + from.getTime()/1000 + ' before:' + to.getTime()/1000);
    expect(inboxQuery({ from, to, unreadOnly: true })).toContain('is:unread');
    expect(() => inboxQuery({ from: new Date(0), to })).toThrow();
    expect(localDayStart('Asia/Kolkata', new Date('2031-01-02T08:00:00Z')).toISOString()).toBe('2031-01-01T18:30:00.000Z');
    expect(localDayStart('America/New_York', new Date('2026-03-08T18:00:00Z')).toISOString()).toBe('2026-03-08T05:00:00.000Z');
  });
  it('paginates with a cap, strips full message fields, deduplicates and stops cycles', async () => {
    const search = vi.fn().mockResolvedValueOnce({ items: [mail('a')], nextPageToken: 'next' })
      .mockResolvedValueOnce({ items: [mail('a'), mail('b')], nextPageToken: 'next' });
    const result = await scanInboxPages(search, { from, to }, new AbortController().signal);
    expect(result).toEqual({ items: [{ id: 'a', subject: 'News', snippet: 'Example excerpt' }, { id: 'b', subject: 'News', snippet: 'Example excerpt' }], complete: false });
    expect(search).toHaveBeenCalledTimes(2);
    expect(search.mock.calls[1][1]).toBe('next');
    const pages = vi.fn().mockImplementation(async (_query, token) => ({ items: [mail(token ?? 'initial')], nextPageToken: String(Number(token ?? 0) + 1) }));
    expect((await scanInboxPages(pages, { from, to }, new AbortController().signal)).complete).toBe(false);
    expect(pages).toHaveBeenCalledTimes(5);
  });
  it('honors the requested message limit without claiming a complete scan', async () => {
    const search = vi.fn().mockResolvedValue({ items: [mail('a'), mail('b'), mail('c')], nextPageToken: null });
    const result = await scanInboxPages(search, { from, to, limit: 2 }, new AbortController().signal);
    expect(result.items.map(item => item.id)).toEqual(['a', 'b']);
    expect(result.complete).toBe(false);
  });
  it('distinguishes first-page failure, partial page failure, empty success and revoked consent', async () => {
    const signal = new AbortController().signal;
    const search = vi.fn().mockRejectedValueOnce(Error('offline'));
    await expect(scanInboxPages(search, { from, to }, signal)).rejects.toThrow();
    search.mockResolvedValueOnce({ items: [mail('a')], nextPageToken: 'next' }).mockRejectedValueOnce(Error('offline'));
    expect((await scanInboxPages(search, { from, to }, signal)).complete).toBe(false);
    search.mockResolvedValueOnce({ items: [], nextPageToken: null });
    expect(await scanInboxPages(search, { from, to }, signal)).toEqual({ items: [], complete: true });
    search.mockClear().mockResolvedValueOnce({ items: [mail('a')], nextPageToken: 'next' });
    const gate = vi.fn().mockResolvedValueOnce(true).mockResolvedValueOnce(false);
    await expect(scanInboxPages(search, { from, to }, signal, gate)).rejects.toThrow('invalidated');
    expect(search).toHaveBeenCalledOnce();
  });
  it('passes owner, window and authorization gate to scan and honors cancellation', async () => {
    const scanInbox = vi.fn().mockResolvedValue({ items: [mail('a')], complete: true });
    const digest = new GmailDigestService({ scanInbox });
    const controller = new AbortController(), beforePage = vi.fn().mockResolvedValue(true);
    expect((await digest.summarize('owner', { from, to }, controller.signal, beforePage)).scanned).toBe(1);
    expect(scanInbox).toHaveBeenCalledExactlyOnceWith('owner', { from, to }, controller.signal, beforePage);
    controller.abort();
    await expect(digest.summarize('owner', { from, to }, controller.signal)).rejects.toThrow();
    expect(scanInbox).toHaveBeenCalledOnce();
  });
});
