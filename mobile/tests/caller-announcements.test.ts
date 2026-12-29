import { describe, expect, it, vi } from 'vitest';
import { callerText, CallerAnnouncementsController, type CallerDevice } from '../src/caller-announcements';

function fixture() {
  let time = 10000;
  let foreground = true;
  let idle = true;
  let listener: (event: unknown) => void = () => {};
  let state: Awaited<ReturnType<CallerDevice['status']>> = { available: true, roleHeld: true, contactsGranted: true, nativeEnabled: false };
  const setEnabled = vi.fn(async (enabled: boolean): Promise<string | null> => {
    state = { ...state, nativeEnabled: enabled };
    return enabled ? 'session-1' : null;
  });
  const remove = vi.fn();
  const device: CallerDevice = {
    available: () => true, isForeground: () => foreground, status: async () => state,
    requestRole: vi.fn(), manageRole: vi.fn(), requestContacts: vi.fn(async () => true), setEnabled,
    subscribe: fn => { listener = fn; return remove; }
  };
  const voice = { idle: () => idle, speak: vi.fn(), cancel: vi.fn() };
  const manager = new CallerAnnouncementsController(device, voice, () => time);
  const emit = (name: string | null = 'Mom', session = 'session-1', createdAt = time) => listener({ name, session, createdAt });
  return { manager, device, voice, setEnabled, remove, emit, setTime: (n: number) => time = n, setForeground: (v: boolean) => foreground = v,
    setIdle: (v: boolean) => idle = v, updateState: (data: Partial<typeof state>) => state = { ...state, ...data } };
}

describe('caller event privacy and consent', () => {
  it('accepts bounded contact labels and generic unidentified callers only, not numbers or stale events', () => {
    expect(callerText({ session: 's', name: 'Mom', createdAt: 10000 }, 's', 10000)).toBe('Incoming call from Mom.');
    expect(callerText({ session: 's', name: null, createdAt: 10000 }, 's', 10000)).toBe('Incoming call from an unidentified caller.');
    for (const name of ['+919000000000', 'Mom 123', '<speak>Dad</speak>', 'Mom\n', 'a'.repeat(81), '']) {
      expect(callerText({ session: 's', name, createdAt: 10000 }, 's', 10000)).toBeNull();
    }
    expect(callerText({ session: 'other', name: 'Mom', createdAt: 10000 }, 's', 10000)).toBeNull();
    expect(callerText({ session: 's', name: 'Mom', createdAt: 7000 }, 's', 10000)).toBeNull();
  });
  it('requires fresh explicit session authorization and role and contacts permission', async () => {
    const f = fixture();
    f.emit();
    expect(f.voice.speak).not.toHaveBeenCalled();
    f.updateState({ contactsGranted: false });
    expect(await f.manager.enable()).toBe(false);
    expect(f.setEnabled).not.toHaveBeenCalled();
    f.updateState({ contactsGranted: true, roleHeld: false });
    expect(await f.manager.enable()).toBe(false);
    f.updateState({ roleHeld: true });
    expect(await f.manager.enable()).toBe(true);
    f.emit('Mom'); f.emit('Dad');
    expect(f.voice.speak).toHaveBeenCalledExactlyOnceWith('Incoming call from Mom.');
    f.setTime(16000); f.emit(null);
    expect(f.voice.speak).toHaveBeenLastCalledWith('Incoming call from an unidentified caller.');
  });
  it('allows separately selected Buddy Phone with explicit announcement consent and stops on role loss', async () => {
    const f = fixture();
    f.updateState({ roleHeld: false, dialerHeld: true, componentReady: false });
    f.emit();
    expect(f.voice.speak).not.toHaveBeenCalled();
    expect(await f.manager.enable()).toBe(true);
    f.emit();
    expect(f.voice.speak).toHaveBeenCalledOnce();
    f.updateState({ dialerHeld: false });
    await f.manager.status();
    expect(f.manager.enabled()).toBe(false);
    f.setTime(16000); f.emit();
    expect(f.voice.speak).toHaveBeenCalledOnce();
  });
  it('ignores background, queued, busy and revoked events; stops only caller playback', async () => {
    const f = fixture();
    await f.manager.enable();
    f.setForeground(false); f.manager.background(); f.emit();
    f.setForeground(true); f.setTime(10500); f.emit('Mom', 'session-1', 10000);
    f.setIdle(false); f.emit(); f.setIdle(true);
    expect(f.voice.speak).not.toHaveBeenCalled();
    expect(f.voice.cancel).toHaveBeenCalled();
    f.updateState({ roleHeld: false });
    await f.manager.status();
    f.emit();
    expect(f.manager.enabled()).toBe(false);
    expect(f.voice.speak).not.toHaveBeenCalled();
    expect(f.setEnabled).toHaveBeenLastCalledWith(false);
    f.manager.close(); expect(f.remove).toHaveBeenCalledOnce();
  });
  it('does not finish enabling after logout while a role check is pending', async () => {
    const f = fixture();
    let resolve!: (value: Awaited<ReturnType<CallerDevice['status']>>) => void;
    f.device.status = () => new Promise(r => { resolve = r; });
    const result = f.manager.enable();
    f.manager.close();
    resolve({ available: true, roleHeld: true, contactsGranted: true, nativeEnabled: false });
    expect(await result).toBe(false);
    expect(f.setEnabled).not.toHaveBeenCalledWith(true);
  });
  it('ignores late native enable results after session closure', async () => {
    const f = fixture();
    let resolve!: (token: string) => void;
    f.setEnabled.mockImplementationOnce(() => new Promise(r => { resolve = r; }));
    const enabling = f.manager.enable();
    await Promise.resolve();
    f.manager.close();
    resolve('session-1');
    expect(await enabling).toBe(false);
    expect(f.setEnabled).toHaveBeenLastCalledWith(false);
    f.emit();
    expect(f.voice.speak).not.toHaveBeenCalled();
  });
  it('clears authorization when native activity teardown disables the gate', async () => {
    const f = fixture();
    await f.manager.enable();
    f.updateState({ nativeEnabled: false });
    await f.manager.status();
    expect(f.manager.enabled()).toBe(false);
  });
});

