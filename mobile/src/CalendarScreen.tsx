import React, { useCallback, useRef, useState } from 'react';
import { Alert, Linking, StyleSheet, View } from 'react-native';
import { Button, Text, TextInput, PageScroll as ScrollView, Notice, Busy } from './ui';
import { palette } from './ux';
import { useFocusEffect } from '@react-navigation/native';
import { ApiError, type BuddyApi, type CalendarStatus, type CalendarEvent } from './api';

export default function CalendarScreen({ api }: { api: BuddyApi }) {
  const [status, setStatus] = useState<CalendarStatus | null>(null);
  const [proof, setProof] = useState('');
  const [items, setItems] = useState<CalendarEvent[]>([]);
  const [window, setWindow] = useState<{ from: string; to: string } | null>(null);
  const [next, setNext] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const lock = useRef(false);
  const action = async (work: () => Promise<void>) => {
    if (lock.current) return;
    lock.current = true; setBusy(true); setError('');
    try { await work(); } catch (e) { setError(e instanceof ApiError ? e.message : 'Unable to load Calendar.'); }
    finally { lock.current = false; setBusy(false); }
  };
  const load = async (more = false) => {
    const current = more && window ? window : { from: new Date().toISOString(), to: new Date(Date.now() + 7 * 86400000).toISOString() };
    const page = await api.calendarEvents(current.from, current.to, more ? next ?? undefined : undefined);
    setWindow(current); setNext(page.nextPageToken);
    setItems(old => more ? [...old, ...page.items.filter(item => !old.some(o => o.id === item.id))] : page.items);
  };
  const refresh = async () => {
    const value = await api.calendarStatus(); setStatus(value);
    setItems([]); setNext(null); setWindow(null);
    if (value.connected) await load();
  };
  useFocusEffect(useCallback(() => { void action(refresh); }, [api]));
  const disconnect = () => Alert.alert('Disconnect Calendar?', 'This removes the stored Calendar token and disables Calendar in future briefings. Existing briefing history can be deleted separately.', [
    { text: 'Cancel', style: 'cancel' }, { text: 'Disconnect', style: 'destructive', onPress: () => void action(async () => {
      const result = await api.calendarDisconnect(); await refresh();
      if (!result.revoked) setError('Disconnected locally. Revoke access in Google Account settings.');
    }) }
  ]);
  return <ScrollView contentContainerStyle={styles.content}>
    <Text style={styles.heading}>Google Calendar</Text>
    <Text>Primary calendar access. Read-only by default. With optional write permission, Buddy can propose a new event with a custom reminder; you must approve it separately. No invitations, edits, deletion or AI sharing.</Text>
    <Busy visible={busy} /><Notice text={error} />
    <Button title="Refresh" disabled={busy} onPress={() => void action(refresh)} />
    {status && !status.configured && <Text>Calendar OAuth is not configured on the backend.</Text>}
    {status?.configured && !status.connected && <>
      <Button tone="primary" title="Connect Calendar" disabled={busy} onPress={() => void action(async () => { setProof(''); await Linking.openURL(await api.calendarStart()); })} />
      {status.writeAvailable && <Button title="Connect with event creation permission" disabled={busy} onPress={() => Alert.alert('Allow event proposals?', 'Google grants access to manage owned calendar events. Buddy uses it only to read events and create the exact event you approve, with a Calendar reminder. Select your test account.', [
        { text: 'Cancel', style: 'cancel' }, { text: 'Continue', onPress: () => void action(async () => { setProof(''); await Linking.openURL(await api.calendarStart(true)); }) }
      ])} />}
      <Text>Choose your Google account, grant the requested event permission, then paste the one-time code from the callback page.</Text>
      <TextInput style={styles.input} accessibilityLabel="Calendar connection code" secureTextEntry autoCapitalize="none" autoCorrect={false} maxLength={60} value={proof} editable={!busy} onChangeText={setProof} />
      <Button tone="primary" title="Confirm connection" disabled={busy || !/^[A-Za-z0-9_-]{43}$/.test(proof.trim())} onPress={() => void action(async () => { const code = proof.trim(); setProof(''); await api.calendarComplete(code); await refresh(); })} />
    </>}
    {status?.connected && <>
      <Button tone="danger" title="Disconnect Calendar" disabled={busy} onPress={disconnect} />
      <Text>{status.writeAccess ? 'Event creation authorized. In chat, enable Actions and say “Schedule OA tomorrow at 6 pm remind me 15 minutes before.” Review in Approvals.' : status.writeAvailable ? 'Read-only. Disconnect and reconnect with event creation permission to enable proposals.' : 'Read-only mode.'}</Text>
      <Text>Reminders are delivered by Google Calendar; enable its event notifications on your device.</Text>
      <Text style={styles.heading}>Upcoming seven days</Text>
      {!items.length && !busy && !error && <Text>No events in this page.</Text>}
      {items.map(event => <View key={event.id} style={styles.card}>
        <Text style={styles.heading}>{event.title || '(No title)'}</Text>
        <Text>{event.allDay ? event.start + ' – ' + event.end + ' (all-day, end exclusive)' : new Date(event.start).toLocaleString() + ' – ' + new Date(event.end).toLocaleString()}</Text>
      </View>)}
      {next && <Button title="Load more events" disabled={busy} onPress={() => void action(() => load(true))} />}
    </>}
    {status && !status.configured && <Button tone="danger" title="Remove stored Calendar connection" disabled={busy} onPress={disconnect} />}
  </ScrollView>;
}
const styles = StyleSheet.create({ content: { padding: 16, gap: 12 }, heading: { fontSize: 20, lineHeight: 28, fontWeight: '700', color: palette.ink },
  input: { borderWidth: 1, borderColor: palette.border, borderRadius: 6, padding: 12 }, card: { backgroundColor: palette.surface, padding: 12, borderWidth: 1, borderColor: palette.border, borderRadius: 12, gap: 8 } });
