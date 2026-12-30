import { describe, expect, it, vi } from 'vitest';
import { PushManager, describeBackgroundRun, type PushApi, type PushNative, type PushStorage } from '../src/push-manager';

const user = 'user-a', id = '11111111-1111-4111-8111-111111111111';
function fixture(owner: string | null = null) {
  let current = owner, registered = false, permission = true, configured = true, token = 'mock-token-one';
  let refresh: (() => void) | undefined;
  const api: PushApi = {
    notificationStatus: vi.fn(async () => ({ enabled: configured })),
    notificationRegistration: vi.fn(async () => ({ registered })),
    registerNotification: vi.fn(async () => { registered = true; return { registered }; }),
    removeNotification: vi.fn(async () => { registered = false; return { registered }; }),
    testNotification: vi.fn(async () => ({ accepted: true }))
  };
  const storage: PushStorage = { installationId: async () => id, owner: async () => current, setOwner: async v => { current = v; } };
  const unsubscribe = vi.fn();
  const native: PushNative = { available: () => true, platform: 'android',
    permission: vi.fn(async () => permission), token: vi.fn(async () => token), stop: vi.fn(async () => undefined),
    subscribe: vi.fn(callback => { refresh = callback; return unsubscribe; }) };
  const manager = new PushManager(api, storage, native, user, vi.fn());
  return { api, storage, native, manager, unsubscribe, deny: () => { permission = false; }, disableBackend: () => { configured = false; },
    rotate: () => { token = 'mock-token-two'; refresh?.(); }, owner: () => current };
}
describe('notification opt-in', () => {
  it('registers tracked capability, restores durable receipts, uploads within owner consent and retries a failed upload', async () => {
    const f = fixture(user), binding = 'a'.repeat(64);
    const receipt = { deliveryId:id,kind:'reminder' as const,receivedAt:Date.now(),display:'posted' as const };
    f.native.tracked = () => true;
    f.native.configureReceipts = vi.fn(async()=>undefined);
    f.native.clearReceipts = vi.fn(async()=>undefined);
    f.native.receiptHistory = vi.fn(async()=>[receipt]);
    f.api.uploadNotificationReceipts = vi.fn().mockRejectedValueOnce(Error('offline')).mockResolvedValue({saved:true});
    vi.mocked(f.api.registerNotification).mockResolvedValue({registered:true,deliveryBinding:binding});
    await f.manager.sync();
    expect(f.api.registerNotification).toHaveBeenCalledWith(id,'mock-token-one','android',true);
    expect(f.native.configureReceipts).toHaveBeenCalledWith(id,binding);
    expect(f.manager.receiptHistory()).toEqual([receipt]);
    expect(f.api.uploadNotificationReceipts).toHaveBeenCalledWith(id,[{ deliveryId:id,receivedAt:receipt.receivedAt,display:'posted' }]);
    const calls = vi.mocked(f.api.uploadNotificationReceipts).mock.calls.length;
    await f.manager.sync();
    expect(f.api.uploadNotificationReceipts).toHaveBeenCalledTimes(calls);
    await f.manager.signOut();
    expect(f.native.clearReceipts).toHaveBeenCalled();
    expect(f.manager.receiptHistory()).toEqual([]);
  });
  it('does not request tracked history for somebody else’s owner marker', async () => {
    const f = fixture('other');
    f.native.receiptHistory = vi.fn(async()=>[]);
    f.native.clearReceipts = vi.fn(async()=>undefined);
    await f.manager.sync();
    expect(f.native.receiptHistory).not.toHaveBeenCalled();
    expect(f.native.clearReceipts).toHaveBeenCalled();
  });
  it('does not ask for OS permission or register a token without consent', async () => {
    const f = fixture();
    await f.manager.sync();
    expect(f.native.permission).not.toHaveBeenCalled(); expect(f.native.token).not.toHaveBeenCalled();
    expect(f.api.registerNotification).not.toHaveBeenCalled();
    expect((await f.manager.status()).registered).toBe(false);
  });
  it('requests permission on enable, registers and refreshes only the current user’s installation', async () => {
    const f = fixture();
    await f.manager.enable();
    expect(f.native.permission).toHaveBeenCalledWith(true);
    expect(f.api.registerNotification).toHaveBeenCalledWith(id, 'mock-token-one', 'android');
    expect(f.owner()).toBe(user);
    f.rotate(); await f.manager.sync();
    expect(f.api.registerNotification).toHaveBeenLastCalledWith(id, 'mock-token-two', 'android');
    expect(f.native.permission).toHaveBeenLastCalledWith(false);
  });
  it('never registers when permission denied or backend disabled', async () => {
    const f = fixture(); f.deny();
    await expect(f.manager.enable()).rejects.toThrow('not granted');
    expect(f.native.token).not.toHaveBeenCalled();
    f.disableBackend();
    await expect(f.manager.enable()).rejects.toThrow('configured');
    expect(f.api.registerNotification).not.toHaveBeenCalled();
  });
  it('stops opted-in notifications when OS permission is revoked', async () => {
    const f = fixture(); await f.manager.enable(); f.deny(); await f.manager.sync();
    expect(f.owner()).toBeNull(); expect(f.native.stop).toHaveBeenCalledOnce();
    expect(f.api.removeNotification).toHaveBeenCalledWith(id);
  });
  it('stops local delivery even when network removal fails; does not re-enable automatically', async () => {
    const f = fixture(); await f.manager.enable();
    vi.mocked(f.api.removeNotification).mockRejectedValueOnce(Error('offline'));
    await expect(f.manager.disable()).rejects.toThrow('could not be fully confirmed');
    expect(f.native.stop).toHaveBeenCalledOnce(); expect(f.owner()).toBeNull();
    await f.manager.sync();
    expect(f.api.registerNotification).toHaveBeenCalledTimes(1);
  });
  it('does not inherit another user’s consent and clears local token on signout', async () => {
    const f = fixture('user-b');
    await f.manager.sync(); expect(f.owner()).toBeNull(); expect(f.api.registerNotification).not.toHaveBeenCalled();
    await f.manager.enable(); await f.manager.signOut();
    expect(f.owner()).toBeNull(); expect(f.unsubscribe).toHaveBeenCalled();
    await f.manager.sync(); expect(f.api.registerNotification).toHaveBeenCalledTimes(1);
  });
});