describe('caller rule changes and authorization', () => {
  it('requires fresh consent after a rule change and applies only the new policy', async () => {
    const f = fixture();
    await f.manager.enable();
    const rules = f.manager.rulesSnapshot();
    rules.identified = 'generic';
    rules.unidentified = 'off';
    expect(await f.manager.applyRules(rules)).toBe(true);
    expect(f.manager.enabled()).toBe(false);
    expect(f.setEnabled).toHaveBeenLastCalledWith(false);
    f.emit('Mom'); expect(f.voice.speak).not.toHaveBeenCalled();
    f.setEnabled.mockImplementationOnce(async () => 'session-2');
    expect(await f.manager.enable()).toBe(true);
    f.emit('Mom', 'session-1');
    f.emit(null, 'session-2');
    expect(f.voice.speak).not.toHaveBeenCalled();
    f.emit('Mom', 'session-2');
    expect(f.voice.speak).toHaveBeenCalledExactlyOnceWith('Incoming call.');
  });
  it('keeps rule edits isolated from the live policy until apply, then resets at close', async () => {
    const f = fixture();
    const draft = f.manager.rulesSnapshot();
    draft.identified = 'off';
    expect(f.manager.rulesSnapshot().identified).toBe('name');
    expect(await f.manager.applyRules(draft)).toBe(true);
    draft.identified = 'generic';
    expect(f.manager.rulesSnapshot().identified).toBe('off');
    f.manager.close();
    expect(f.manager.rulesSnapshot().identified).toBe('name');
    expect(await f.manager.applyRules(draft)).toBe(false);
  });
  it('does not apply invalid or background edits', async () => {
    const f = fixture();
    await f.manager.enable();
    expect(await f.manager.applyRules({ identified: 'reject' })).toBe(false);
    f.setForeground(false);
    expect(await f.manager.applyRules(f.manager.rulesSnapshot())).toBe(false);
    expect(f.manager.enabled()).toBe(true);
  });
  it('does not apply a rule change that finishes after logout', async () => {
    const f = fixture();
    let resolve!: () => void;
    f.setEnabled.mockImplementationOnce(() => new Promise(r => { resolve = () => r(null); }));
    const draft = f.manager.rulesSnapshot(); draft.identified = 'off';
    const pending = f.manager.applyRules(draft);
    f.manager.close(); resolve();
    expect(await pending).toBe(false);
    expect(f.manager.rulesSnapshot().identified).toBe('name');
  });
});

describe('separate locked/background caller announcement consent', () => {
  it('requires supported native mode and phone-state permission independently of foreground alerts', async () => {
    const f = fixture();
    f.device.enableBackground = vi.fn(async () => 'native-session');
    expect(await f.manager.enable(true)).toBe(false);
    f.updateState({ backgroundSupported: true, phoneStateGranted: false });
    expect(await f.manager.enable(true)).toBe(false);
    expect(f.device.enableBackground).not.toHaveBeenCalled();
    expect(await f.manager.enable()).toBe(true);
    expect(f.manager.backgroundEnabled()).toBe(false);
    await f.manager.disable();
    f.updateState({ phoneStateGranted: true });
    expect(await f.manager.enable(true)).toBe(true);
    expect(f.device.enableBackground).toHaveBeenCalledWith(f.manager.rulesSnapshot());
    expect(f.manager.backgroundEnabled()).toBe(true);
    f.setForeground(false); f.manager.background(); f.emit('Mom', 'native-session');
    expect(f.voice.speak).not.toHaveBeenCalled(); // no background JS TTS
    f.setForeground(true); f.updateState({ nativeEnabled: true, backgroundEnabled: true, phoneStateGranted: false });
    await f.manager.status();
    expect(f.manager.enabled()).toBe(false);
    expect(f.setEnabled).toHaveBeenLastCalledWith(false);
  });

  it('revokes a stale native grant after sign-out without touching another token', async () => {
    const f = fixture();
    f.updateState({ backgroundSupported: true, phoneStateGranted: true });
    let resolve!: (token: string) => void;
    f.device.enableBackground = vi.fn(() => new Promise<string>(r => { resolve = r; }));
    f.device.revoke = vi.fn(async () => {});
    const pending = f.manager.enable(true); await Promise.resolve();
    f.manager.close();
    resolve('old-native-token');
    expect(await pending).toBe(false);
    expect(f.device.revoke).toHaveBeenCalledExactlyOnceWith('old-native-token');
    expect(f.manager.backgroundEnabled()).toBe(false);
  });
});
