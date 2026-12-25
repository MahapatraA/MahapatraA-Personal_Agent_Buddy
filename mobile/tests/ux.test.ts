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
