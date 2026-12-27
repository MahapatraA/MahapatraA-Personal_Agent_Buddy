import React, { useCallback, useRef, useState } from 'react';
import { ActivityIndicator, Linking, StyleSheet } from 'react-native';
import { Button, Text, Notice, PageScroll } from './ui';
import { palette } from './ux';
import { useFocusEffect } from '@react-navigation/native';
import type { PushManager } from './push-manager';

export default function NotificationsScreen({ manager }: { manager: PushManager }) {
  const [status, setStatus] = useState<Awaited<ReturnType<PushManager['status']>> | null>(null);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState('');
  const [failed, setFailed] = useState(false);
  const lock = useRef(false);
  const perform = async (fn: () => Promise<void>, success = '') => {
    if (lock.current) return;
    lock.current = true; setBusy(true); setNotice(''); setFailed(false);
    try { await fn(); setNotice(success); }
    catch (e) { setFailed(true); setNotice(e instanceof Error ? e.message : 'Notification operation failed.'); }
    finally {
      try { setStatus(await manager.status()); } catch { setStatus(null); }
      lock.current = false; setBusy(false);
    }
  };
  useFocusEffect(useCallback(() => { void perform(async () => { await manager.sync(); }); }, [manager]));
  return <PageScroll contentContainerStyle={styles.screen}>
    <Text style={styles.heading}>Push notifications</Text>
    <Text>Opt in to generic Buddy alerts on this device. Email and chat text are never included in push messages.</Text>
    <Notice text={notice} success={!failed} />
    {busy && <ActivityIndicator accessibilityLabel="Loading notification settings" />}
    {!status ? (busy ? null : <Text>Notification status unavailable. Refresh to retry.</Text>) :
      !status.enabled ? <Text>FCM is not configured on the backend.</Text> :
      !status.available ? <Text>Push requires a Firebase-configured native Android or iOS build, not Expo Go.</Text> :
      <Text>{status.registered ? 'Notifications enabled on this device.' : status.optedIn ? 'Registration unavailable; refresh or enable again.' : 'Notifications disabled.'}</Text>}
    {status?.channels && <>
      <Text>Android notification permission: {status.channels.systemEnabled ? 'Allowed' : 'Blocked'}</Text>
      <Text>Update alerts: {status.channels.updates} · Briefing alerts: {status.channels.briefings}</Text>
      <Button title="Open device notification settings" onPress={() => void Linking.openSettings().catch(() => setNotice('Open Android Settings → Apps → Buddy → Notifications.'))} />
    </>}
    <Button tone="primary" title="Enable notifications" disabled={busy || !status?.enabled || !status.available || status.registered} onPress={() => void perform(() => manager.enable(), 'Notifications enabled.')} />
    <Button title="Disable notifications" disabled={busy} onPress={() => void perform(() => manager.disable(), 'Notifications disabled.')} />
    <Button title="Send test notification" disabled={busy || !status?.registered} onPress={() => void perform(async () => { await manager.test(); }, 'FCM accepted the test; delivery is not guaranteed.')} />
    <Text>{manager.receivedAt() ? 'Last message observed by this app: ' + new Date(manager.receivedAt()!).toLocaleString() : 'No message receipt observed by this app session yet. OS-displayed alerts while Buddy is closed may not appear here.'}</Text>
    <Button title="Refresh status" disabled={busy} onPress={() => void perform(() => manager.sync())} />
  </PageScroll>;
}
const styles = StyleSheet.create({
  screen: { backgroundColor: palette.background, padding: 20, gap: 16 },
  heading: { fontSize: 22, color: '#172554', fontWeight: '700' }
});
