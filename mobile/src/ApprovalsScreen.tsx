import React, { useCallback, useRef, useState } from 'react';
import { Alert, StyleSheet, View } from 'react-native';
import { Button, Text, PageScroll as ScrollView, Notice, Busy } from './ui';
import { palette } from './ux';
import { useFocusEffect } from '@react-navigation/native';
import { ApiError, type Approval, type BuddyApi } from './api';

const name = (kind: Approval['kind']) => kind === 'memory_store' ? 'Save memory' : 'Schedule generic reminder';
export default function ApprovalsScreen({ api }: { api: BuddyApi }) {
  const [items, setItems] = useState<Approval[]>([]);
  const [loaded, setLoaded] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const lock = useRef(false);
  const action = async (work: () => Promise<void>) => {
    if (lock.current) return;
    lock.current = true; setBusy(true); setError('');
    try { await work(); } catch (e) { setError(e instanceof ApiError ? e.message : 'Unable to manage approvals.'); }
    finally { lock.current = false; setBusy(false); }
  };
  const load = async () => { setItems((await api.listApprovals()).items); setLoaded(true); };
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
    <Busy visible={busy} /><Notice text={error} />
    {loaded && !busy && !error && !items.length && <Text>No approvals yet.</Text>}
    {[...items.filter(item => item.status === 'pending'), ...items.filter(item => item.status !== 'pending')].map(item => <View key={item.id} style={styles.card}>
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
          <Button tone="danger" title="Reject" disabled={busy} onPress={() => decide(item, 'reject')} />
          <Button tone="primary" title="Approve" disabled={busy} onPress={() => decide(item, 'approve')} />
        </View>
      </>}
      {item.status === 'executed' && <Text>{item.kind === 'memory_store' ? 'Memory saved.' : 'Reminder scheduled; not yet delivered.'}</Text>}
      {item.status === 'failed' && <Text>The action was not completed. No retry is performed.</Text>}
    </View>)}
  </ScrollView>;
}
const styles = StyleSheet.create({ content: { padding: 16, gap: 12 }, heading: { fontSize: 20, lineHeight: 28, fontWeight: '700', color: palette.ink },
  card: { backgroundColor: palette.surface, borderWidth: 1, borderColor: palette.border, borderRadius: 12, padding: 12, gap: 8 },
  row: { flexDirection: 'row', flexWrap: 'wrap', gap: 8, justifyContent: 'space-around' } });
