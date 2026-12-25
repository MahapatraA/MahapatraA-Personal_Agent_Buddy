import React, { useCallback, useRef, useState } from 'react';
import { Alert, StyleSheet, View } from 'react-native';
import { Button, Switch, Text, TextInput, PageScroll as ScrollView, Notice, Busy } from './ui';
import { palette } from './ux';
import { useFocusEffect } from '@react-navigation/native';
import { ApiError, type BuddyApi, type Briefing, type BriefingSettings } from './api';

export default function BriefingsScreen({ api }: { api: BuddyApi }) {
  const [settings, setSettings] = useState<BriefingSettings>({ enabled: false, time: '08:00', timezone: Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC', push: false, includeGmail: true, includeCalendar: false });
  const [available, setAvailable] = useState(false);
  const [nextRun, setNextRun] = useState<string | null>(null);
  const [items, setItems] = useState<Briefing[]>([]);
  const [loaded, setLoaded] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const lock = useRef(false);
  const refresh = async () => {
    const [config, history] = await Promise.all([api.briefingSettings(), api.listBriefings()]);
    const { available, nextRunAt, ...values } = config;
    setAvailable(available); setNextRun(nextRunAt); setSettings(values); setItems(history.items); setLoaded(true);
  };
  const action = async (work: () => Promise<void>) => {
    if (lock.current) return;
    lock.current = true; setBusy(true); setError('');
    try { await work(); } catch (e) { setError(e instanceof ApiError ? e.message : 'Unable to load briefing.'); }
    finally { lock.current = false; setBusy(false); }
  };
  useFocusEffect(useCallback(() => { void action(refresh); }, [api]));
  const save = () => {
    const persist = () => void action(async () => { await api.configureBriefing(settings, settings.enabled); await refresh(); });
    if (!settings.enabled) return persist();
    Alert.alert('Enable daily briefing?', 'Buddy will read and store selected sources daily: ' + [settings.includeGmail ? 'up to five Gmail headers' : '', settings.includeCalendar ? 'up to ten upcoming Calendar event titles and times' : ''].filter(Boolean).join(' and ') + '. Data is retained for 30 days. No email bodies, event descriptions or AI provider disclosure. Optional notifications contain no private details.', [
      { text: 'Cancel', style: 'cancel' }, { text: 'Authorize', onPress: persist }
    ]);
  };
  const erase = () => Alert.alert('Delete briefing history?', 'This also disables future briefings.', [
    { text: 'Cancel', style: 'cancel' }, { text: 'Delete', style: 'destructive', onPress: () => void action(async () => { await api.clearBriefings(); await refresh(); }) }
  ]);
  return <ScrollView contentContainerStyle={styles.content}>
    <Text style={styles.heading}>Daily briefing</Text>
    <Text>Connect and choose Gmail headers from the previous 24 hours, Calendar events in the next 24 hours, or both.</Text>
    {!available && <Text>Background jobs are unavailable.</Text>}
    <View style={styles.row}><Text>Enable briefing</Text><Switch accessibilityLabel="Enable daily briefing" value={settings.enabled} disabled={busy || (!available && !settings.enabled)} onValueChange={enabled => setSettings(s => ({ ...s, enabled }))} /></View>
    <View style={styles.row}><Text>Include Gmail</Text><Switch accessibilityLabel="Include Gmail" value={settings.includeGmail} disabled={busy} onValueChange={includeGmail => setSettings(s => ({ ...s, includeGmail }))} /></View>
    <View style={styles.row}><Text>Include Calendar</Text><Switch accessibilityLabel="Include Calendar" value={settings.includeCalendar} disabled={busy} onValueChange={includeCalendar => setSettings(s => ({ ...s, includeCalendar }))} /></View>
    <Text>Daily time (24-hour HH:MM)</Text>
    <TextInput style={styles.input} accessibilityLabel="Daily time" value={settings.time} editable={!busy} onChangeText={time => setSettings(s => ({ ...s, time }))} />
    <Text>Time zone (IANA, e.g. Asia/Kolkata)</Text>
    <TextInput style={styles.input} accessibilityLabel="Time zone" value={settings.timezone} autoCapitalize="none" editable={!busy} onChangeText={timezone => setSettings(s => ({ ...s, timezone }))} />
    <View style={styles.row}><Text>Generic push notification</Text><Switch accessibilityLabel="Briefing push notifications" value={settings.push} disabled={busy} onValueChange={push => setSettings(s => ({ ...s, push }))} /></View>
    <Button tone="primary" title="Save settings" disabled={busy || !loaded || (settings.enabled && (!available || (!settings.includeGmail && !settings.includeCalendar)))} onPress={save} />
    {nextRun && <Text>Next run: {new Date(nextRun).toLocaleString()} (device time)</Text>}
    <Busy visible={busy} /><Notice text={error} />
    <Button title="Refresh" disabled={busy} onPress={() => void action(refresh)} />
    <Button tone="danger" title="Delete history and disable" disabled={busy} onPress={erase} />
    <Text style={styles.heading}>History</Text>
    {loaded && !busy && !error && !items.length && <Text>No briefings yet.</Text>}
    {items.map(item => <View key={item.localDate} style={styles.card}>
      <Text style={styles.heading}>{item.localDate}</Text>
      {item.sourceStatus === 'not_requested' ? null : item.sourceStatus === 'unavailable' ? <Text>Gmail unavailable for this briefing.</Text> : !item.emails.length ? <Text>No matching emails.</Text> : item.emails.map(mail => <View key={mail.id}>
        <Text style={styles.subject}>{mail.subject || '(No subject)'}</Text><Text>{mail.from}</Text><Text>{mail.date}</Text>
      </View>)}
      {item.truncated && <Text>More matching emails may be available in Gmail.</Text>}
      {item.calendarStatus !== 'not_requested' && <Text style={styles.heading}>Calendar</Text>}
      {item.calendarStatus === 'unavailable' ? <Text>Calendar unavailable for this briefing.</Text> : item.calendarStatus === 'available' && (!item.events.length ? <Text>No upcoming events in this window.</Text> : item.events.map(event => <View key={event.id}>
        <Text style={styles.subject}>{event.title || '(No title)'}</Text>
        <Text>{event.allDay ? event.start + ' – ' + event.end + ' (all-day, end exclusive)' : new Date(event.start).toLocaleString() + ' – ' + new Date(event.end).toLocaleString()}</Text>
      </View>))}
      {item.calendarTruncated && <Text>More events may be available in Calendar.</Text>}
    </View>)}
  </ScrollView>;
}
const styles = StyleSheet.create({ content: { padding: 16, gap: 12 }, row: { flexDirection: 'row', flexWrap: 'wrap', gap: 8, alignItems: 'center', justifyContent: 'space-between' }, heading: { fontSize: 20, lineHeight: 28, fontWeight: '700', color: palette.ink }, input: { borderWidth: 1, borderColor: palette.border, padding: 10, borderRadius: 6 }, card: { backgroundColor: palette.surface, padding: 12, borderWidth: 1, borderColor: palette.border, borderRadius: 12, gap: 8 }, subject: { fontWeight: '600' } });