describe('notification session transition reliability', () => {
  it('does not acquire or register an FCM token if sign-out interrupts the permission prompt', async () => {
    const f = fixture();
    let release!: (allowed: boolean) => void;
    vi.mocked(f.native.permission).mockImplementationOnce(() => new Promise(resolve => { release = resolve; }));
    const enabling = f.manager.enable();
    const failure = expect(enabling).rejects.toThrow('Session closed');
    await vi.waitFor(() => expect(f.native.permission).toHaveBeenCalled());
    const logout = f.manager.signOut();
    release(true);
    await failure; await logout;
    expect(f.native.token).not.toHaveBeenCalled();
    expect(f.api.registerNotification).not.toHaveBeenCalled();
    expect(f.owner()).toBeNull();
  });
  it('serializes old-account cleanup before next-account opt-in and ignores stale disable calls', async () => {
    const f = fixture();
    await f.manager.enable();
    let release!: () => void;
    vi.mocked(f.native.stop).mockImplementationOnce(() => new Promise(resolve => { release = resolve; }));
    const logout = f.manager.signOut();
    await vi.waitFor(() => expect(f.native.stop).toHaveBeenCalledOnce());
    const other = new PushManager(f.api, f.storage, f.native, 'user-b', vi.fn());
    const enabling = other.enable();
    expect(f.api.registerNotification).toHaveBeenCalledTimes(1);
    release();
    await logout; await enabling;
    expect(f.owner()).toBe('user-b');
    await f.manager.disable();
    expect(f.owner()).toBe('user-b');
    expect(f.native.stop).toHaveBeenCalledTimes(1);
    expect(f.api.registerNotification).toHaveBeenCalledTimes(2);
    await other.signOut();
  });
  it('distinguishes FCM acceptance from an observed device receipt', async () => {
    const f = fixture();
    f.native.channels = async () => ({ systemEnabled: true, updates: 'enabled', briefings: 'blocked' });
    await f.manager.enable();
    await f.manager.test();
    expect(f.manager.receivedAt()).toBeNull();
    expect((await f.manager.status()).channels?.briefings).toBe('blocked');
    const message = vi.mocked(f.native.subscribe).mock.calls[0][1];
    message({ kind: 'update', opened: false });
    expect(f.manager.receivedAt()).not.toBeNull();
  });
  it('does not report a false registration or test acceptance as success', async () => {
    const f = fixture();
    vi.mocked(f.api.registerNotification).mockResolvedValueOnce({ registered: false });
    await expect(f.manager.enable()).rejects.toThrow('registration was not confirmed');
    expect(f.owner()).toBeNull();
    await f.manager.enable();
    vi.mocked(f.api.testNotification).mockResolvedValueOnce({ accepted: false });
    await expect(f.manager.test()).rejects.toThrow('did not confirm acceptance');
  });
});

