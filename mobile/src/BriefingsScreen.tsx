import React, { useCallback, useRef, useState } from 'react';
import { Alert, Button, ScrollView, StyleSheet, Switch, Text, TextInput, View } from 'react-native';
import { useFocusEffect } from '@react-navigation/native';
import { ApiError, type BuddyApi, type Briefing, type BriefingSettings } from './api';

export default function BriefingsScreen({ api }: { api: BuddyApi }) {
  const [settings, setSettings] = useState<BriefingSettings>({ enabled: false, time: '08:00', timezone: Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC', push: false });
  const [available, setAvailable] = useState(false);
  const [nextRun, setNextRun] = useState<string | null>(null);
  const [items, setItems] = useState<Briefing[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const lock = useRef(false);
  const refresh = async () => {
    const [config, history] = await Promise.all([api.briefingSettings(), api.listBriefings()]);
    const { available, nextRunAt, ...values } = config;
    setAvailable(available); setNextRun(nextRunAt); setSettings(values); setItems(history.items);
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
    Alert.alert('Enable daily Gmail briefing?', 'Buddy will read and store up to five matching email headers daily for 30 days. No email bodies or AI provider disclosure. Optional notifications contain no email details. You can disable or delete briefings anytime.', [
      { text: 'Cancel', style: 'cancel' }, { text: 'Authorize', onPress: persist }
    ]);
  };
  const erase = () => Alert.alert('Delete briefing history?', 'This also disables future briefings.', [
    { text: 'Cancel', style: 'cancel' }, { text: 'Delete', style: 'destructive', onPress: () => void action(async () => { await api.clearBriefings(); await refresh(); }) }
  ]);
  return <ScrollView contentContainerStyle={styles.content}>
    <Text style={styles.heading}>Daily Gmail briefing</Text>
    <Text>Connect Gmail and opt in to receive unread or important inbox email headers from the previous 24 hours. Calendar is not yet included.</Text>
    {!available && <Text>Background jobs are unavailable.</Text>}
    <View style={styles.row}><Text>Enable briefing</Text><Switch accessibilityLabel="Enable daily briefing" value={settings.enabled} disabled={busy || (!available && !settings.enabled)} onValueChange={enabled => setSettings(s => ({ ...s, enabled }))} /></View>
    <Text>Daily time (24-hour HH:MM)</Text>
    <TextInput style={styles.input} accessibilityLabel="Daily time" value={settings.time} editable={!busy} onChangeText={time => setSettings(s => ({ ...s, time }))} />
    <Text>Time zone (IANA, e.g. Asia/Kolkata)</Text>
    <TextInput style={styles.input} accessibilityLabel="Time zone" value={settings.timezone} autoCapitalize="none" editable={!busy} onChangeText={timezone => setSettings(s => ({ ...s, timezone }))} />
    <View style={styles.row}><Text>Generic push notification</Text><Switch accessibilityLabel="Briefing push notifications" value={settings.push} disabled={busy} onValueChange={push => setSettings(s => ({ ...s, push }))} /></View>
    <Button title="Save settings" disabled={busy || (settings.enabled && !available)} onPress={save} />
    {nextRun && <Text>Next run: {new Date(nextRun).toLocaleString()} (device time)</Text>}
    {!!error && <Text accessibilityRole="alert">{error}</Text>}
    <Button title="Refresh" disabled={busy} onPress={() => void action(refresh)} />
    <Button title="Delete history and disable" disabled={busy} onPress={erase} />
    <Text style={styles.heading}>History</Text>
    {!items.length && <Text>No briefings yet.</Text>}
    {items.map(item => <View key={item.localDate} style={styles.card}>
      <Text style={styles.heading}>{item.localDate}</Text>
      {item.sourceStatus === 'unavailable' ? <Text>Gmail unavailable for this briefing.</Text> : !item.emails.length ? <Text>No matching emails.</Text> : item.emails.map(mail => <View key={mail.id}>
        <Text style={styles.subject}>{mail.subject || '(No subject)'}</Text><Text>{mail.from}</Text><Text>{mail.date}</Text>
      </View>)}
      {item.truncated && <Text>More matching emails may be available in Gmail.</Text>}
    </View>)}
  </ScrollView>;
}
const styles = StyleSheet.create({ content: { padding: 16, gap: 12 }, row: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' }, heading: { fontSize: 18, fontWeight: '600' }, input: { borderWidth: 1, borderColor: '#999', padding: 10, borderRadius: 6 }, card: { padding: 12, borderWidth: 1, borderColor: '#aaa', borderRadius: 8, gap: 8 }, subject: { fontWeight: '600' } });
