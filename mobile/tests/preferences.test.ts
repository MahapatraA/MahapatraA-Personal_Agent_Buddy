import { describe, expect, it, vi } from 'vitest';
import { defaultPreferences, PreferencesController, mayRetryWithPreferences, type ChatPreferences, type PreferenceStorage } from '../src/preferences';

function fixture(initial: string | null = null) {
  let value = initial;
  const storage: PreferenceStorage = {
    read: vi.fn(async () => value),
    write: vi.fn(async next => { value = next; }),
    clear: vi.fn(async () => { value = null; })
  };
  const make = (origin = 'https://buddy.example') => new PreferencesController(storage, origin, () => {});
  return { storage, make, value: () => value };
}
describe('account-scoped device preferences', () => {
  it('persists explicit choices across app restarts without persisting other grants', async () => {
    const { make, value } = fixture();
    const first = make();
    await first.open('owner', false);
    expect(first.snapshot().prefs).toEqual(defaultPreferences());
    await first.change('owner', { useMemory: true, allowActions: true, voiceLanguage: 'en-IN' });
    expect(Object.keys(JSON.parse(value()!)).sort()).toEqual(['allowActions', 'origin', 'owner', 'useMemory', 'v', 'voiceLanguage'].sort());
    const restarted = make();
    await restarted.open('owner', true);
    expect(restarted.snapshot().prefs).toEqual({ useMemory: true, allowActions: true, voiceLanguage: 'en-IN' });
    await restarted.change('owner', { useMemory: false });
    expect(restarted.snapshot().prefs.allowActions).toBe(true);
    const next = make(); await next.open('owner', true);
    expect(next.snapshot().prefs.useMemory).toBe(false);
  });
  it('never restores another account or backend and rejects a stale owner update', async () => {
    const { make } = fixture();
    const first = make(); await first.open('a', false); await first.change('a', { useMemory: true, allowActions: true });
    const other = make(); await other.open('b', true); await other.change('a', { useMemory: true });
    expect(other.snapshot().prefs).toEqual(defaultPreferences());
    const otherOrigin = make('https://other.example'); await otherOrigin.open('a', true);
    expect(otherOrigin.snapshot().prefs).toEqual(defaultPreferences());
  });
  it('clears on sign-out and starts explicit sign-in with defaults', async () => {
    const { make, value } = fixture();
    const first = make(); await first.open('a', false); await first.change('a', { useMemory: true });
    await first.close(); expect(value()).toBeNull(); expect(first.snapshot().owner).toBeNull();
    await first.open('a', true); expect(first.snapshot().prefs).toEqual(defaultPreferences());
    await first.change('a', { allowActions: true });
    const second = make(); await second.open('a', false);
    expect(second.snapshot().prefs).toEqual(defaultPreferences()); expect(value()).toBeNull();
  });
  it.each(['not JSON', '{"v":1,"owner":"a","origin":"https://buddy.example","useMemory":"true","allowActions":true,"voiceLanguage":"en-IN"}', '{"v":2,"owner":"a","origin":"https://buddy.example","useMemory":true,"allowActions":true,"voiceLanguage":"en-IN"}'])('fails closed on invalid or unknown persisted preference %s', async raw => {
    const prefs = fixture(raw).make(); await prefs.open('a', true);
    expect(prefs.snapshot().prefs).toEqual(defaultPreferences());
  });
  it('does not enable new consent until storage succeeds and revokes immediately', async () => {
    const { make, storage } = fixture(); const prefs = make(); await prefs.open('a', false);
    let release!: () => void;
    vi.mocked(storage.write).mockImplementationOnce(() => new Promise(resolve => { release = resolve; }));
    const work = prefs.change('a', { useMemory: true }); await Promise.resolve();
    expect(prefs.snapshot().prefs.useMemory).toBe(false); expect(prefs.snapshot().busy).toBe(true);
    release(); await work; expect(prefs.snapshot().prefs.useMemory).toBe(true);
    vi.mocked(storage.write).mockRejectedValueOnce(new Error('storage unavailable'));
    const revoke = prefs.change('a', { useMemory: false });
    expect(prefs.snapshot().prefs.useMemory).toBe(false);
    await revoke; expect(prefs.snapshot().error).toBeTruthy(); expect(storage.clear).toHaveBeenCalledTimes(2);
  });
  it('serializes logout after an in-flight write and never resurrects stale consent', async () => {
    const { make, storage, value } = fixture(); const prefs = make(); await prefs.open('a', false);
    let release!: () => void;
    const write = storage.write;
    vi.mocked(storage.write).mockImplementationOnce(async next => { await new Promise<void>(resolve => { release = resolve; }); await write(next); });
    const work = prefs.change('a', { allowActions: true }); await Promise.resolve();
    const closing = prefs.close(); expect(prefs.snapshot().prefs.allowActions).toBe(false);
    release(); await Promise.all([work, closing]); expect(value()).toBeNull();
    expect(prefs.snapshot().owner).toBeNull();
  });
  it('does not publish a stale restore after account closure', async () => {
    const { make, storage } = fixture(); const prefs = make();
    let resolve!: (value: string | null) => void;
    vi.mocked(storage.read).mockImplementationOnce(() => new Promise(r => { resolve = r; }));
    const restoring = prefs.open('a', true); await Promise.resolve();
    const closing = prefs.close();
    resolve(JSON.stringify({v: 1, owner: 'a', origin: 'https://buddy.example', useMemory: true, allowActions: true, voiceLanguage: 'en-IN'}));
    await Promise.all([restoring, closing]); expect(prefs.snapshot().prefs).toEqual(defaultPreferences()); expect(prefs.snapshot().owner).toBeNull();
  });
});

