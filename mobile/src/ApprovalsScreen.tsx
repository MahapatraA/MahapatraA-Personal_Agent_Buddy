import React, { useCallback, useRef, useState } from 'react';
import { Alert, Button, ScrollView, StyleSheet, Text, View } from 'react-native';
import { useFocusEffect } from '@react-navigation/native';
import { ApiError, type Approval, type BuddyApi } from './api';

const name = (kind: Approval['kind']) => kind === 'memory_store' ? 'Save memory' : 'Schedule generic reminder';
export default function ApprovalsScreen({ api }: { api: BuddyApi }) {
  const [items, setItems] = useState<Approval[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const lock = useRef(false);
  const action = async (work: () => Promise<void>) => {
    if (lock.current) return;
    lock.current = true; setBusy(true); setError('');
    try { await work(); } catch (e) { setError(e instanceof ApiError ? e.message : 'Unable to manage approvals.'); }
    finally { lock.current = false; setBusy(false); }
  };
  const load = async () => setItems((await api.listApprovals()).items);
  useFocusEffect(useCallback(() => { void action(load); }, [api]));
  const decide = (item: Approval, decision: 'approve' | 'reject') => {
    const payload = item.payload;
    if (!payload || payload.kind !== item.kind || item.status !== 'pending') return;
    const detail = payload.kind === 'memory_store' ? payload.title + '\n' + payload.content : payload.scheduledAt;
    Alert.alert(decision === 'approve' ? 'Approve this exact action?' : 'Reject this action?',
      name(item.kind) + '\n' + detail, [
        { text: 'Cancel', style: 'cancel' },
        { text: decision === 'approve' ? 'Approve' : 'Reject', style: decision === 'reject' ? 'destructive' : 'default', onPress: () => void action(async () => {
          await api.decideApproval(item.id, item.fingerprint, decision); await load();
        }) }
      ]);
  };
  return <ScrollView contentContainerStyle={styles.content}>
    <Text>Review each proposal carefully. Nothing is executed until you approve the exact action. Proposals expire after 10 minutes.</Text>
    <Button title="Refresh" disabled={busy} onPress={() => void action(load)} />
    {!!error && <Text accessibilityRole="alert">{error}</Text>}
    {!items.length && <Text>No approvals yet.</Text>}
    {items.map(item => <View key={item.id} style={styles.card}>
      <Text style={styles.heading}>{name(item.kind)}</Text>
      <Text>Status: {item.status}</Text>
      {item.payload?.kind === 'memory_store' && <>
        <Text>Store in your personal memory:</Text>
        <Text style={styles.heading}>{item.payload.title}</Text>
        <Text selectable>{item.payload.content}</Text>
      </>}
      {item.payload?.kind === 'schedule_reminder' && <>
        <Text>Schedule one generic push reminder (delivery not guaranteed):</Text>
        <Text selectable>{item.payload.scheduledAt}</Text>
        <Text>{new Date(item.payload.scheduledAt).toLocaleString()} (device time)</Text>
      </>}
      {item.status === 'pending' && item.payload && <>
        <Text>Expires: {new Date(item.expiresAt).toLocaleString()}</Text>
        <View style={styles.row}>
          <Button title="Reject" disabled={busy} onPress={() => decide(item, 'reject')} />
          <Button title="Approve" disabled={busy} onPress={() => decide(item, 'approve')} />
        </View>
      </>}
      {item.status === 'executed' && <Text>{item.kind === 'memory_store' ? 'Memory saved.' : 'Reminder scheduled; not yet delivered.'}</Text>}
      {item.status === 'failed' && <Text>The action was not completed. No retry is performed.</Text>}
    </View>)}
  </ScrollView>;
}
const styles = StyleSheet.create({ content: { padding: 16, gap: 12 }, heading: { fontSize: 18, fontWeight: '600' },
  card: { borderWidth: 1, borderColor: '#aaa', borderRadius: 8, padding: 12, gap: 8 },
  row: { flexDirection: 'row', justifyContent: 'space-around' } });
