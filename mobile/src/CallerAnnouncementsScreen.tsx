import React, { useCallback, useRef, useState } from 'react';
import { Alert, AppState } from 'react-native';
import { useFocusEffect } from '@react-navigation/native';
import { type CallerAnnouncementsController, type CallerStatus } from './caller-announcements';
import { Button, Busy, Notice, PageScroll, Text } from './ui';

export default function CallerAnnouncementsScreen({ manager }: { manager: CallerAnnouncementsController }) {
  const [state, setState] = useState<CallerStatus | null>(null);
  const [enabled, setEnabled] = useState(manager.enabled());
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const focused = useRef(false);
  const lock = useRef(false);
  const active = () => focused.current && AppState.currentState === 'active';

  const refresh = async () => {
    const next = await manager.status();
    if (active()) { setState(next); setEnabled(manager.enabled()); }
  };
  const work = async (task: () => Promise<void>) => {
    if (!active() || lock.current) return;
    lock.current = true; setBusy(true); setError('');
    try { await task(); await refresh(); }
    catch { if (active()) setError('Could not update caller announcements. Check Android Default apps → Caller ID and spam app. If Buddy is absent, the installed build or device may not be eligible.'); }
    finally { lock.current = false; if (focused.current) setBusy(false); }
  };

  useFocusEffect(useCallback(() => {
    focused.current = true; setBusy(lock.current);
    const listener = AppState.addEventListener('change', next => { if (next === 'active') void work(async () => {}); });
    void work(async () => {});
    return () => { focused.current = false; listener.remove(); };
  }, [manager]));

  const requestRole = () => Alert.alert('Choose Buddy for caller ID?', 'Android may replace your current caller ID and spam-screening app. Buddy allows every call and does not block spam. You can restore your previous screening app in Android default apps settings.', [
    { text: 'Cancel', style: 'cancel' },
    { text: 'Continue', onPress: () => { setTimeout(() => { if (active()) void work(() => manager.device.requestRole()); }, 400); } }
  ]);
  const enable = () => Alert.alert('Announce incoming callers?', 'While Buddy is open, unlocked and your phone is not silent or in Do Not Disturb, Buddy may speak a saved contact name or a generic incoming-call alert. Anyone nearby may hear it. The device speech engine may use network processing; use an offline voice for privacy. Your session caller rules determine which alert, if any, Buddy speaks. Names and numbers are not sent to Buddy’s backend or LLM. No announcements are guaranteed; the system phone app stays in control.', [
    { text: 'Cancel', style: 'cancel' },
    { text: 'Enable for this session', onPress: () => void work(async () => {
      if (!await manager.enable()) throw Error('Not enabled');
    }) }
  ]);
  return <PageScroll>
    <Text>Optional Android caller identification and voice announcements. Buddy does not answer, reject, silence or record calls.</Text>
    <Text>Announcements work only when Buddy is in the foreground and the device allows sound. They are best effort; the system phone app keeps ringing normally. They are off after signing out or restarting Buddy. Customize spoken alerts in Caller management rules.</Text>
    {!manager.device.available() || state?.available === false ? <Notice text="Caller screening requires a supported native Android build (Android 10 or newer)." /> : <>
      <Text accessibilityLiveRegion="polite">Android screening role: {state ? state.roleHeld ? 'Buddy selected' : 'Not selected' : 'Checking…'}</Text>
      <Text accessibilityLiveRegion="polite">Contacts permission: {state ? state.contactsGranted ? 'Granted' : 'Not granted' : 'Checking…'}</Text>
      <Text accessibilityLiveRegion="polite">Voice announcements: {enabled ? 'Enabled for this session' : 'Off'}</Text>
      <Button title="Choose Buddy for caller ID" disabled={busy || !state || state.roleHeld} onPress={requestRole} />
      <Button title="Allow contact lookup" disabled={busy || !state || state.contactsGranted} onPress={() => void work(async () => {
        if (!await manager.device.requestContacts() && active()) setError('Contacts permission denied.');
      })} />
      <Button title="Enable voice announcements" tone="primary" disabled={busy || enabled || !state?.roleHeld || !state.contactsGranted} onPress={enable} />
      <Button title="Turn announcements off" disabled={busy || !enabled} onPress={() => void work(() => manager.disable())} />
      <Button title="Manage Android default apps" disabled={busy} onPress={() => void work(async () => {
        await manager.disable(); await manager.device.manageRole();
      })} />
      <Text>Turning announcements off does not restore your previous caller ID app. Use Android default apps settings to change it.</Text>
    </>}
    <Busy visible={busy} /><Notice text={error} />
    <Button title="Refresh status" disabled={busy} onPress={() => void work(async () => {})} />
  </PageScroll>;
}
