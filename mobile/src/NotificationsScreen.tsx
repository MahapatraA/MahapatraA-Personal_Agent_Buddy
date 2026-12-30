import React, { useCallback, useEffect, useRef, useState } from 'react';
import { ActivityIndicator, Linking, Platform, StyleSheet } from 'react-native';
import { Button, Text, Notice, PageScroll } from './ui';
import { palette } from './ux';
import { useFocusEffect } from '@react-navigation/native';
import { describeBackgroundRun, type PushManager } from './push-manager';

export default function NotificationsScreen({ manager }: { manager: PushManager }) {
  const [status, setStatus] = useState<Awaited<ReturnType<PushManager['status']>> | null>(null);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState('');
  const [failed, setFailed] = useState(false);
  const lock = useRef(false);
  const [test, setTest] = useState(manager.diagnostics());
  const [receipt, setReceipt] = useState(manager.receivedAt());
  const [history, setHistory] = useState(manager.receiptHistory());
  const [provider,setProvider]=useState<Awaited<ReturnType<PushManager['providerHistory']>>>(null);
  const [scheduler, setScheduler] = useState<Awaited<ReturnType<PushManager['schedulerDiagnostics']>> | null>(null);
  useEffect(() => manager.subscribeDiagnostics(() => { setTest(manager.diagnostics()); setReceipt(manager.receivedAt()); setHistory(manager.receiptHistory()); }), [manager]);
  const refresh = async () => {
    try { await manager.sync(); }
    finally { const [runs,deliveries]=await Promise.all([manager.schedulerDiagnostics(),manager.providerHistory()]); setScheduler(runs);setProvider(deliveries); }
  };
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
  useFocusEffect(useCallback(() => { void perform(async () => { await refresh(); }); }, [manager]));
  return <PageScroll contentContainerStyle={styles.screen}>
    <Text style={styles.heading}>Push notifications</Text>
    <Text>Opt in to generic Buddy alerts on this device. Email and chat text are never included in push messages.</Text>
    <Notice text={notice} success={!failed} />
    {busy && <ActivityIndicator accessibilityLabel="Loading notification settings" />}
    {!status ? (busy ? null : <Text>Notification status unavailable. Refresh to retry.</Text>) :
      status.backend === 'unavailable' ? <Text>Backend notification status unavailable. Check server connectivity.</Text> :
      !status.enabled ? <Text>FCM is not configured on the backend.</Text> :
      !status.available ? <Text>Push requires a Firebase-configured native Android or iOS build, not Expo Go.</Text> :
      <Text>{status.registered ? 'Notifications enabled on this device.' : status.optedIn ? (status.registration === 'unavailable' ? 'Registration status unavailable. Check server connectivity.' : 'Device is not registered. Repair registration or enable again.') : 'Notifications disabled.'}</Text>}
    {status?.permission === false && <Text>Android/iOS notification permission is blocked. Enable it in device settings.</Text>}
    {status?.channels && <>
      <Text>Android notification permission: {status.channels.systemEnabled ? 'Allowed' : 'Blocked'}</Text>
      <Text>Update alerts: {status.channels.updates} · Briefing alerts: {status.channels.briefings}</Text>
    </>}
    <Button title="Open device notification settings" onPress={() => void Linking.openSettings().catch(() => setNotice('Open Android Settings → Apps → Buddy → Notifications.'))} />
    <Button tone="primary" title="Enable notifications" disabled={busy || !status?.enabled || !status.available || status.registered} onPress={() => void perform(() => manager.enable(), 'Notifications enabled.')} />
    <Button title="Disable notifications" disabled={busy} onPress={() => void perform(() => manager.disable(), 'Notifications disabled.')} />
    <Button title="Replace notification registration" disabled={busy || !status?.optedIn || !status.enabled || !status.available || status.permission !== true} onPress={() => void perform(() => manager.repair(), 'Device registration replaced. Send a test to verify delivery.')} />
    <Text>Replacement requests a fresh Firebase token. If delivery still fails, verify that the APK and backend use the same Firebase project.</Text>
    <Button title="Send test notification" disabled={busy || !status?.optedIn || !status.enabled} onPress={() => void perform(async () => { await manager.test(); })} />
    {test && <>
      <Text>FCM test: {test.acceptance === 'accepted' ? 'Accepted by Firebase' : test.acceptance === 'sending' ? 'Sending…' : 'Acceptance unconfirmed'}</Text>
      <Text>{test.receivedAt ? 'Matching device receipt: ' + new Date(test.receivedAt).toLocaleTimeString() : test.acceptance === 'accepted' && !test.correlated ? 'Backend did not confirm test correlation. Update the backend.' : 'Matching device receipt not observed yet. Tracked Android alerts record receipt when processed; older builds may require opening the alert.'}</Text>
      {test.receivedAt && <Text>{test.display === 'posted' ? 'Android accepted the alert; visibility and sound are not guaranteed.' : test.display === 'blocked' ? 'Android blocked the alert. Check channel settings.' : test.display === 'unavailable' ? 'Alert helper unavailable or failed.' : test.display === 'system_opened' ? 'Notification opened from the system tray.' : 'Message received; display not confirmed.'}</Text>}
    </>}
    <Text>{receipt ? 'Last message observed by this app: ' + new Date(receipt).toLocaleString() : 'No message receipt observed in this session. Background notifications may not be observed until opened.'}</Text>
    {Platform.OS === 'android' && <>
      <Text style={styles.heading}>Recent device receipts</Text>
      <Text>Stored locally for the current registration. Posting is not proof that you saw or heard an alert.</Text>
      {history.slice().reverse().slice(0, 8).map(item => <Text key={item.deliveryId}>{item.kind === 'briefing_voice' ? 'Briefing' : item.kind} · {new Date(item.receivedAt).toLocaleString()} — {item.display}</Text>)}
      {history.length === 0 && <Text>No tracked receipt recorded yet.</Text>}
      <Text style={styles.heading}>Local Android tests</Text>
      <Text>Test the phone's notification channels without Firebase or the backend. Look in the notification shade and check sound settings.</Text>
      <Button title="Test update alert locally" disabled={busy} onPress={() => void perform(() => manager.localTest(false), 'Android accepted local update alert. Check the notification shade.')} />
      <Button title="Test briefing alert locally" disabled={busy} onPress={() => void perform(() => manager.localTest(true), 'Android accepted local briefing alert. Check the notification shade.')} />
    </>}
    {provider && <>
      <Text style={styles.heading}>Recent provider attempts</Text>
      {provider.slice(0,8).map(item=><Text key={item.id}>{item.kind} · {new Date(item.createdAt).toLocaleString()} — {item.status} · {item.attempts??1} attempt(s){item.retryAt?' · retry due '+new Date(item.retryAt).toLocaleString():''}{item.receivedAt?' · device receipt recorded':''}</Text>)}
      {provider.length===0 && <Text>No provider attempts recorded for this registration.</Text>}
    </>}
    <Text style={styles.heading}>Background scheduling</Text>
    <Text>{scheduler?.enabled === true ? 'Scheduling configured. A running worker and Redis are still required.' : scheduler?.enabled === false ? 'Background scheduling is disabled.' : 'Scheduler status unavailable.'}</Text>
    {scheduler?.runs?.map(run => <Text key={run.id}>{run.kind === 'briefing' ? 'Briefing' : 'Reminder'} · {new Date(run.scheduledAt).toLocaleString()} — {describeBackgroundRun(run)}</Text>)}
    {scheduler?.runs?.length === 0 && <Text>No recent reminder or briefing jobs recorded.</Text>}
    {scheduler?.runs === null && <Text>Job history unavailable.</Text>}
    <Button title="Refresh status" disabled={busy} onPress={() => void perform(refresh)} />
  </PageScroll>;
}
const styles = StyleSheet.create({
  screen: { backgroundColor: palette.background, padding: 20, gap: 16 },
  heading: { fontSize: 22, color: '#172554', fontWeight: '700' }
});
