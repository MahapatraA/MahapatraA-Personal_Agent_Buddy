import React, { useCallback, useRef, useState } from 'react';
import { Alert, Linking, StyleSheet, View, AppState } from 'react-native';
import { Button, Text, TextInput, PageScroll as ScrollView, Notice, Busy } from './ui';
import { palette } from './ux';
import { useFocusEffect } from '@react-navigation/native';
import { ApiError, type BuddyApi, type CalendarStatus, type CalendarEvent, type CalendarPreview } from './api';

import * as Crypto from 'expo-crypto';
import { deviceTimezone, validScheduleTimezone, wallTimeLabel } from './schedule-display';
import { standaloneAlarmTime } from './event-alarm-policy';
import { briefingAlarm } from './briefing-alarm';
import { alarmTimes, eventAlarm, type EventAlarmStatus } from './event-alarm';

function localDay(offset = 0) {
  const d = new Date(); d.setDate(d.getDate() + offset);
  return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
}
const formatEvent = (iso: string, timezone: string) => new Date(iso).toLocaleString(undefined, { timeZone: timezone });
export default function CalendarScreen({ api, owner, isCurrentOwner }: { api: BuddyApi; owner: string; isCurrentOwner: () => boolean }) {
  const [status, setStatus] = useState<CalendarStatus | null>(null);
  const [proof, setProof] = useState('');
  const [connection, setConnection] = useState<string|undefined>();
  const [days,setDays] = useState<number[]>([]);
  const [items, setItems] = useState<CalendarEvent[]>([]);
  const [window, setWindow] = useState<{ from: string; to: string } | null>(null);
  const [next, setNext] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [alarms, setAlarms] = useState<EventAlarmStatus | null>(null);
  const [notice, setNotice] = useState('');
  const [title, setTitle] = useState('');
  const [date, setDate] = useState(localDay(1));
  const [time, setTime] = useState('10:00');
  const [zone, setZone] = useState(deviceTimezone);
  const [duration, setDuration] = useState('30');
  const [alarmTitle, setAlarmTitle] = useState('');
  const [alarmDate, setAlarmDate] = useState(localDay(1));
  const [alarmClock, setAlarmClock] = useState('08:00');
  const [minutes, setMinutes] = useState('15');
  const [existingMinutes, setExistingMinutes] = useState('15');
  const [preview, setPreview] = useState<{ event: CalendarPreview; requestId: string } | null>(null);
  const [creating, setCreating] = useState(false);
  const lock = useRef(false);
  const focused = useRef(false);
  const queued = useRef(false);
  const refreshLatest = useRef<() => void>(() => {});
  const clearEvents = () => { setItems([]); setConnection(undefined); setNext(null); setWindow(null); setPreview(null); };
  const action = async (work: () => Promise<void>) => {
    if (lock.current) return;
    lock.current = true; setBusy(true); setError('');
    try { await work(); } catch (e) {
      if (e instanceof ApiError && [401, 409, 503].includes(e.status)) clearEvents();
      setError(e instanceof ApiError && e.status === 409 ? 'Calendar access or the request could not be confirmed. Refresh, review Google Calendar, and reconnect if needed.' : e instanceof Error ? e.message : 'Unable to manage Calendar.');
    }
    finally {
      lock.current = false; setBusy(false);
      if (queued.current && focused.current && AppState.currentState === 'active' && isCurrentOwner()) { queued.current = false; refreshLatest.current(); }
    }
  };
  const load = async (more = false) => {
    const current = more && window ? window : { from: new Date().toISOString(), to: new Date(Date.now() + 7 * 86400000).toISOString() };
    const page = await api.calendarEvents(current.from, current.to, more ? next ?? undefined : undefined);
    if (!isCurrentOwner()) return;
    if (more && connection !== page.connectionId) { clearEvents(); throw Error('Calendar connection changed. Refresh before continuing.'); }
    setConnection(page.connectionId); setWindow(current); setNext(page.nextPageToken);
    setItems(old => more ? [...old, ...page.items.filter(item => !old.some(o => o.id === item.id))] : page.items);
  };
  const refresh = async () => {
    setStatus(null); clearEvents();
    const reconciliation=await eventAlarm.refreshCalendar(owner,(id,ids)=>api.calendarAlarmStatus(id,ids),
      ()=>isCurrentOwner() && focused.current && AppState.currentState==='active').catch(()=>null);
    if(reconciliation?.unavailable) setNotice('Some Calendar alarms could not be checked. Their last authorized schedule is unchanged.');
    else if(reconciliation?.changed) setNotice('Calendar alarms reconciled.');
    await eventAlarm.renewBackgroundWatch(owner,api,()=>isCurrentOwner() && focused.current && AppState.currentState==='active').catch(()=>undefined);
    setAlarms(await eventAlarm.status(owner).catch(() => null));
    const value = await api.calendarStatus(); setStatus(value);
    if (value.configured && value.connected) await load();
  };
  refreshLatest.current = () => { if (!isCurrentOwner()) return; if (lock.current) queued.current = true; else void action(refresh); };
  useFocusEffect(useCallback(() => {
    focused.current = true; refreshLatest.current();
    const sub = AppState.addEventListener('change', state => {
      if (state === 'active' && focused.current) refreshLatest.current();
    });
    return () => { focused.current = false; queued.current = false; sub.remove(); };
  }, [api, owner]));
  const disconnect = () => Alert.alert('Disconnect Calendar?', 'This removes the stored Calendar token, cancels Buddy Calendar alarms on this device (standalone reminders stay scheduled) and disables Calendar in future briefings. Existing briefing history can be deleted separately.', [
    { text: 'Cancel', style: 'cancel' }, { text: 'Disconnect', style: 'destructive', onPress: () => void action(async () => {
      if (!isCurrentOwner() || !focused.current || AppState.currentState !== 'active') return;
      const finish = briefingAlarm.beginUpdate();
      let result;
      try { result = await api.calendarDisconnect(); setStatus(null); clearEvents(); setProof(''); }
      finally { finish(); }
      const cleared = await eventAlarm.clearCalendar(owner).then(() => true, () => false);
      const alarmSynced = await briefingAlarm.refreshFromServer(owner, () => api.briefingSettings(), isCurrentOwner).then(() => true, () => false);
      await refresh();
      const warnings = [!cleared && 'Calendar disconnected. Local alarm removal could not be confirmed; check Buddy alarm settings.', !alarmSynced && 'Could not refresh device briefing alarms. Open Daily briefing and refresh when online.'].filter(Boolean);
      if (warnings.length) setNotice(warnings.join(' '));
      if (!result.revoked) setError('Disconnected locally. Revoke access in Google Account settings.');
    }) }
  ]);
  const canAlarm = !!alarms?.supported && alarms.exact && alarms.notifications;
  const prepare = () => void action(async () => {
    setNotice(''); setPreview(null);
    if (!validScheduleTimezone(zone) || !/^\d+$/.test(duration) || !/^\d+$/.test(minutes)) throw Error('Enter a valid time zone, duration and reminder minutes.');
    const event = await api.calendarPreview({ title: title.trim(), date, time, timezone: zone, durationMinutes: Number(duration), reminderMinutes: Number(minutes) });
    setPreview({ event, requestId: Crypto.randomUUID() });
  });
  const create = (withAlarm: boolean, follow=false) => {
    if (!preview || creating) return;
    const { event, requestId } = preview;
    Alert.alert('Confirm Calendar event', event.title + '\n' + formatEvent(event.start, event.timezone) + ' (' + event.timezone + ')\nReminder: ' + event.reminderMinutes + ' minutes before.' +
      (withAlarm ? '\nAlso ring a local Buddy alarm on this phone.' + (follow ? ' Follow this event’s start time and cancellation when Buddy refreshes Calendar.' : ' Fixed time; edits will not change it.') : '\nGoogle Calendar notification only.'), [
      { text: 'Cancel', style: 'cancel' },
      { text: 'Create', onPress: () => void action(async () => {
        if (!isCurrentOwner() || AppState.currentState !== 'active') return;
        setCreating(true); setNotice(''); setPreview(null);
        try {
          let result;
          try { result = await api.calendarCreate(requestId, event); }
          catch { setError('Calendar creation was not confirmed. Check Google Calendar before creating another event.'); return; }
          if (!isCurrentOwner()) return;
          setTitle(''); setNotice('Calendar event created with Google reminder.');
          if (withAlarm) {
            try { setAlarms(await eventAlarm.add(owner, result.id, event.start, event.reminderMinutes, follow ? event.connectionId : undefined)); setNotice('Calendar event created and Buddy alarm scheduled.'); }
            catch { setError('Calendar event created, but Buddy alarm could not be scheduled. Set it from the event list after checking Android permissions.'); }
          }
          await refresh();
        } finally { setCreating(false); }
      }) }
    ]);
  };
  const addExisting = (event: CalendarEvent) => {
    let at: number;
    try {
      if (!/^\d+$/.test(existingMinutes)) throw Error('Enter whole reminder minutes.');
      at = alarmTimes(event.start, Number(existingMinutes)).at;
    } catch (e) { setError(e instanceof Error ? e.message : 'Invalid alarm time.'); return; }
    const bound=connection;
    const setAlarm=(follow:boolean)=>void action(async()=>{
      if(!isCurrentOwner() || !focused.current || AppState.currentState!=='active') return;
      setAlarms(await eventAlarm.add(owner,event.id,event.start,Number(existingMinutes),follow?bound:undefined));
      if(follow)await eventAlarm.renewBackgroundWatch(owner,api,()=>isCurrentOwner() && focused.current && AppState.currentState==='active').catch(()=>undefined);
      setAlarms(await eventAlarm.status(owner));setNotice('Buddy alarm scheduled.');
    });
    Alert.alert('Set Buddy alarm?', event.title + '\nRing at ' + new Date(at).toLocaleString() +
      '\nThis replaces any existing Buddy alarm for this event on this phone. Google Calendar is not changed. Following checks when Buddy is open and online, and optionally in the background.',[
      {text:'Cancel',style:'cancel'},
      {text:'Fixed time',onPress:()=>setAlarm(false)},
      ...(bound && alarms?.followingSupported?[{text:'Follow Calendar',onPress:()=>setAlarm(true)}]:[])
    ]);
  };
  return <ScrollView contentContainerStyle={styles.content}>
    <Text style={styles.heading}>Google Calendar</Text>
    <Text>Primary calendar access. With optional write permission, create an event manually or approve a voice/chat proposal. A separate Buddy alarm is optional. No invitations, Google event editing or deletion.</Text>
    <Busy visible={busy} /><Notice text={error} /><Notice text={notice} success />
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
      <Text>Google Calendar reminders remain available separately from Buddy device alarms.</Text>
      {status.writeAccess && <>
        <Text style={styles.heading}>Create an event</Text>
        <TextInput style={styles.input} accessibilityLabel="Event title" placeholder="Interview, online assessment…" value={title} maxLength={120} onChangeText={v => { setTitle(v); setPreview(null); }} />
        <Text>Date (YYYY-MM-DD)</Text>
        <View style={{ flexDirection: 'row', gap: 8 }}><Button title="Today" onPress={() => { setDate(localDay()); setPreview(null); }} /><Button title="Tomorrow" onPress={() => { setDate(localDay(1)); setPreview(null); }} /></View>
        <TextInput style={styles.input} accessibilityLabel="Event date" value={date} maxLength={10} onChangeText={v => { setDate(v); setPreview(null); }} />
        <Text>Start time · {wallTimeLabel(time)}</Text>
        <TextInput style={styles.input} accessibilityLabel="Start time (24-hour HH:MM)" value={time} maxLength={5} onChangeText={v => { setTime(v); setPreview(null); }} />
        <Text>Time zone</Text>
        <Button title={'Use device time zone (' + deviceTimezone() + ')'} onPress={() => { setZone(deviceTimezone()); setPreview(null); }} />
        <TextInput style={styles.input} accessibilityLabel="Time zone" autoCapitalize="none" autoCorrect={false} value={zone} onChangeText={v => { setZone(v); setPreview(null); }} />
        <Text>Duration (minutes)</Text>
        <TextInput style={styles.input} accessibilityLabel="Duration minutes" keyboardType="number-pad" value={duration} maxLength={3} onChangeText={v => { setDuration(v); setPreview(null); }} />
        <Text>Remind me this many minutes before</Text>
        <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>{['5', '15', '30', '60'].map(v => <Button key={v} title={v + ' min'} tone={minutes === v ? 'primary' : undefined} onPress={() => { setMinutes(v); setPreview(null); }} />)}</View>
        <TextInput style={styles.input} accessibilityLabel="Reminder minutes before" keyboardType="number-pad" value={minutes} maxLength={5} onChangeText={v => { setMinutes(v); setPreview(null); }} />
        <Button title="Review event" tone="primary" disabled={busy || !title.trim()} onPress={prepare} />
        {preview && <View style={styles.card}>
          <Text style={styles.heading}>{preview.event.title}</Text>
          <Text>{formatEvent(preview.event.start, preview.event.timezone)} – {formatEvent(preview.event.end, preview.event.timezone)}</Text>
          <Text>{preview.event.timezone} · Reminder {preview.event.reminderMinutes} min before</Text>
          <Button tone="primary" title="Create event + ring fixed Buddy alarm" disabled={busy || !canAlarm} onPress={() => create(true)} />
          {alarms?.followingSupported && <Button title="Create event + follow Calendar changes" disabled={busy || !canAlarm} onPress={() => create(true,true)} />}
          <Button title="Create event (Google reminder only)" disabled={busy} onPress={() => create(false)} />
          {!canAlarm && <Text>Enable Buddy alarm permissions below to ring on this phone.</Text>}
        </View>}
      </>}
      <Text style={styles.heading}>Upcoming seven days</Text>
      {!items.length && !busy && !error && <Text>No events in this page.</Text>}
      {canAlarm && <><Text>Reminder minutes before an existing event</Text><TextInput style={styles.input} accessibilityLabel="Existing event alarm minutes before" keyboardType="number-pad" maxLength={5} value={existingMinutes} onChangeText={setExistingMinutes} /></>}
      {items.map(event => <View key={event.id} style={styles.card}>
        <Text style={styles.heading}>{event.title || '(No title)'}</Text>
        <Text>{event.allDay ? event.start + ' – ' + event.end + ' (all-day, end exclusive)' : new Date(event.start).toLocaleString() + ' – ' + new Date(event.end).toLocaleString()}</Text>
        {!event.allDay && canAlarm && <Button title="Set Buddy alarm" disabled={busy} onPress={() => addExisting(event)} />}
      </View>)}
      {next && <Button title="Load more events" disabled={busy} onPress={() => void action(() => load(true))} />}
    </>}
      <Text style={styles.heading}>Buddy device alarms</Text>
      <Text>Standalone reminders do not require a connected Calendar or Firebase. Optional, local ringing even when offline. Android controls sound, exact timing and full-screen access. Snooze for 5 minutes if still before the event. Choose Follow Calendar to reconcile rescheduling and cancellation when Buddy is open, unlocked and online. Fixed alarms do not follow edits.</Text>
      {alarms?.backgroundWatch && <View style={styles.card}>
        <Text style={styles.heading}>Background Calendar alarm checks</Text>
        <Text>{alarms.backgroundWatch.enabled?(alarms.backgroundWatch.scheduled?'Enabled (best effort)':'Consent saved; background grant unavailable or expired'):'Off'}. Only explicitly followed alarms are checked; no event titles or Calendar writes. Android may defer network jobs.</Text>
        {!!alarms.backgroundWatch.lastCheckedAt && <Text>Last successful lookup: {new Date(alarms.backgroundWatch.lastCheckedAt).toLocaleString()}</Text>}
        {!!alarms.backgroundWatch.expiresAt && <Text>Background grant valid until {new Date(alarms.backgroundWatch.expiresAt).toLocaleString()}; opening Buddy renews it when needed.</Text>}
        <Button title={alarms.backgroundWatch.enabled?'Disable background checks':'Enable background checks'} disabled={busy || !alarms.backgroundWatch.enabled && !alarms.items.some(a=>!!a.connectionId)}
          onPress={()=>Alert.alert(alarms.backgroundWatch!.enabled?'Disable background checks?':'Allow background Calendar alarm checks?',
          alarms.backgroundWatch!.enabled?'Future background checks stop; existing alarms and foreground refresh remain.':'For current and future explicitly followed events on this account, allow Android to check minimal event status and time periodically using a short-lived read-only grant, even when the app is closed or the phone is locked after first unlock. Timing is not guaranteed. Disable any time.',[
            {text:'Cancel',style:'cancel'},{text:'Confirm',onPress:()=>void action(async()=>{
              if(!isCurrentOwner() || !focused.current || AppState.currentState!=='active')return;
              await eventAlarm.setBackgroundWatch(owner,!alarms.backgroundWatch!.enabled);
              await eventAlarm.renewBackgroundWatch(owner,api,()=>isCurrentOwner() && focused.current && AppState.currentState==='active').catch(()=>undefined);
              setAlarms(await eventAlarm.status(owner));
            })}
          ])}/>
      </View>}
      {alarms?.supported ? <>
        <Text>Exact alarms: {alarms.exact ? 'Allowed' : 'Not allowed'} · Notifications: {alarms.notifications ? 'Allowed' : 'Blocked'}</Text>
        <Text>Sound: {alarms.audible ? 'Configured' : 'Silent'} · Full screen: {alarms.fullscreen ? 'Allowed' : 'Optional, not allowed'}</Text>
        <Button title="Manage exact alarm permission" onPress={() => void action(() => eventAlarm.permission('exact'))} />
        <Button title="Manage alarm notification settings" onPress={() => void action(() => eventAlarm.permission('notifications'))} />
        <Button title="Manage full-screen alarm access" onPress={() => void action(() => eventAlarm.permission('fullscreen'))} />
        {alarms.standaloneSupported && <>
          <Text style={styles.heading}>New standalone reminder</Text>
          <TextInput style={styles.input} accessibilityLabel="Reminder title" placeholder="What should Buddy remind you about?" value={alarmTitle} maxLength={100} onChangeText={setAlarmTitle} />
          <Text>Date and time on this phone ({deviceTimezone()})</Text>
          <View style={{ flexDirection: 'row', gap: 8 }}><Button title="Today" onPress={() => setAlarmDate(localDay())} /><Button title="Tomorrow" onPress={() => setAlarmDate(localDay(1))} /></View>
          <TextInput style={styles.input} accessibilityLabel="Reminder date" value={alarmDate} maxLength={10} onChangeText={setAlarmDate} />
          <TextInput style={styles.input} accessibilityLabel="Reminder time (24 hour HH:MM)" value={alarmClock} maxLength={5} onChangeText={setAlarmClock} />
          {alarms.recurringSupported && <>
            <Text>Repeat on selected weekdays (none = once). The confirmed time zone stays fixed when traveling.</Text>
            <View style={{flexDirection:'row',flexWrap:'wrap',gap:6}}>{['Mon','Tue','Wed','Thu','Fri','Sat','Sun'].map((day,i)=><Button key={day} title={day} tone={days.includes(i+1)?'primary':undefined} onPress={()=>setDays(old=>old.includes(i+1)?old.filter(v=>v!==i+1):[...old,i+1].sort())}/>)}</View>
            <Button title="Every day" onPress={()=>setDays([1,2,3,4,5,6,7])}/><Button title="Once" onPress={()=>setDays([])}/>
          </>}
          <Button title="Review standalone reminder" tone="primary" disabled={busy || !canAlarm || !alarms.audible || !alarmTitle.trim()} onPress={() => {
            setError(''); setNotice('');
            const label = alarmTitle.trim();
            const zone = deviceTimezone();
            try {
              const at = standaloneAlarmTime(alarmDate, alarmClock);
              const rule=days.length?{zone,time:alarmClock,days:[...days]}:undefined;
              if(rule && !rule.days.includes((new Date(at).getDay()+6)%7+1)) throw Error('The first date must be on a selected weekday.');
              const id = Crypto.randomUUID();
              Alert.alert('Set this Buddy alarm?', label + '\n' + new Date(at).toLocaleString() + ' (' + zone + ')' + (rule ? '\nRepeats on ' + rule.days.map(d=>['Mon','Tue','Wed','Thu','Fri','Sat','Sun'][d-1]).join(', ') + ' in this time zone until cancelled.' : '\nOne time only.') + '\nNo Calendar event or push job will be created.', [
                { text: 'Cancel', style: 'cancel' },
                { text: 'Set alarm', onPress: () => void action(async () => {
                  if (!focused.current || !isCurrentOwner() || AppState.currentState !== 'active' || deviceTimezone() !== zone) return;
                  setAlarms(await eventAlarm.addStandalone(owner, id, label, at,rule));
                  setAlarmTitle(''); setNotice('Standalone alarm registered with Android. Sound and delivery depend on device settings.');
                }) }
              ]);
            } catch (e) { setError(e instanceof Error ? e.message : 'Invalid reminder time.'); }
          }} />
          <Text>Reminder labels are kept in private app storage. Lock-screen alarms show no label.</Text>
        </>}
        <Button title="Test local alarm in 30 seconds" disabled={busy || !canAlarm} onPress={() => Alert.alert('Test Buddy alarm?', 'A generic alarm will ring in 30 seconds. No Google Calendar event is created.', [
          { text: 'Cancel', style: 'cancel' },
          { text: 'Test', onPress: () => void action(async () => {
            if (!isCurrentOwner()) return;
            const at = new Date(Date.now() + 30000).toISOString();
            setAlarms(await eventAlarm.add(owner, 'buddy-test:' + Crypto.randomUUID(), at, 0));
            setNotice('Test alarm registered. Lock your phone to test device delivery.');
          }) }
        ])} />
        {!!alarms.lastOutcomeAt && <Text>Last alarm outcome: {alarms.lastOutcome === 'posted' ? 'Android accepted the alert (sound not verified)' : alarms.lastOutcome === 'registration_failed' ? 'Registration failed — refresh' : alarms.lastOutcome === 'post_failed' ? 'Alert could not be posted' : alarms.lastOutcome === 'missed' ? 'Missed delivery window' : alarms.lastOutcome} · {new Date(alarms.lastOutcomeAt).toLocaleString()}</Text>}
        {alarms.items.length === 0 && <Text>No Buddy alarms scheduled on this device.</Text>}
        {alarms.items.map(alarm => <View key={alarm.id} style={styles.card}>
          <Text style={styles.heading}>{alarm.label || (alarm.eventId.startsWith('buddy-test:') ? 'Local test alarm' : items.find(item => item.id === alarm.eventId)?.title || 'Calendar event reminder')}</Text>
          <Text>{alarm.ringing ? 'Ringing' : !canAlarm ? 'Permission required' : alarm.scheduled === false ? 'Registration pending — reopen Buddy' : alarm.scheduled ? 'Registered with Android' : 'Saved — registration unverified'}: {new Date(alarm.at).toLocaleString()}</Text>
          {!alarm.label && <Text>Event: {new Date(alarm.start).toLocaleString()} · {alarm.connectionId?'Follows Calendar':'Fixed'}</Text>}
          {alarm.recurrence && <Text>Repeats {alarm.recurrence.days.map(d=>['Mon','Tue','Wed','Thu','Fri','Sat','Sun'][d-1]).join(', ')} at {alarm.recurrence.time} ({alarm.recurrence.zone}){alarm.nextAt?' · Next '+new Date(alarm.nextAt).toLocaleString():''}. Cancel removes the series.</Text>}
          <Button tone="danger" title="Cancel Buddy alarm" disabled={busy} onPress={() => void action(async () => { setAlarms(await eventAlarm.cancel(owner, alarm.id)); setNotice('Buddy alarm cancelled; Google Calendar unchanged.'); })} />
        </View>)}
      </> : <Text>Local alarms require the updated Android APK. Google reminders remain available.</Text>}
    {status && !status.configured && <Button tone="danger" title="Remove stored Calendar connection" disabled={busy} onPress={disconnect} />}
  </ScrollView>;
}
const styles = StyleSheet.create({ content: { padding: 16, gap: 12 }, heading: { fontSize: 20, lineHeight: 28, fontWeight: '700', color: palette.ink },
  input: { borderWidth: 1, borderColor: palette.border, borderRadius: 6, padding: 12 }, card: { backgroundColor: palette.surface, padding: 12, borderWidth: 1, borderColor: palette.border, borderRadius: 12, gap: 8 } });