describe('retry consent and validated settings', () => {
  it('never retries a frozen payload with withdrawn consent or while consent is saving', () => {
    expect(mayRetryWithPreferences({ useMemory: true }, defaultPreferences(), false)).toBe(false);
    expect(mayRetryWithPreferences({ allowActions: true }, defaultPreferences(), false)).toBe(false);
    const enabled = { ...defaultPreferences(), useMemory: true, allowActions: true };
    expect(mayRetryWithPreferences({ useMemory: true, allowActions: true }, enabled, true)).toBe(false);
    expect(mayRetryWithPreferences({ useMemory: true, allowActions: true }, enabled, false)).toBe(true);
    expect(mayRetryWithPreferences({}, defaultPreferences(), false)).toBe(true);
  });
  it('does not persist unknown fields or malformed runtime values as grants', async () => {
    const { make, value } = fixture(); const controller = make();
    await controller.open('a', false);
    await controller.change('a', { useMemory: 'true', allowActions: 1, voiceLanguage: 'unknown', microphone: true } as unknown as Partial<ChatPreferences>);
    expect(controller.snapshot().prefs).toEqual(defaultPreferences());
    expect(JSON.parse(value()!)).not.toHaveProperty('microphone');
  });
});

describe('unrecoverable consent persistence', () => {
  it('locks preferences and invalidates the authenticated session if write and deletion both fail', async () => {
    const { storage } = fixture();
    const invalidate = vi.fn();
    const controller = new PreferencesController(storage, 'https://buddy.example', () => {}, invalidate);
    await controller.open('a', false);
    await controller.change('a', { useMemory: true, allowActions: true });
    vi.mocked(storage.write).mockRejectedValueOnce(new Error('write failed'));
    vi.mocked(storage.clear).mockRejectedValueOnce(new Error('delete failed'));
    await controller.change('a', { useMemory: false });
    expect(controller.snapshot().prefs).toEqual(defaultPreferences());
    expect(controller.snapshot().busy).toBe(true);
    expect(invalidate).toHaveBeenCalledTimes(1);
    await controller.change('a', { useMemory: true });
    expect(controller.snapshot().prefs.useMemory).toBe(false);
  });
});