describe('delivery diagnostics', () => {
  it('matches the exact test and keeps a receipt arriving before FCM acceptance', async () => {
    const f = fixture(); f.native.testId = () => id;
    await f.manager.enable();
    const message = vi.mocked(f.native.subscribe).mock.calls[0][1];
    const observer = vi.fn(); const off = f.manager.subscribeDiagnostics(observer);
    vi.mocked(f.api.testNotification).mockImplementationOnce(async () => {
      message({ kind: 'test', opened: false, testId: 'other', display: 'posted' });
      expect(f.manager.diagnostics()?.receivedAt).toBeNull();
      message({ kind: 'test', opened: false, testId: id, display: 'blocked' });
      return { accepted: true, testId: id };
    });
    await f.manager.test();
    expect(f.manager.diagnostics()).toMatchObject({ acceptance: 'accepted', correlated: true, display: 'blocked' });
    expect(f.manager.diagnostics()?.receivedAt).not.toBeNull();
    expect(observer).toHaveBeenCalled();
    off();
  });
  it('local test does not require Firebase or backend registration', async () => {
    const f = fixture(); f.native.available = () => false;
    f.native.localTest = vi.fn(async () => true);
    await f.manager.localTest(true);
    expect(f.native.localTest).toHaveBeenCalledWith(true);
    expect(f.api.registerNotification).not.toHaveBeenCalled();
    expect(f.api.testNotification).not.toHaveBeenCalled();
  });
  it('coalesces concurrent refreshes and reports overdue job without claiming delivery', async () => {
    const f = fixture(user);
    await Promise.all([f.manager.sync(), f.manager.sync(), f.manager.sync()]);
    expect(f.api.registerNotification).toHaveBeenCalledOnce();
    const run = { id, kind: 'reminder' as const, status: 'queued' as const, scheduledAt: '2026-01-01T00:00:00Z', finishedAt: null, errorCode: null };
    expect(describeBackgroundRun(run, Date.parse('2026-01-01T00:03:00Z'))).toContain('Overdue');
    expect(describeBackgroundRun({ ...run, status: 'completed' })).toContain('device delivery unconfirmed');
  });
});

describe('registration recovery', () => {
  it('replaces a token only on explicit repair and then registers the replacement', async () => {
    const f = fixture();
    await f.manager.enable();
    vi.mocked(f.native.token).mockImplementation(async replace => replace ? 'fresh-token' : 'mock-token-one');
    await f.manager.test();
    expect(f.native.token).toHaveBeenLastCalledWith();
    await f.manager.repair();
    expect(f.native.token).toHaveBeenLastCalledWith(true);
    expect(f.api.registerNotification).toHaveBeenLastCalledWith(id, 'fresh-token', 'android');
    expect(f.manager.diagnostics()).toBeNull();
  });
  it('does not rotate without consent or after permission revocation', async () => {
    const f = fixture();
    await expect(f.manager.repair()).rejects.toThrow('Enable notifications');
    await f.manager.enable(); f.deny();
    await expect(f.manager.repair()).rejects.toThrow('permission is blocked');
    expect(f.native.token).toHaveBeenCalledTimes(1);
  });
  it('reports registration lookup failure separately from confirmed absence', async () => {
    const f = fixture(user);
    expect((await f.manager.status()).registration).toBe('unregistered');
    vi.mocked(f.api.notificationRegistration).mockRejectedValueOnce(Error('offline'));
    expect((await f.manager.status()).registration).toBe('unavailable');
  });
  it('does not register a replacement if logout interrupts token acquisition', async () => {
    const f = fixture(user); let release!: (token: string) => void;
    vi.mocked(f.native.token).mockImplementationOnce(() => new Promise(resolve => { release = resolve; }));
    const repairing = f.manager.repair(); const failure = expect(repairing).rejects.toThrow('Session closed');
    await vi.waitFor(() => expect(f.native.token).toHaveBeenCalledWith(true));
    const logout = f.manager.signOut(); release('new-token');
    await failure; await logout;
    expect(f.api.registerNotification).not.toHaveBeenCalled(); expect(f.owner()).toBeNull();
  });
});
