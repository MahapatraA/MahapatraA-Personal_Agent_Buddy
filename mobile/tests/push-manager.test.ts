import { describe, expect, it, vi } from 'vitest';
import { PushManager, type PushApi, type PushNative, type PushStorage } from '../src/push-manager';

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
