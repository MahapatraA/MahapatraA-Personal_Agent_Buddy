import React, { useCallback, useRef, useState } from 'react';
import { Alert, AppState } from 'react-native';
import { useFocusEffect } from '@react-navigation/native';
import { callerSourceReady, type CallerAnnouncementsController, type CallerStatus } from './caller-announcements';
import { waitForVoiceWindow } from './voice-window';
import { Button, Busy, Notice, PageScroll, Text } from './ui';

export default function CallerAnnouncementsScreen({ manager }: { manager: CallerAnnouncementsController }) {
  const [state, setState] = useState<CallerStatus | null>(null);
  const [enabled, setEnabled] = useState(manager.enabled());
  const [backgroundEnabled, setBackgroundEnabled] = useState(manager.backgroundEnabled());
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const focused = useRef(false);
  const lock = useRef(false);
  const focusEpoch = useRef(0);
  const queued = useRef(false);
  const active = () => focused.current && AppState.currentState === 'active';

  const refresh = async (epoch = focusEpoch.current) => {
    const next = await manager.status();
    if (active() && epoch === focusEpoch.current) { setState(next); setEnabled(manager.enabled()); setBackgroundEnabled(manager.backgroundEnabled()); }
  };
  const work = async (task: () => Promise<void>) => {
    if (!active() || lock.current) return;
    const epoch = focusEpoch.current;
    lock.current = true; setBusy(true); setError('');
    try { await task(); await refresh(epoch); }
    catch { if (active() && epoch === focusEpoch.current) setError('Could not update caller announcements. Check Android Default apps → Caller ID and spam app. If Buddy is absent, the installed build or device may not be eligible.'); }
    finally {
      lock.current = false;
      if (focused.current) setBusy(false);
      if (queued.current && active()) {
        queued.current = false;
        void refresh().catch(() => undefined);
      }
    }
  };

  useFocusEffect(useCallback(() => {
    focused.current = true; ++focusEpoch.current; setBusy(lock.current);
    const checkStatus = () => {
      if (lock.current) queued.current = true;
      else void work(async () => {});
    };
    const listener = AppState.addEventListener('change', next => { if (next === 'active') checkStatus(); });
    checkStatus();
    return () => { focused.current = false; ++focusEpoch.current; queued.current = false; listener.remove(); };
  }, [manager]));

  const afterConsent = (epoch: number, action: () => Promise<void>) => {
    const current = () => active() && focusEpoch.current === epoch;
    setTimeout(() => {
      if (!current()) return;
      void work(async () => {
        if (!await waitForVoiceWindow(current, () => manager.device.windowReady?.() ?? Promise.resolve(true)) || !current()) {
          if (current()) throw Error('Return to Buddy and try again');
          return;
        }
        await action();
      });
    }, 250);
  };
  const requestRole = () => { const epoch = focusEpoch.current; Alert.alert('Choose Buddy for caller ID?', 'Android may replace your current caller ID and spam-screening app. Buddy allows every call and does not block spam. You can restore your previous screening app in Android default apps settings.', [
    { text: 'Cancel', style: 'cancel' },
    { text: 'Continue', onPress: () => afterConsent(epoch, () => manager.device.requestRole()) }
  ]); };
  const enable = (background = false) => { const epoch = focusEpoch.current; Alert.alert(background ? 'Also announce callers when locked?' : 'Announce incoming callers?', background ?
    'For this signed-in app session, Buddy can speak a saved contact name or a generic alert even if Buddy is in the background or the phone is locked. Anyone nearby may hear the name. Only your on-device caller rules apply; Android silent mode, Do Not Disturb and ringing state are respected. Locked/background playback requires an installed offline English voice and phone-state permission. Foreground alerts use your device speech engine, which may use network processing. No microphone, call recording or automatic answering. Android may prevent playback, so keep your normal ringtone on.' : 'While Buddy is open, unlocked and your phone is not silent or in Do Not Disturb, Buddy may speak a saved contact name or a generic incoming-call alert. Anyone nearby may hear it. The device speech engine may use network processing; use an offline voice for privacy. Your session caller rules determine which alert, if any, Buddy speaks. Names and numbers are not sent to Buddy’s backend or LLM. No announcements are guaranteed; the system phone app stays in control.', [
    { text: 'Cancel', style: 'cancel' },
    { text: 'Enable for this session', onPress: () => afterConsent(epoch, async () => {
      if (!await manager.enable(background)) throw Error('Not enabled');
    }) }
  ]); };
  const sourceReady = !!state && callerSourceReady(state);
  return <PageScroll>
    <Text>Optional Android caller identification and voice announcements. Buddy does not answer, reject, silence or record calls.</Text>
    <Text>Foreground alerts are the default. You can separately opt in to native announcements while locked or in the background on supported Android builds. Alerts are best effort; your normal ringtone and Phone app stay in control. They are off after signing out or restarting Buddy. Customize spoken alerts in Caller management rules.</Text>
    {!manager.device.available() || state?.available === false ? <>
      <Notice text="Android does not offer the caller-screening role on this device. Keep your existing Phone app. You can check the Android default apps list; Buddy cannot force the role." />
      {manager.device.available() && <Button title="Manage Android default apps" disabled={busy} onPress={() => void work(() => manager.device.manageRole())} />}
    </> : <>
      <Text accessibilityLiveRegion="polite">Android screening role: {state ? state.dialerHeld ? 'Buddy default Phone role (screening role optional)' : state.screeningAvailable === false ? 'Not offered by Android' : state.componentReady === false ? 'Unavailable in installed APK' : state.roleHeld ? 'Buddy selected' : 'Not selected' : 'Checking…'}</Text>
      <Text accessibilityLiveRegion="polite">Contacts permission: {state ? state.contactsGranted ? 'Granted' : 'Not granted' : 'Checking…'}</Text>
      <Text accessibilityLiveRegion="polite">Voice announcements: {enabled ? backgroundEnabled ? 'Foreground + locked/background (session)' : 'Foreground (session)' : 'Off'}</Text>
      <Button title="Choose Buddy for caller ID" disabled={busy || !state || sourceReady || state.screeningAvailable === false || state.componentReady === false} onPress={requestRole} />
      <Button title="Allow contact lookup" disabled={busy || !state || state.contactsGranted} onPress={() => void work(async () => {
        if (!await manager.device.requestContacts() && active()) setError('Contacts permission denied.');
      })} />
      <Button title="Enable voice announcements" tone="primary" disabled={busy || enabled || !sourceReady || !state?.contactsGranted} onPress={() => enable(false)} />
      {state?.backgroundSupported && <>
        <Text>Phone state permission: {state.phoneStateGranted ? 'Granted' : 'Needed for native locked/background announcements'}</Text>
        <Button title="Allow phone-state access" disabled={busy || state.phoneStateGranted || enabled || !sourceReady || !state.contactsGranted} onPress={() => void work(async () => {
          if (!await manager.device.requestPhoneState?.() && active()) setError('Phone-state permission denied. Foreground announcements still work.');
        })} />
        <Button title="Enable locked/background announcements" disabled={busy || enabled || !sourceReady || !state.contactsGranted || !state.phoneStateGranted} onPress={() => enable(true)} />
      </>}
      <Button title="Turn announcements off" disabled={busy || !enabled} onPress={() => void work(() => manager.disable())} />
      <Button title="Manage Android default apps" disabled={busy} onPress={() => void work(async () => {
        await manager.disable(); await manager.device.manageRole();
      })} />
      {!sourceReady && <Text>After Android's role prompt, return here and refresh. If Buddy is absent, use your original Phone app; contact dialing and other Buddy functions still work.</Text>}
      <Text>Turning announcements off does not restore your previous caller ID app. Use Android default apps settings to change it.</Text>
    </>}
    <Busy visible={busy} /><Notice text={error} />
    <Button title="Refresh status" disabled={busy} onPress={() => void work(async () => {})} />
  </PageScroll>;
}
