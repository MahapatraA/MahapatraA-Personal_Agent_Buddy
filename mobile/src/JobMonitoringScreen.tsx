import React, { useCallback, useRef, useState } from 'react';
import { Alert, StyleSheet, View } from 'react-native';
import { Button, Switch, Text, TextInput, PageScroll as ScrollView, Notice, Busy } from './ui';
import { deviceTimezone, validScheduleTimezone, wallTimeLabel, nextRunLabel } from './schedule-display';
import { palette } from './ux';
import { useFocusEffect } from '@react-navigation/native';
import { ApiError, type BuddyApi, type JobMonitoringStatus } from './api';

export default function JobMonitoringScreen({ api, openHistory }: { api: BuddyApi; openHistory: () => void }) {
  const [status, setStatus] = useState<JobMonitoringStatus | null>(null);
  const [query, setQuery] = useState(''), [location, setLocation] = useState('');
  const [time, setTime] = useState('08:00'), [timezone, setTimezone] = useState(deviceTimezone()), [push, setPush] = useState(false);
  const [busy, setBusy] = useState(false), [error, setError] = useState('');
  const lock = useRef(false);
  const action = async (work: () => Promise<void>) => {
    if (lock.current) return;
    lock.current = true; setBusy(true); setError('');
    try { await work(); } catch (e) { setError(e instanceof ApiError ? e.message : 'Unable to manage job monitoring.'); }
    finally { lock.current = false; setBusy(false); }
  };
  const refresh = async () => {
    const data = await api.monitoringSettings(); setStatus(data);
    setQuery(data.query); setLocation(data.location); setTime(data.time); setTimezone(!data.enabled && data.timezone === 'UTC' ? deviceTimezone() : data.timezone); setPush(data.push);
  };
  useFocusEffect(useCallback(() => { void action(refresh); }, [api]));
  const save = () => {
    if (!status?.available) return;
    const input = { query: query.trim(), location: location.trim(), time, timezone: timezone.trim(), push, sourceFingerprint: status.currentSourceFingerprint };
    Alert.alert('Authorize daily monitoring?', 'Buddy will search these permitted public boards daily: ' + status.sources.map(s => s.company + ' (' + s.provider + '/' + s.board + ')').join(', ') +
      '. Your filters remain on Buddy; matches are stored in your private discovery history. ' + (push ? 'A generic push may be sent if new jobs are saved.' : 'No push will be sent.') + ' No applications are submitted.', [
      { text: 'Cancel', style: 'cancel' }, { text: 'Authorize', onPress: () => void action(async () => { await api.configureMonitoring(input); await refresh(); }) }
    ]);
  };
  const disable = () => Alert.alert('Disable monitoring?', 'This erases saved monitoring filters and cancels queued searches. Previously saved jobs remain until you clear discovery history.', [
    { text: 'Cancel', style: 'cancel' }, { text: 'Disable', style: 'destructive', onPress: () => void action(async () => {
      await api.disableMonitoring(); setStatus(null); setQuery(''); setLocation(''); setPush(false); setTime('08:00'); setTimezone(deviceTimezone()); await refresh();
    }) }
  ]);
  const last = status?.lastRun;
  return <ScrollView contentContainerStyle={styles.content} keyboardShouldPersistTaps="handled">
    <Text>Check configured career boards once a day using ranked role and location matching. New matching postings are saved to discovery history; notifications are optional.</Text>
    {status && <Text>{status.enabled ? status.needsConsent ? 'Paused: sources or matching rules changed; review and authorize again.' : status.available ? 'Monitoring enabled' : 'Monitoring configured; background service unavailable.' : 'Monitoring disabled'}</Text>}
    {status && !status.available && <Text>Job sources or background scheduling are unavailable.</Text>}
    {!!status?.sources.length && <Text>Boards: {status.sources.map(s => s.company + ' (' + s.provider + ')').join(', ')}</Text>}
    <TextInput style={styles.input} accessibilityLabel="Job title or company" placeholder="Job title or company" maxLength={100} value={query} onChangeText={setQuery} editable={!busy} />
    <TextInput style={styles.input} accessibilityLabel="Location filter" placeholder="Location (optional)" maxLength={100} value={location} onChangeText={setLocation} editable={!busy} />
    <Text>Daily time (24-hour entry)</Text>
    <TextInput style={styles.input} accessibilityLabel="Monitoring time" value={time} maxLength={5} onChangeText={setTime} editable={!busy} />
    <Text>Time zone for this time</Text>
    <TextInput style={styles.input} accessibilityLabel="Monitoring timezone" value={timezone} maxLength={64} autoCapitalize="none" onChangeText={setTimezone} editable={!busy} />
    <Text>{wallTimeLabel(time)}</Text>
    <Button title={'Use device time zone (' + deviceTimezone() + ')'} disabled={busy} onPress={() => setTimezone(deviceTimezone())} />
    <View style={styles.row}><Text style={{ flex: 1 }}>Generic push for newly saved jobs</Text><Switch accessibilityLabel="Monitoring notifications" value={push} onValueChange={setPush} disabled={busy} /></View>
    <Button tone="primary" title="Authorize and save schedule" disabled={busy || !status?.available || !query.trim() || !validScheduleTimezone(timezone) || !/^([01]\d|2[0-3]):[0-5]\d$/.test(time)} onPress={save} />
    <Button tone="danger" title="Disable and clear monitoring settings" disabled={busy} onPress={disable} />
    {status?.nextRunAt && !status.needsConsent && status.available && <Text>Next scheduled run: {nextRunLabel(status.nextRunAt, status.timezone)}</Text>}
    <Busy visible={busy} /><Notice text={error} />
    <Button title="Refresh status" disabled={busy} onPress={() => void action(refresh)} />
    <Text style={styles.heading}>Last completed search</Text>
    {last ? <View style={styles.card}>
      <Text>{new Date(last.completedAt).toLocaleString()} · {last.newCount} newly saved</Text>
      {last.sources.map(source => <Text key={source.provider + ':' + source.board}>{source.company}: {source.status}</Text>)}
      {last.truncated && <Text>New-job limit reached. More matches may be saved on later searches.</Text>}
      {last.storageFull && <Text>History storage is full. Clear discovery history to reset and stop monitoring.</Text>}
      {last.notification === 'accepted' && <Text>Push accepted by FCM (delivery not guaranteed).</Text>}
      {last.notification === 'unconfirmed' && <Text>Push delivery not confirmed.</Text>}
      {last.sources.every(source => source.status === 'unavailable') && <Text>All boards unavailable; no new matches could be checked.</Text>}
    </View> : <Text>No completed monitoring search yet.</Text>}
    <Button title="Open discovery history" disabled={busy} onPress={openHistory} />
  </ScrollView>;
}
const styles = StyleSheet.create({ content: { padding: 16, gap: 12 }, heading: { fontSize: 20, lineHeight: 28, fontWeight: '700', color: palette.ink },
  input: { borderWidth: 1, borderColor: palette.border, borderRadius: 6, padding: 10 }, card: { backgroundColor: palette.surface, borderWidth: 1, borderColor: palette.border, borderRadius: 12, padding: 12, gap: 8 },
  row: { flexDirection: 'row', flexWrap: 'wrap', gap: 8, alignItems: 'center' } });
