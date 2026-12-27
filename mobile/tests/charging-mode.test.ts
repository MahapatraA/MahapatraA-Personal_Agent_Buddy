import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { ChargingSession, CHARGING_MODE_MS } from '../src/charging-mode';

const TOKEN = '11111111-2222-3333-4444-555555555555';
const OTHER = 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee';
function fixture() {
  const port = {
    eligible: vi.fn(() => true), start: vi.fn<() => Promise<string | null>>().mockResolvedValue(TOKEN),
    stop: vi.fn(async (_token: string) => {}), ended: vi.fn()
  };
  return { port, session: new ChargingSession(port) };
}
beforeEach(() => vi.useFakeTimers());
afterEach(() => { vi.clearAllTimers(); vi.useRealTimers(); });

describe('charging mode', () => {
  it('starts off and does not request native screen awake until opted in', async () => {
    const { port, session } = fixture();
    await vi.advanceTimersByTimeAsync(CHARGING_MODE_MS);
    expect(session.snapshot().phase).toBe('off'); expect(port.start).not.toHaveBeenCalled();
    expect(await session.start()).toBe(true); expect(session.snapshot().phase).toBe('active');
    expect(await session.start()).toBe(false); expect(port.start).toHaveBeenCalledOnce();
    expect(port.ended).not.toHaveBeenCalled();
  });
  it('leaves normal voice controls usable on denied or unsupported native lease', async () => {
    const { port, session } = fixture(); port.start.mockResolvedValue(null);
    expect(await session.start()).toBe(false); expect(session.snapshot().phase).toBe('off');
    expect(port.ended).not.toHaveBeenCalled();
    port.eligible.mockReturnValue(false);
    expect(await session.start()).toBe(false); expect(port.start).toHaveBeenCalledOnce();
  });
  it('clears only its own lease and ends its scoped wake/voice flow on manual disable', async () => {
    const { port, session } = fixture(); await session.start();
    session.stop(); await vi.advanceTimersByTimeAsync(0);
    expect(port.stop).toHaveBeenCalledExactlyOnceWith(TOKEN);
    expect(port.ended).toHaveBeenCalledOnce(); expect(session.snapshot().phase).toBe('off');
  });
  it('handles unplug/lock/background callbacks only for the matching lease', async () => {
    const { port, session } = fixture(); await session.start();
    session.nativeEnded(OTHER, 'powerOrLock'); expect(session.snapshot().phase).toBe('active');
    session.nativeEnded(TOKEN, 'powerOrLock'); session.nativeEnded(TOKEN, 'background');
    expect(session.snapshot().phase).toBe('off'); expect(port.ended).toHaveBeenCalledOnce();
    expect(port.stop).not.toHaveBeenCalled();
  });
  it('releases a lease returned after losing scope during native start', async () => {
    const { port, session } = fixture(); let resolve!: (token: string) => void;
    port.start.mockReturnValue(new Promise(r => { resolve = r; }));
    const pending = session.start(); session.stop(); resolve(TOKEN);
    expect(await pending).toBe(false); expect(port.stop).toHaveBeenCalledExactlyOnceWith(TOKEN);
    expect(session.snapshot().phase).toBe('off');
  });
  it('rejects a lease that is already natively ended before the promise resolves', async () => {
    const { port, session } = fixture(); let resolve!: (token: string) => void;
    port.start.mockReturnValue(new Promise(r => { resolve = r; }));
    const pending = session.start(); session.nativeEnded(TOKEN, 'powerOrLock'); resolve(TOKEN);
    expect(await pending).toBe(false); expect(session.snapshot().phase).toBe('off');
    expect(port.stop).toHaveBeenCalledExactlyOnceWith(TOKEN);
  });
  it('stops at the local deadline even if native event delivery fails', async () => {
    const { port, session } = fixture(); await session.start();
    await vi.advanceTimersByTimeAsync(CHARGING_MODE_MS - 1);
    expect(session.snapshot().phase).toBe('active');
    await vi.advanceTimersByTimeAsync(1);
    expect(port.stop).toHaveBeenCalledExactlyOnceWith(TOKEN);
    expect(port.ended).toHaveBeenCalledOnce(); expect(session.snapshot().phase).toBe('off');
  });
  it('does not allow a new lease while stop is pending and honors native end confirmation', async () => {
    const { port, session } = fixture(); await session.start();
    let resolve!: () => void; port.stop.mockReturnValue(new Promise(r => { resolve = r; }));
    session.stop(); expect(session.snapshot().phase).toBe('stopping');
    expect(await session.start()).toBe(false);
    session.nativeEnded(TOKEN, 'manual'); resolve(); await vi.advanceTimersByTimeAsync(0);
    expect(session.snapshot().phase).toBe('off'); expect(port.ended).toHaveBeenCalledOnce();
  });
  it('retains the lease when stop cannot be confirmed, and permits retry', async () => {
    const { port, session } = fixture(); await session.start();
    port.stop.mockRejectedValueOnce(Error()); session.stop(); await vi.advanceTimersByTimeAsync(0);
    expect(session.snapshot().phase).toBe('active'); expect(session.snapshot().notice).toContain('Could not confirm');
    expect(await session.start()).toBe(false);
    session.stop(); await vi.advanceTimersByTimeAsync(0);
    expect(session.snapshot().phase).toBe('off');
  });
});
