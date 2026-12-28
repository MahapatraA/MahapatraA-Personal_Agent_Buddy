import { describe, it, expect, vi } from 'vitest';
import { waitForVoiceWindow } from '../src/voice-window';
describe('native activity readiness', () => {
  it('waits for delayed modal dismissal instead of starting early', async () => {
    const ready = vi.fn().mockResolvedValueOnce(false).mockResolvedValueOnce(false).mockResolvedValue(true);
    const sleep = vi.fn(async () => {});
    expect(await waitForVoiceWindow(() => true, ready, sleep)).toBe(true);
    expect(ready).toHaveBeenCalledTimes(3); expect(sleep).toHaveBeenCalledTimes(2);
  });
  it('invalidates delayed successful readiness when the scope is cancelled', async () => {
    let current = true;
    expect(await waitForVoiceWindow(() => current, async () => { current = false; return true; })).toBe(false);
  });
  it('bounds waiting for an unavailable or locked window', async () => {
    const ready = vi.fn(async () => false);
    expect(await waitForVoiceWindow(() => true, ready, async () => {}, 3)).toBe(false);
    expect(ready).toHaveBeenCalledTimes(3);
  });
});

it('stops waiting when the native focus probe never replies', async () => {
  vi.useFakeTimers();
  try {
    const ready = vi.fn(() => new Promise<boolean>(() => {}));
    const result = waitForVoiceWindow(() => true, ready);
    await vi.advanceTimersByTimeAsync(3000);
    expect(await result).toBe(false);
    expect(ready).toHaveBeenCalledOnce();
  } finally { vi.useRealTimers(); }
});
