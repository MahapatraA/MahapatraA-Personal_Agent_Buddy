import React, { useCallback, useRef, useState } from 'react';
import { Alert, AppState, Platform } from 'react-native';
import { useFocusEffect } from '@react-navigation/native';
import { assistantNative, type AssistantStatus } from './native-assistant';
import { Button, Busy, Notice, PageScroll, Text } from './ui';

export default function HandsFreeScreen({ startChat, openChats }: {
  startChat: () => Promise<void>; openChats: () => void;
}) {
  const [status, setStatus] = useState<AssistantStatus | null>(null);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState('');
  const focused = useRef(false);
  const locked = useRef(false);
  const refresh = useCallback(async () => {
    const next = await assistantNative.status();
    if (focused.current) setStatus(next);
  }, []);
  useFocusEffect(useCallback(() => {
    focused.current = true;
    void refresh();
    const sub = AppState.addEventListener('change', state => { if (state === 'active') void refresh(); });
    return () => { focused.current = false; sub.remove(); };
  }, [refresh]));
  const run = async (action: () => Promise<void>, success?: string) => {
    if (!focused.current || locked.current || AppState.currentState !== 'active') return;
    locked.current = true; setBusy(true); setNotice('');
    try { await action(); if (focused.current && success) setNotice(success); }
    catch { if (focused.current) setNotice('Could not open this option. Use normal chat or device settings.'); }
    finally { locked.current = false; setBusy(false); if (focused.current) void refresh(); }
  };
  return <PageScroll>
    <Text accessibilityRole="header" style={{ fontSize: 24, fontWeight: '700' }}>Hands-free assistant</Text>
    <Text>Use voice chat on an unlocked device. Buddy never starts listening automatically from a shortcut.</Text>
    <Button tone="primary" title="New voice chat" disabled={busy} onPress={() => void run(startChat)} />
    <Button title="Choose an existing chat" onPress={openChats} disabled={busy} />
    <Text accessibilityRole="header" style={{ fontSize: 19, fontWeight: '700' }}>While charging</Text>
    <Text>{status?.available ? 'In an open chat, choose Voice → Charging mode to keep the screen on for up to 15 minutes while connected to power. Then optionally arm Hey Buddy. No listening while locked.' : 'Charging mode requires the Android native app. Use ordinary voice controls where supported.'}</Text>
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
