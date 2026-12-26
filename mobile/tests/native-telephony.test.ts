import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocked = vi.hoisted(() => ({
  appState: { currentState: 'active' },
  platform: { OS: 'android' },
  check: vi.fn(), request: vi.fn(), lookup: vi.fn(), dial: vi.fn(),
  native: vi.fn()
}));
vi.mock('react-native', () => ({
  AppState: mocked.appState, Platform: mocked.platform,
  PermissionsAndroid: { PERMISSIONS: { READ_CONTACTS: 'android.permission.READ_CONTACTS' }, RESULTS: { GRANTED: 'granted' }, check: mocked.check, request: mocked.request }
}));
vi.mock('expo', () => ({ requireOptionalNativeModule: mocked.native }));
import { telephony } from '../src/native-telephony';

beforeEach(() => {
  vi.resetAllMocks();
  mocked.platform.OS = 'android'; mocked.appState.currentState = 'active';
  mocked.native.mockReturnValue({ findContacts: mocked.lookup, openDialer: mocked.dial });
  mocked.check.mockResolvedValue(false); mocked.request.mockResolvedValue('granted');
  mocked.lookup.mockResolvedValue([{ name: 'Mom', number: '5551234567' }]);
  mocked.dial.mockResolvedValue(undefined);
});

describe('native contact handoff', () => {
  it('handles unavailable native modules and unsupported platforms without side effects', async () => {
    mocked.native.mockReturnValue(null);
    expect(telephony.available()).toBe(false);
    expect(await telephony.requestContacts()).toBe(false);
    await expect(telephony.openDialer('5551234567')).rejects.toThrow();
    mocked.platform.OS = 'ios';
    expect(telephony.available()).toBe(false);
    expect(mocked.request).not.toHaveBeenCalled();
    expect(mocked.dial).not.toHaveBeenCalled();
  });
  it('requests only contacts permission, handles denial, and validates native results', async () => {
    mocked.request.mockResolvedValueOnce('denied');
    expect(await telephony.requestContacts()).toBe(false);
    expect(mocked.request).toHaveBeenCalledWith('android.permission.READ_CONTACTS');
    expect(await telephony.requestContacts()).toBe(true);
    expect(await telephony.findContacts('Mom')).toEqual([{ name: 'Mom', number: '5551234567' }]);
    mocked.lookup.mockResolvedValueOnce([{ name: 'Dad', number: '5551234567' }]);
    await expect(telephony.findContacts('Mom')).rejects.toThrow();
  });
  it('never looks up or opens a dialer while backgrounded or for invalid input', async () => {
    mocked.appState.currentState = 'background';
    expect(await telephony.requestContacts()).toBe(false);
    await expect(telephony.findContacts('Mom')).rejects.toThrow();
    await expect(telephony.openDialer('5551234567')).rejects.toThrow();
    mocked.appState.currentState = 'active';
    await expect(telephony.openDialer('*123#')).rejects.toThrow();
    expect(mocked.dial).not.toHaveBeenCalled();
    expect(mocked.lookup).not.toHaveBeenCalled();
    await telephony.openDialer('5551234567');
    expect(mocked.dial).toHaveBeenCalledExactlyOnceWith('5551234567');
  });
});
