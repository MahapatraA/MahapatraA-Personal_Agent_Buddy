import React, { useEffect, useState } from 'react';
import { ActivityIndicator, Button, StyleSheet, Text } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import type { PushManager } from './push-manager';

export default function NotificationsScreen({ manager }: { manager: PushManager }) {
  const [status, setStatus] = useState<Awaited<ReturnType<PushManager['status']>> | null>(null);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState('');
  const perform = async (fn: () => Promise<void>, success = '') => {
    if (busy) return;
    setBusy(true); setNotice('');
    try { await fn(); setNotice(success); }
    catch (e) { setNotice(e instanceof Error ? e.message : 'Notification operation failed.'); }
    finally {
      try { setStatus(await manager.status()); } catch { setStatus(null); }
      setBusy(false);
    }
  };
  useEffect(() => { void perform(async () => { await manager.sync(); }); }, [manager]);
  return <SafeAreaView edges={['bottom', 'left', 'right']} style={styles.screen}>
    <Text style={styles.heading}>Push notifications</Text>
    <Text>Opt in to generic Buddy alerts on this device. Email and chat text are never included in push messages.</Text>
    {notice ? <Text accessibilityRole="alert">{notice}</Text> : null}
    {busy && <ActivityIndicator accessibilityLabel="Loading notification settings" />}
    {!status ? <Text>Notification status unavailable.</Text> :
      !status.enabled ? <Text>FCM is not configured on the backend.</Text> :
      !status.available ? <Text>Push requires a Firebase-configured native Android or iOS build, not Expo Go.</Text> :
      <Text>{status.registered ? 'Notifications enabled on this device.' : status.optedIn ? 'Registration unavailable; refresh or enable again.' : 'Notifications disabled.'}</Text>}
    <Button title="Enable notifications" disabled={busy || !status?.enabled || !status.available || status.registered} onPress={() => void perform(() => manager.enable(), 'Notifications enabled.')} />
    <Button title="Disable notifications" disabled={busy || (!status?.optedIn && !status?.available)} onPress={() => void perform(() => manager.disable(), 'Notifications disabled.')} />
    <Button title="Send test notification" disabled={busy || !status?.registered} onPress={() => void perform(async () => { await manager.test(); }, 'FCM accepted the test; delivery is not guaranteed.')} />
    <Button title="Refresh status" disabled={busy} onPress={() => void perform(() => manager.sync())} />
  </SafeAreaView>;
}
const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: '#fff', padding: 20, gap: 16 },
  heading: { fontSize: 22, color: '#172554', fontWeight: '700' }
});
