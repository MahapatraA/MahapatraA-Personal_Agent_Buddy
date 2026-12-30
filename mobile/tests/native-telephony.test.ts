import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocked = vi.hoisted(() => ({
  appState: { currentState: 'active' },
  platform: { OS: 'android' },
  check: vi.fn(), request: vi.fn(), lookup: vi.fn(), dial: vi.fn(),
  native: vi.fn()
}));
vi.mock('react-native', () => ({
  AppState: mocked.appState, Platform: mocked.platform,
  PermissionsAndroid: { PERMISSIONS: { READ_CONTACTS: 'android.permission.READ_CONTACTS', READ_PHONE_STATE: 'android.permission.READ_PHONE_STATE', READ_CALL_LOG:'android.permission.READ_CALL_LOG' }, RESULTS: { GRANTED: 'granted' }, check: mocked.check, request: mocked.request }
}));
vi.mock('expo', () => ({ requireOptionalNativeModule: mocked.native }));
import { callerSourceReady } from '../src/caller-announcements';
import { defaultCallerRules } from '../src/caller-rules';
import { telephony, callerNative, dialerPreview, missedCallDevice } from '../src/native-telephony';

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

describe('caller screening adapter', () => {
  it('fails closed in an older APK lacking the screening methods', async () => {
    expect(callerNative.available()).toBe(false);
    expect(await callerNative.status()).toEqual({ available: false, roleHeld: false, contactsGranted: false, nativeEnabled: false });
    expect(await callerNative.setEnabled(true)).toBeNull();
  });
  it('accepts the selected native dialer as a separate caller source, never as implied screening consent', async () => {
    const state = { available: true, roleHeld: false, componentReady: false, dialerHeld: true,
      screeningAvailable: false, contactsGranted: true, nativeEnabled: false };
    mocked.native.mockReturnValue({ callerStatus: vi.fn(async () => state), requestScreeningRole: vi.fn(), manageScreeningRole: vi.fn(), setCallerAnnouncements: vi.fn(), addListener: vi.fn() });
    const result = await callerNative.status();
    expect(result).toEqual(state);
    expect(callerSourceReady(result)).toBe(true);
    expect(callerSourceReady({ ...result, dialerHeld: false })).toBe(false);
    expect(callerSourceReady({ ...result, dialerHeld: false, roleHeld: true })).toBe(false);
    expect(callerSourceReady({ ...result, dialerHeld: false, roleHeld: true, componentReady: true })).toBe(true);
  });
  it('requires foreground for role prompts and validates native status', async () => {
    const requestRole = vi.fn(async () => {});
    const setEnabled = vi.fn(async () => 'local-session');
    const status = vi.fn(async () => ({ available: true, roleHeld: false, contactsGranted: true, nativeEnabled: false }));
    mocked.native.mockReturnValue({ callerStatus: status, requestScreeningRole: requestRole, manageScreeningRole: vi.fn(), setCallerAnnouncements: setEnabled, addListener: vi.fn() });
    expect(callerNative.available()).toBe(true);
    expect((await callerNative.status()).roleHeld).toBe(false);
    mocked.appState.currentState = 'background';
    await expect(callerNative.requestRole()).rejects.toThrow();
    expect(await callerNative.setEnabled(true)).toBeNull();
    expect(requestRole).not.toHaveBeenCalled();
    mocked.appState.currentState = 'active';
    await callerNative.requestRole();
    expect(requestRole).toHaveBeenCalledOnce();
  });
});

describe('debug native dialer preview adapter', () => {
  it('fails closed on old APK, iOS and normal release', async () => {
    expect(await dialerPreview.available()).toBe(false);
    const open = vi.fn(async () => {});
    mocked.native.mockReturnValue({ dialerPreviewAvailable: vi.fn(async () => false), openDialerPreview: open });
    expect(await dialerPreview.available()).toBe(false);
    await expect(dialerPreview.open()).rejects.toThrow();
    mocked.platform.OS = 'ios';
    expect(await dialerPreview.available()).toBe(false);
    expect(open).not.toHaveBeenCalled();
  });
  it('opens only when the native build explicitly allows it and app stays foreground', async () => {
    const open = vi.fn(async () => {});
    const available = vi.fn(async () => true);
    mocked.native.mockReturnValue({ dialerPreviewAvailable: available, openDialerPreview: open });
    expect(await dialerPreview.available()).toBe(true);
    await dialerPreview.open();
    expect(open).toHaveBeenCalledOnce();
    mocked.appState.currentState = 'background';
    await expect(dialerPreview.open()).rejects.toThrow();
    mocked.appState.currentState = 'active';
    available.mockImplementationOnce(async () => { mocked.appState.currentState = 'background'; return true; });
    await expect(dialerPreview.open()).rejects.toThrow();
    expect(open).toHaveBeenCalledOnce();
  });
});

describe('native background announcement adapter', () => {
  it('passes only validated local-rule snapshot and capability, not call data', async () => {
    const background = vi.fn(async () => 'native-session');
    const revoke = vi.fn(async () => {});
    mocked.native.mockReturnValue({
      callerStatus: vi.fn(async () => ({ available: true, roleHeld: true, contactsGranted: true, nativeEnabled: false,
        componentReady: true, backgroundSupported: true, phoneStateGranted: true, backgroundEnabled: false })),
      requestScreeningRole: vi.fn(), manageScreeningRole: vi.fn(), setCallerAnnouncements: vi.fn(),
      setBackgroundCallerAnnouncements: background, revokeCallerAnnouncement: revoke, addListener: vi.fn()
    });
    expect((await callerNative.status()).backgroundSupported).toBe(true);
    expect(await callerNative.enableBackground!(defaultCallerRules())).toBe('native-session');
    expect(background).toHaveBeenCalledExactlyOnceWith(JSON.stringify(defaultCallerRules()));
    mocked.appState.currentState = 'background';
    expect(await callerNative.enableBackground!(defaultCallerRules())).toBeNull();
    await callerNative.revoke!('native-session');
    expect(revoke).toHaveBeenCalledExactlyOnceWith('native-session');
    expect(await callerNative.requestPhoneState!()).toBe(false);
  });
});

it('never requests call-log permission until controlled role and foreground eligibility, and rechecks after grant',async()=>{
  const capability=vi.fn().mockResolvedValue(false),status=vi.fn().mockResolvedValue('roleRequired');
  const read=vi.fn().mockResolvedValue({items:[],truncated:false});
  mocked.native.mockReturnValue({missedCallCapability:capability,missedCallStatus:status,readMissedCalls:read});
  expect(await missedCallDevice.status()).toBe('roleRequired');
  expect(await missedCallDevice.request()).toBe(false);
  expect(mocked.request).not.toHaveBeenCalled();
  capability.mockResolvedValue(true);
  mocked.request.mockImplementationOnce(async()=>{capability.mockResolvedValue(false);return 'granted';});
  expect(await missedCallDevice.request()).toBe(false);
  expect(await missedCallDevice.read(1,2)).toMatchObject({status:'unavailable'});
  expect(read).not.toHaveBeenCalled();
  mocked.appState.currentState='background';
  expect(await missedCallDevice.status()).toBe('foregroundRequired');
});
