import { describe, expect, it } from 'vitest';
import { canSendMessage, consentSummary, palette } from '../src/ux';

describe('chat message UX', () => {
  const state = { historyReady: true, busy: false, voiceBusy: false, hasMore: false, pending: false, draft: 'hello' };
  it('requires loaded and current history before sending a new request', () => {
    expect(canSendMessage(state)).toBe(true);
    expect(canSendMessage({ ...state, historyReady: false })).toBe(false);
    expect(canSendMessage({ ...state, hasMore: true })).toBe(false);
    expect(canSendMessage({ ...state, draft: '   ' })).toBe(false);
  });
  it('allows rechecking a pending request without creating a new message, but not while busy', () => {
    const pending = { ...state, historyReady: false, pending: true, draft: '' };
    expect(canSendMessage(pending)).toBe(true);
    expect(canSendMessage({ ...pending, busy: true })).toBe(false);
    expect(canSendMessage({ ...pending, voiceBusy: true })).toBe(false);
    expect(canSendMessage({ ...pending, hasMore: true })).toBe(false);
  });
  it('keeps the exact opt-ins visible when controls are closed', () => {
    expect(consentSummary(false, false)).toBe('Memory off · Actions off');
    expect(consentSummary(true, false)).toBe('Memory on · Actions off');
    expect(consentSummary(false, true)).toBe('Memory off · Actions on');
    expect(consentSummary(true, true)).toBe('Memory on · Actions on');
  });
  it('has readable contrast for important text pairs', () => {
    const luminance = (hex: string) => {
      const values = [1, 3, 5].map(i => parseInt(hex.slice(i, i + 2), 16) / 255)
        .map(v => v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4);
      return 0.2126 * values[0] + 0.7152 * values[1] + 0.0722 * values[2];
    };
    for (const [a, b] of [[palette.ink, palette.background], [palette.muted, palette.background],
      [palette.surface, palette.primary], [palette.danger, palette.dangerSoft], [palette.primaryPressed, palette.primarySoft]]) {
      const [lo, hi] = [luminance(a), luminance(b)].sort((x, y) => x - y);
      expect((hi + 0.05) / (lo + 0.05)).toBeGreaterThanOrEqual(4.5);
    }
  });
});

import { keyboardOverlap, chatCommands, officialJobLinks, webSourceLinks } from '../src/ux';

describe('unified conversation controls', () => {
  it('compensates only for remaining keyboard overlap, not a native resize', () => {
    expect(keyboardOverlap(100, 700, 500)).toBe(300);
    expect(keyboardOverlap(100, 400, 500)).toBe(0);
    expect(keyboardOverlap(100, 700, null)).toBe(0);
    expect(keyboardOverlap(100, 700, 0)).toBe(700);
    expect(keyboardOverlap(NaN, 700, 500)).toBe(0);
  });
  it('offers editable examples without any action authorization', () => {
    expect(chatCommands.length).toBe(8);
    expect(chatCommands).toContainEqual({ label: 'Search the web', draft: 'Search the web for ' });
    expect(chatCommands.every(command => Object.keys(command).sort().join(',') === 'draft,label')).toBe(true);
  });
  it('allows canonical links only from local job results, deduplicates, rejects lookalikes and queries', () => {
    const good = 'https://boards.greenhouse.io/example/jobs/123';
    const lever = 'https://jobs.lever.co/example/00000000-0000-4000-8000-000000000001';
    expect(officialJobLinks([good, lever, good, good + '?x=1', good + '#frag', good.replace('https:', 'http:'), good.replace('boards.greenhouse.io', 'boards.greenhouse.io.evil.test'), good.replace('https://', 'https://bad@'), good.replace('/jobs/', '/other/'), 'See ' + good].join('\n'), 'jobs')).toEqual([good, lever]);
    expect(officialJobLinks(good, 'gmail')).toEqual([]);
    expect(officialJobLinks(good)).toEqual([]);
  });
});

describe('web search source links', () => {
  const header = 'Web sources (provider-returned links):';
  const url = 'https://developer.android.com/about/versions';
  const reply = ['Answer [1]', '', header, '[1] Android', url].join('\n');
  it('only exposes links from a marked server web reply', () => {
    expect(webSourceLinks(reply, 'web')).toEqual([{ id: 1, title: 'Android', url }]);
    expect(webSourceLinks(reply, 'jobs')).toEqual([]);
    expect(webSourceLinks(reply)).toEqual([]);
    expect(webSourceLinks(url, 'web')).toEqual([]);
  });
  it('rejects bogus footer, duplicate IDs, untrusted schemes and local addresses', () => {
    for (const bad of ['javascript:alert(1)', 'http://developer.android.com', 'https://localhost/', 'https://127.0.0.1/', 'https://user@developer.android.com/', 'https://192.168.0.1/', 'https://evil.internal/', 'https://developer.android.com:1234/', 'https://developer.android.com\\@evil.com/']) {
      expect(webSourceLinks([header, '[1] Source', bad].join('\n'), 'web')).toEqual([]);
    }
    expect(webSourceLinks(reply + '\n[1] Duplicate\nhttps://android.com/', 'web')).toEqual([]);
    expect(webSourceLinks(reply + '\nUnexpected footer', 'web')).toEqual([]);
  });
});
