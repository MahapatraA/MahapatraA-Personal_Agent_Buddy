import React, { useCallback, useRef, useState } from 'react';
import { Alert, AppState, StyleSheet, View } from 'react-native';
import { Button, Text, PageScroll as ScrollView, Notice, Busy } from './ui';
import { palette } from './ux';
import { useFocusEffect } from '@react-navigation/native';
import { approvalAlarmDetail, approvalAuthority, decideWithAlarm, isDeviceReminder } from './approval-alarm';
import { eventAlarm, type EventAlarmStatus } from './event-alarm';
import { type Approval, type BuddyApi } from './api';

const name = (kind: Approval['kind']) => kind === 'memory_store' ? 'Save memory' : kind === 'calendar_create' ? 'Create Calendar event' : kind === 'job_monitor_configure' ? 'Authorize daily job monitoring' : 'Schedule generic reminder';
function monitorDetail(payload: Extract<NonNullable<Approval['payload']>, { kind: 'job_monitor_configure' }>) {
  return 'Role: ' + payload.query + '\nLocation: ' + (payload.location || 'Any') + '\nDaily at ' + payload.time + ' (' + payload.timezone + ')' +
    '\nBoards: ' + payload.sources.map(s => s.company + ' (' + s.provider + '/' + s.board + ')').join(', ') +
    '\n' + (payload.push ? 'Generic push for new matches' : 'No push') + '\nReplaces existing schedule. No application submissions.';
}
export default function ApprovalsScreen({ api, owner, isCurrentOwner }: { api: BuddyApi; owner: string; isCurrentOwner: () => boolean }) {
  const [items, setItems] = useState<Approval[]>([]);
  const [loaded, setLoaded] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [alarmStatus, setAlarmStatus] = useState<EventAlarmStatus | null>(null);
  const [notice, setNotice] = useState('');
  const lock = useRef(false);
  const focus = useRef(0);
  const action = async (work: () => Promise<void>) => {
    if (lock.current) return;
    lock.current = true; setBusy(true); setError(''); setNotice('');
    try { await work(); } catch (e) { setError(e instanceof Error ? e.message : 'Unable to manage approvals.'); }
    finally { lock.current = false; setBusy(false); }
  };
  const load = async () => { setAlarmStatus(await eventAlarm.status(owner).catch(() => null)); setItems((await api.listApprovals()).items); setLoaded(true); };
  useFocusEffect(useCallback(() => { ++focus.current; void action(load); return ()=>{++focus.current;}; }, [api, owner]));
  const decide = (item: Approval, decision: 'approve' | 'reject', withAlarm = false) => {
    const stamp=focus.current;
    const current=approvalAuthority(api,()=>isCurrentOwner() && AppState.currentState==='active' && focus.current===stamp,decision);
    const payload = item.payload;
    if (!payload || payload.kind !== item.kind || item.status !== 'pending') return;
    const detail = payload.kind === 'memory_store' ? payload.title + '\n' + payload.content : (payload.kind === 'calendar_create' || isDeviceReminder(payload)) ? approvalAlarmDetail(payload) : payload.kind === 'job_monitor_configure' ? monitorDetail(payload) : payload.scheduledAt;
    Alert.alert(decision === 'approve' ? 'Approve this exact action?' : 'Reject this action?',
      (isDeviceReminder(payload) ? 'Schedule Buddy alarm' : name(item.kind)) + '\n' + detail + (withAlarm ? '\nAlso schedule an optional ringing Buddy alarm on this phone.' : ''), [
        { text: 'Cancel', style: 'cancel' },
        { text: decision === 'approve' ? 'Approve' : 'Reject', style: decision === 'reject' ? 'destructive' : 'default', onPress: () => void action(async () => {
          if (!current()) {setNotice('Approval interrupted. No new action was sent.');return;}
          const { notice: outcome } = await decideWithAlarm(api, owner, item, decision, withAlarm,current);
          if (isCurrentOwner()) setNotice(outcome);
          await load();
        }) }
      ]);
  };
  return <ScrollView contentContainerStyle={styles.content}>
    <Text>Review each proposal carefully. Nothing is executed until you approve the exact action. Proposals expire after 10 minutes. Explicitly approving a current preview authorizes only that action; withdrawal cancels pending grants.</Text>
    <Button title="Refresh" disabled={busy} onPress={() => void action(load)} />
    <Busy visible={busy} /><Notice text={error} /><Notice text={notice} success />
    {loaded && !busy && !error && !items.length && <Text>No approvals yet.</Text>}
    {[...items.filter(item => item.status === 'pending'), ...items.filter(item => item.status !== 'pending')].map(item => <View key={item.id} style={styles.card}>
      <Text style={styles.heading}>{isDeviceReminder(item.payload) || (item.kind === 'schedule_reminder' && item.resultId === item.id) ? 'Schedule Buddy alarm' : name(item.kind)}</Text>
      <Text>Status: {item.status}</Text>
      {item.payload?.kind === 'memory_store' && <>
        <Text>Store in your personal memory:</Text>
        <Text style={styles.heading}>{item.payload.title}</Text>
        <Text selectable>{item.payload.content}</Text>
      </>}
      {item.payload?.kind === 'schedule_reminder' && <>
        <Text>{isDeviceReminder(item.payload) ? approvalAlarmDetail(item.payload) : 'Schedule one generic push reminder (delivery not guaranteed):'}</Text>
        <Text selectable>{item.payload.scheduledAt}</Text>
        <Text>{new Date(item.payload.scheduledAt).toLocaleString()} (device time)</Text>
      </>}
      {item.payload?.kind === 'calendar_create' && <Text selectable>{approvalAlarmDetail(item.payload)}</Text>}
      {item.payload?.kind === 'job_monitor_configure' && <Text selectable>{monitorDetail(item.payload)}</Text>}
      {item.status === 'pending' && item.payload && <>
        <Text>Expires: {new Date(item.expiresAt).toLocaleString()}</Text>
        <View style={styles.row}>
          <Button tone="danger" title="Reject" disabled={busy} onPress={() => decide(item, 'reject')} />
          <Button tone="primary" title={item.payload.kind === 'calendar_create' ? 'Approve (Google reminder)' : 'Approve'} disabled={busy || (isDeviceReminder(item.payload) && (!alarmStatus?.standaloneSupported || !alarmStatus.exact || !alarmStatus.notifications || !alarmStatus.audible))} onPress={() => decide(item, 'approve')} />
          {item.payload.kind === 'calendar_create' && <Button tone="primary" title="Approve + Buddy alarm" disabled={busy || !alarmStatus?.supported || !alarmStatus.exact || !alarmStatus.notifications} onPress={() => decide(item, 'approve', true)} />}
        </View>
        {isDeviceReminder(item.payload) && (!alarmStatus?.standaloneSupported || !alarmStatus.exact || !alarmStatus.notifications || !alarmStatus.audible) && <Text>Enable exact alarms and sound in Calendar &amp; alarms before approving this device reminder.</Text>}
        {item.payload.kind === 'calendar_create' && (!alarmStatus?.exact || !alarmStatus?.notifications) && <Text>To use a ringing Buddy alarm, enable permissions in Calendar before approving. You can also add one after approval.</Text>}
      </>}
      {item.status === 'executed' && <Text>{item.kind === 'memory_store' ? 'Memory saved.' : item.kind === 'calendar_create' ? 'Calendar event created with reminder. Delivery is managed by Google Calendar.' : item.kind === 'job_monitor_configure' ? 'Daily monitoring schedule authorized. See Job monitoring for the next run.' : item.resultId === item.id ? 'Alarm authorized; check Calendar & alarms for actual device registration.' : 'Reminder scheduled; not yet delivered.'}</Text>}
      {item.status === 'failed' && <Text>{item.errorCode === 'calendar_outcome_unknown' ? 'Calendar outcome not confirmed. Refresh, then check Google Calendar before making another proposal. No automatic retry.' : 'The action was not completed. No retry is performed.'}</Text>}
    </View>)}
  </ScrollView>;
}
const styles = StyleSheet.create({ content: { padding: 16, gap: 12 }, heading: { fontSize: 20, lineHeight: 28, fontWeight: '700', color: palette.ink },
  card: { backgroundColor: palette.surface, borderWidth: 1, borderColor: palette.border, borderRadius: 12, padding: 12, gap: 8 },
  row: { flexDirection: 'row', flexWrap: 'wrap', gap: 8, justifyContent: 'space-around' } });
