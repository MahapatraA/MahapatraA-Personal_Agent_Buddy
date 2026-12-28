import React, { useCallback, useRef, useState } from 'react';
import { Alert, AppState, PermissionsAndroid, Platform } from 'react-native';
import { useFocusEffect } from '@react-navigation/native';
import { assistantNative, type AssistantStatus, type WakeStatus } from './native-assistant';
import { waitForVoiceWindow } from './voice-window';
import { Button, Busy, Notice, PageScroll, Text } from './ui';

export default function HandsFreeScreen({ owner, startChat, openChats }: {
  owner: string;
  startChat: () => Promise<void>; openChats: () => void;
}) {
  const [status, setStatus] = useState<AssistantStatus | null>(null);
  const [wake, setWake] = useState<WakeStatus | null>(null);
  const [language, setLanguage] = useState('en-IN');
  const armed = !!wake && ['starting', 'waiting', 'listening'].includes(wake.phase);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState('');
  const focused = useRef(false);
  const locked = useRef(false);
  const refresh = useCallback(async () => {
    const [next, nextWake] = await Promise.all([assistantNative.status(), assistantNative.wakeStatus(owner)]);
    if (focused.current) { setStatus(next); setWake(nextWake); }
  }, [owner]);
  useFocusEffect(useCallback(() => {
    focused.current = true;
    void refresh();
    const sub = AppState.addEventListener('change', state => { if (state === 'active') void refresh(); });
    const timer = setInterval(() => { if (AppState.currentState === 'active') void refresh(); }, 1000);
    return () => {
      focused.current = false; sub.remove(); clearInterval(timer);
      if (AppState.currentState === 'active') void assistantNative.stopWake().catch(() => undefined);
    };
  }, [refresh]));
  const run = async (action: () => Promise<void>, success?: string) => {
    if (!focused.current || locked.current || AppState.currentState !== 'active') return;
    locked.current = true; setBusy(true); setNotice('');
    try { await action(); if (focused.current && success) setNotice(success); }
    catch { if (focused.current) setNotice('Could not open this option. Use normal chat or device settings.'); }
    finally { locked.current = false; setBusy(false); if (focused.current) void refresh(); }
  };
  const arm = (chargingOnly: boolean) => Alert.alert('Arm Hey Buddy?', 
    'For up to 15 minutes Buddy can listen for the exact wake phrase using Android’s on-device recognizer, including while the screen is locked if supported. Other speech is discarded. A microphone notification stays visible. Anyone nearby can trigger the alert. Tap the alert and unlock before talking or using private tools. It stops after one wake, on return to Buddy, or if you stop it. Listening uses battery; charging mode stops when unplugged.',
    [{ text: 'Cancel', style: 'cancel' }, { text: 'Arm listening', onPress: () => void run(async () => {
      if (Platform.OS !== 'android') return;
      const permissions = [PermissionsAndroid.PERMISSIONS.RECORD_AUDIO];
      if (Number(Platform.Version) >= 33) permissions.push(PermissionsAndroid.PERMISSIONS.POST_NOTIFICATIONS as typeof permissions[number]);
      const results = await PermissionsAndroid.requestMultiple(permissions);
      if (permissions.some(permission => results[permission] !== PermissionsAndroid.RESULTS.GRANTED)) {
        setNotice('Microphone and visible notifications are required for lock-screen listening. Manual chat remains available.'); return;
      }
      if (!await waitForVoiceWindow(() => focused.current && AppState.currentState === 'active', () => assistantNative.voiceWindowReady())) {
        setNotice('Return to Buddy and try again while unlocked.'); return;
      }
      if (!await assistantNative.armWake(owner, chargingOnly, language)) {
        setNotice('Could not arm. Check offline speech recognition, notification channels, and charger connection.'); return;
      }
      setNotice('Arming requested. Wait for Listening before locking the phone.');
    }) }]);
  return <PageScroll>
    <Text accessibilityRole="header" style={{ fontSize: 24, fontWeight: '700' }}>Hands-free assistant</Text>
    <Text>Start a voice conversation on an unlocked device, or optionally arm a temporary wake-word session.</Text>
    <Button tone="primary" title="New voice chat" disabled={busy} onPress={() => void run(async () => { await assistantNative.stopWake(); await startChat(); })} />
    <Button title="Choose an existing chat" onPress={openChats} disabled={busy} />
    <Text accessibilityRole="header" style={{ fontSize: 19, fontWeight: '700' }}>Locked-screen Hey Buddy</Text>
    {wake?.supported ? <>
      <Text>{armed ? (wake.phase === 'listening' ? 'Listening for Hey Buddy' : 'Starting / waiting for offline recognition') + ' · ' + Math.ceil(wake.remainingSeconds / 60) + ' min remaining' : wake.reason || 'Not armed.'}</Text>
      <Text>{wake.microphone ? 'Microphone allowed' : 'Microphone permission needed'} · {wake.notifications ? 'Alerts allowed' : 'Enable notifications in Android settings'}</Text>
      {!armed && <>
        <Text>Offline language: {language === 'en-IN' ? 'English (India)' : language === 'en-US' ? 'English (US)' : 'English (UK)'}</Text>
        <Button title="English (India)" disabled={busy || language === 'en-IN'} onPress={() => setLanguage('en-IN')} />
        <Button title="English (US)" disabled={busy || language === 'en-US'} onPress={() => setLanguage('en-US')} />
        <Button title="English (UK)" disabled={busy || language === 'en-GB'} onPress={() => setLanguage('en-GB')} />
        <Button tone="primary" title="Arm while charging (15 min)" disabled={busy || !status?.plugged || !status.unlocked} onPress={() => arm(true)} />
        <Button title="Arm for 15 minutes without charger" disabled={busy || !status?.unlocked} onPress={() => arm(false)} />
      </>}
      {armed && <Button title="Stop Hey Buddy" disabled={busy} onPress={() => void run(assistantNative.stopWake)} />}
      <Text>Say “Hey Buddy” by itself. A notification invites you to unlock and continue. No private data or assistant commands are processed while locked. Android may silence or stop listening; use manual voice or the shortcuts below if that happens.</Text>
    </> : <Text>Locked-screen wake detection requires Android 12+ and a compatible on-device recognizer. Manual voice, charging mode and available shortcuts remain usable.</Text>}
    <Text accessibilityRole="header" style={{ fontSize: 19, fontWeight: '700' }}>While charging with screen on</Text>
    <Text>{status?.available ? 'In an open chat, choose Voice → Charging mode to keep the screen on for up to 15 minutes while connected to power. Then optionally arm the separate open-chat Hey Buddy mode.' : 'Charging mode requires the Android native app. Use ordinary voice controls where supported.'}</Text>
    {Platform.OS === 'android' && status?.available && <>
      <Text>{status.plugged ? 'Charger connected.' : 'Charger not connected.'}</Text>
      <Text accessibilityRole="header" style={{ fontSize: 19, fontWeight: '700' }}>Android assistant shortcut</Text>
      <Text>{status.roleHeld ? 'Buddy is the selected assistant.' : status.roleAvailable ? 'Buddy is not the selected assistant.' : 'Android assistant selection is unavailable on this device.'}</Text>
      {status.roleAvailable && !status.roleHeld && <Button title="Choose Buddy as device assistant" disabled={busy || !status.unlocked} onPress={() => Alert.alert('Change default assistant?',
        'This may replace your current system assistant. Android will ask for approval. Buddy opens an unlock-first entry, not an always-listening system assistant. You can change back in device settings.',
        [{ text: 'Cancel', style: 'cancel' }, { text: 'Open Android prompt', onPress: () => void run(assistantNative.requestRole) }])} />}
      <Button title="Manage default assistant" disabled={busy || !status.unlocked} onPress={() => void run(assistantNative.manageRole)} />
      <Text accessibilityRole="header" style={{ fontSize: 19, fontWeight: '700' }}>Quick Settings shortcut</Text>
      <Text>Add “Open Buddy” to Quick Settings. The tile requests device unlock if locked and opens this page. Remove it through Android’s tile editor anytime.</Text>
      {status.tilePromptAvailable && <Button title="Request Quick Settings tile" disabled={busy || !status.unlocked} onPress={() => void run(assistantNative.requestTile, 'Check the Android tile prompt or edit Quick Settings manually.')} />}
      {!status.tilePromptAvailable && <Text>Use the Quick Settings edit button to add the tile if your device supports it.</Text>}
    </>}
    {status && !status.available && <Text>Android shortcuts and charging mode are unavailable in this build/device. You can still use text chat and supported manual voice features.</Text>}
    <Busy visible={busy || !status} label="Checking device…" />
    <Notice text={notice} />
    <Button title="Refresh device status" disabled={busy} onPress={() => void refresh()} />
  </PageScroll>;
}
