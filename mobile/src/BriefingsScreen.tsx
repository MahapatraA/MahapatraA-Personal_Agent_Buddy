import React, { useCallback, useRef, useState } from 'react';
import { Alert, AppState, Modal, StyleSheet, View } from 'react-native';
import { Button, Switch, Text, TextInput, PageScroll as ScrollView, Notice, Busy } from './ui';
import { palette } from './ux';
import { useFocusEffect } from '@react-navigation/native';
import { deviceTimezone, validScheduleTimezone, wallTimeLabel, nextRunLabel } from './schedule-display';
import { voice } from './native-voice';
import { briefingNarration, briefingTopic } from './briefing-voice';
import { ApiError, type BuddyApi, type Briefing, type BriefingSettings } from './api';

export default function BriefingsScreen({ api, invite, openChat }: { api: BuddyApi; invite?: string; openChat: (question: string) => Promise<void> }) {
  const [settings, setSettings] = useState<BriefingSettings>({ enabled: false, time: '08:00', times: ['08:00'], voiceCall: false, timezone: deviceTimezone(), push: false, includeGmail: true, includeGmailDigest: false, includeCalendar: false, includeJobs: false });
  const [available, setAvailable] = useState(false);
  const [nextRun, setNextRun] = useState<string | null>(null);
  const [savedTimezone, setSavedTimezone] = useState(deviceTimezone());
  const [items, setItems] = useState<Briefing[]>([]);
  const [loaded, setLoaded] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const lock = useRef(false), focused = useRef(false), consumedInvite = useRef<string | undefined>(undefined), generation = useRef(0);
  const [invitation, setInvitation] = useState<Briefing | null>(null);
  const [talking, setTalking] = useState<Briefing | null>(null);
  const [question, setQuestion] = useState('');
  const [voiceState, setVoiceState] = useState(voice.snapshot());
  const times = settings.times ?? [settings.time];
  const validTimes = times.length >= 1 && times.length <= 6 && new Set(times).size === times.length && times.every(t => /^([01]\d|2[0-3]):[0-5]\d$/.test(t));
  const stopVoice = () => { generation.current++; setInvitation(null); setTalking(null); setQuestion(''); void voice.cancel(); };
  const refresh = async () => {
    const stamp = generation.current;
    const [config, history] = await Promise.all([api.briefingSettings(), api.listBriefings()]);
    const { available, nextRunAt, ...values } = config;
    setAvailable(available); setNextRun(nextRunAt); setSavedTimezone(values.timezone); setSettings(!values.enabled && values.timezone === 'UTC' ? { ...values, timezone: deviceTimezone() } : values); setItems(history.items); setLoaded(true);
    if (invite && invite !== consumedInvite.current && focused.current && stamp === generation.current && AppState.currentState === 'active') {
      consumedInvite.current = invite;
      const latest = history.items[0];
      if (values.enabled && values.push && values.voiceCall && latest && Math.abs(Date.now() - Date.parse(latest.generatedAt)) < 300000) setInvitation(latest);
    }
  };
  const action = async (work: () => Promise<void>) => {
    if (lock.current) return;
    lock.current = true; setBusy(true); setError('');
    try { await work(); } catch (e) { setError(e instanceof ApiError ? e.message : 'Unable to load briefing.'); }
    finally { lock.current = false; setBusy(false); }
  };
  useFocusEffect(useCallback(() => {
    focused.current = true; generation.current++;
    const unsubscribe = voice.subscribe(setVoiceState);
    const state = AppState.addEventListener('change', next => {
      if (next === 'background' || (next !== 'active' && voice.snapshot().phase !== 'permission')) stopVoice();
    });
    void action(refresh);
    return () => { focused.current = false; unsubscribe(); state.remove(); stopVoice(); };
  }, [api, invite]));
  const startVoice = (item: Briefing, interactive = false) => {
    if (!focused.current || AppState.currentState !== 'active' || voice.snapshot().phase !== 'idle') return;
    setInvitation(null); setTalking(item); setQuestion('');
    const stamp = generation.current;
    void voice.speak(briefingNarration(item), 'reply', outcome => {
      if (!interactive || outcome.error || outcome.cancelled || !focused.current || stamp !== generation.current || AppState.currentState !== 'active') return;
      setTimeout(() => { if (focused.current && stamp === generation.current && AppState.currentState === 'active') listenQuestion(item, stamp); }, 500);
    });
  };
  const askVoice = () => {
    if (!talking || !focused.current || voice.snapshot().phase !== 'idle') return;
    listenQuestion(talking, generation.current);
  };
  const listenQuestion = (item: Briefing, stamp: number) => {
    if (voice.snapshot().phase !== 'idle') return;
    void voice.dictate(text => {
      if (!focused.current || stamp !== generation.current || AppState.currentState !== 'active') return;
      const topic = briefingTopic(text);
      if (topic) { setQuestion(''); void voice.speak(briefingNarration(item, topic)); }
      else setQuestion(text);
    });
  };
  const save = () => {
    const persist = () => void action(async () => { await api.configureBriefing({ ...settings, time: [...times].sort()[0]!, times: [...times].sort(), voiceCall: !!settings.voiceCall && settings.push }, settings.enabled, settings.enabled && !!settings.includeGmailDigest); await refresh(); });
    if (!settings.enabled) return persist();
    Alert.alert('Enable daily briefing?', 'Buddy will read and store selected sources at ' + [...times].sort().join(', ') + ' (' + settings.timezone + ') each day: ' + [settings.includeGmail ? (settings.includeGmailDigest ? 'a local digest of up to 25 inbox messages (subjects and short snippets, with up to ten highlights)' : 'up to five Gmail headers') : '', settings.includeCalendar ? 'up to ten upcoming Calendar event titles and times' : '', settings.includeJobs ? 'up to five newly saved jobs from your discovery history' : ''].filter(Boolean).join(' and ') + '. Data is retained for 30 days. No full email bodies, event descriptions or AI provider disclosure. Local digest categories and action cues are keyword estimates. Optional notifications contain no private details. A voice invitation never reads private data aloud until you answer.', [
      { text: 'Cancel', style: 'cancel' }, { text: 'Authorize', onPress: persist }
    ]);
  };
  const erase = () => Alert.alert('Delete briefing history?', 'This also disables future briefings.', [
    { text: 'Cancel', style: 'cancel' }, { text: 'Delete', style: 'destructive', onPress: () => void action(async () => { stopVoice(); await api.clearBriefings(); await refresh(); }) }
  ]);
  return <ScrollView contentContainerStyle={styles.content}>
    <Text style={styles.heading}>Daily briefing</Text>
    <Text>Choose Gmail headers or an optional private inbox digest from the previous 24 hours, Calendar events in the next 24 hours, and recently saved job matches.</Text>
    {!available && <Text>Background jobs are unavailable.</Text>}
    <View style={styles.row}><Text>Enable briefing</Text><Switch accessibilityLabel="Enable daily briefing" value={settings.enabled} disabled={busy || (!available && !settings.enabled)} onValueChange={enabled => setSettings(s => ({ ...s, enabled }))} /></View>
    <View style={styles.row}><Text>Include Gmail</Text><Switch accessibilityLabel="Include Gmail" value={settings.includeGmail} disabled={busy} onValueChange={includeGmail => setSettings(s => ({ ...s, includeGmail, includeGmailDigest: includeGmail && !!s.includeGmailDigest }))} /></View>
    {settings.includeGmail && <>
      <View style={styles.row}><Text>Intelligent Gmail digest (local)</Text><Switch accessibilityLabel="Include local Gmail digest" value={!!settings.includeGmailDigest} disabled={busy} onValueChange={includeGmailDigest => setSettings(s => ({ ...s, includeGmailDigest }))} /></View>
      {settings.includeGmailDigest && <Text>Reviews up to 25 inbox messages, including read and unread mail. Saves category counts and short highlights without sharing email data with an AI provider.</Text>}
    </>}
    <View style={styles.row}><Text>Include Calendar</Text><Switch accessibilityLabel="Include Calendar" value={settings.includeCalendar} disabled={busy} onValueChange={includeCalendar => setSettings(s => ({ ...s, includeCalendar }))} /></View>
    <View style={styles.row}><Text>Include recently saved jobs</Text><Switch accessibilityLabel="Include saved jobs" value={!!settings.includeJobs} disabled={busy} onValueChange={includeJobs => setSettings(s => ({ ...s, includeJobs }))} /></View>
    {settings.includeJobs && <Text>Up to five matches saved in the previous 24 hours. Does not run a new search or verify that jobs remain open.</Text>}
    <Text style={styles.heading}>Daily times</Text>
    <Text>Choose up to six times, using the clock on your phone (24-hour entry).</Text>
    {times.map((time, i) => <View key={i} style={styles.row}>
      <TextInput style={[styles.input, { flex: 1 }]} accessibilityLabel={'Briefing time ' + (i + 1)} value={time} maxLength={5} editable={!busy} onChangeText={value => setSettings(s => ({ ...s, times: times.map((t, n) => n === i ? value : t) }))} />
      <Text>{wallTimeLabel(time)}</Text>
      {times.length > 1 && <Button title="Remove" disabled={busy} onPress={() => setSettings(s => ({ ...s, times: times.filter((_, n) => n !== i) }))} />}
    </View>)}
    {times.length < 6 && <Button title="Add briefing time" disabled={busy} onPress={() => setSettings(s => ({ ...s, times: [...times, ['08:00','12:00','18:00','21:00','06:00','15:00'].find(t => !times.includes(t)) ?? '09:00'] }))} />}
    {!validTimes && <Text>Enter distinct valid times.</Text>}
    <Text>Time zone for these times</Text>
    <TextInput style={styles.input} accessibilityLabel="Time zone" value={settings.timezone} autoCapitalize="none" editable={!busy} onChangeText={timezone => setSettings(s => ({ ...s, timezone }))} />
    <Button title={'Use device time zone (' + deviceTimezone() + ')'} disabled={busy} onPress={() => setSettings(s => ({ ...s, timezone: deviceTimezone() }))} />
    {!validScheduleTimezone(settings.timezone) && <Notice text="Choose a valid time zone." />}
    <View style={styles.row}><Text>Generic push notification</Text><Switch accessibilityLabel="Briefing push notifications" value={settings.push} disabled={busy} onValueChange={push => setSettings(s => ({ ...s, push, voiceCall: push && !!s.voiceCall }))} /></View>
    {settings.push && <View style={styles.row}><Text>Ringing voice briefing invitation</Text><Switch accessibilityLabel="Voice briefing invitation" value={!!settings.voiceCall} disabled={busy} onValueChange={voiceCall => setSettings(s => ({ ...s, voiceCall }))} /></View>}
    {settings.voiceCall && <Text>A sound-enabled alert invites you to answer inside Buddy. Android may silence alerts. No telephone call or automatic lock-screen audio.</Text>}
    <Button tone="primary" title="Save settings"  disabled={busy || !loaded || !validTimes || !validScheduleTimezone(settings.timezone) || (settings.enabled && (!available || (!settings.includeGmail && !settings.includeCalendar && !settings.includeJobs)))} onPress={save} />
    {nextRun && <Text>Saved next run: {nextRunLabel(nextRun, savedTimezone)}</Text>}
    <Busy visible={busy} /><Notice text={error} />
    <Button title="Refresh" disabled={busy} onPress={() => void action(refresh)} />
    <Button tone="danger" title="Delete history and disable" disabled={busy} onPress={erase} />
    <Modal visible={!!invitation} transparent animationType="fade" onRequestClose={() => setInvitation(null)}>
      <View style={styles.overlay}><View style={styles.call}>
        <Text style={styles.heading}>Buddy is ready</Text>
        <Text>Your voice briefing</Text>
        <Button tone="primary" title="Answer and listen" disabled={voiceState.phase !== 'idle'} onPress={() => { if (invitation) startVoice(invitation); }} />
        <Button title="Answer and talk" disabled={voiceState.phase !== 'idle'} onPress={() => { if (invitation) startVoice(invitation, true); }} />
        <Text>Answer and talk reads the briefing, then listens once for your follow-up. Other commands can be reviewed in chat.</Text>
        <Button tone="danger" title="Dismiss"  onPress={() => setInvitation(null)} />
      </View></View>
    </Modal>
    {talking && <Modal visible animationType="fade" onRequestClose={stopVoice}><ScrollView contentContainerStyle={[styles.content, { flexGrow: 1, justifyContent: 'center' }]}><View style={styles.card}>
      <Text style={styles.heading}>Voice briefing · {voiceState.phase === 'speaking' ? 'Speaking' : voiceState.phase === 'listening' ? 'Listening' : 'Ready'}</Text>
      <Notice text={voiceState.error} />
      <Text>Ask “repeat”, “read my emails”, “what is my schedule” or “read my jobs”. Other questions can be reviewed in chat.</Text>
      {voiceState.phase === 'idle' ? <>
        <Button title="Repeat briefing" onPress={() => startVoice(talking)} />
        <Button title="Ask a voice question" onPress={askVoice} />
        <TextInput accessibilityLabel="Follow-up question" placeholder="Or type a follow-up question" value={question} maxLength={4000} onChangeText={setQuestion} />
        <Button title="Ask Buddy" disabled={!question.trim() || busy} onPress={() => {
          const topic = briefingTopic(question);
          if (topic) { setQuestion(''); void voice.speak(briefingNarration(talking, topic)); }
          else { const draft = question.trim(); stopVoice(); void action(() => openChat(draft)); }
        }} />
      </> : <>
        {voiceState.phase === 'listening' && <Button title="Finish question" onPress={() => voice.stopDictation()} />}
        <Button title="Stop voice" onPress={() => void voice.cancel()} />
      </>}
      <Button tone="danger" title="End briefing" onPress={stopVoice} />
    </View></ScrollView></Modal>}
    <Text style={styles.heading}>History</Text>
    {loaded && !busy && !error && !items.length && <Text>No briefings yet.</Text>}
    {items.map(item => <View key={item.localDate + ':' + (item.slot ?? 'legacy')} style={styles.card}>
      <Text style={styles.heading}>{item.localDate}{item.slot && item.slot !== 'legacy' ? ' · ' + item.slot : ''}</Text>
      <Button title="Listen to briefing" disabled={voiceState.phase !== 'idle' || busy} onPress={() => startVoice(item)} />
      {item.sourceStatus === 'not_requested' ? null : item.sourceStatus === 'unavailable' ? <Text>Gmail unavailable for this briefing.</Text> : item.gmailDigest ? <View>
        <Text style={styles.subject}>Inbox digest · {item.gmailDigest.scanned} reviewed</Text>
        <Text>{Object.entries(item.gmailDigest.counts).filter(([, count]) => count > 0).map(([category, count]) => category + ': ' + count).join(' · ') || 'No messages returned.'}</Text>
        {!item.gmailDigest.complete && <Text>Partial scan; more messages may exist or a page was unavailable.</Text>}
        {item.gmailDigest.highlights.map((highlight, index) => <View key={index} style={{ marginTop: 8 }}>
          <Text selectable style={styles.subject}>{highlight.actionCue ? 'Possible action: ' : ''}{highlight.subject}</Text>
          {!!highlight.excerpt && <Text selectable>{highlight.excerpt}</Text>}
        </View>)}
        {item.gmailDigest.scanned > item.gmailDigest.highlights.length && <Text>Showing {item.gmailDigest.highlights.length} highlights.</Text>}
        <Text>Local keyword estimates. Check original emails before acting.</Text>
      </View> : !item.emails.length ? <Text>No matching emails.</Text> : item.emails.map(mail => <View key={mail.id}>
        <Text style={styles.subject}>{mail.subject || '(No subject)'}</Text><Text>{mail.from}</Text><Text>{mail.date}</Text>
      </View>)}
      {item.truncated && !item.gmailDigest && <Text>More matching emails may be available in Gmail.</Text>}
      {item.calendarStatus !== 'not_requested' && <Text style={styles.heading}>Calendar</Text>}
      {item.calendarStatus === 'unavailable' ? <Text>Calendar unavailable for this briefing.</Text> : item.calendarStatus === 'available' && (!item.events.length ? <Text>No upcoming events in this window.</Text> : item.events.map(event => <View key={event.id}>
        <Text style={styles.subject}>{event.title || '(No title)'}</Text>
        <Text>{event.allDay ? event.start + ' – ' + event.end + ' (all-day, end exclusive)' : new Date(event.start).toLocaleString() + ' – ' + new Date(event.end).toLocaleString()}</Text>
      </View>))}
      {item.jobsStatus === 'available' && <View><Text style={styles.heading}>Recently saved jobs</Text>
        {!item.jobs?.length ? <Text>No newly saved matches in this window.</Text> : item.jobs.map((job, i) => <Text key={i}>{job.title} · {job.company} · {job.location}</Text>)}
        <Text>Listings are saved observations, not verified as still open.{item.jobsTruncated ? ' More matches may be in Job discovery.' : ''}</Text></View>}
      {item.jobsStatus === 'unavailable' && <Text>Saved jobs unavailable for this briefing.</Text>}
      {item.calendarTruncated && <Text>More events may be available in Calendar.</Text>}
    </View>)}
  </ScrollView>;
}
const styles = StyleSheet.create({ content: { padding: 16, gap: 12 }, row: { flexDirection: 'row', flexWrap: 'wrap', gap: 8, alignItems: 'center', justifyContent: 'space-between' }, heading: { fontSize: 20, lineHeight: 28, fontWeight: '700', color: palette.ink }, input: { borderWidth: 1, borderColor: palette.border, padding: 10, borderRadius: 6 }, card: { backgroundColor: palette.surface, padding: 12, borderWidth: 1, borderColor: palette.border, borderRadius: 12, gap: 8 }, subject: { fontWeight: '600' }, overlay: { flex: 1, backgroundColor: '#0009', justifyContent: 'center', padding: 24 }, call: { backgroundColor: palette.surface, borderRadius: 24, padding: 24, gap: 20 } });
