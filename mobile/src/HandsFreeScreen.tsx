import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Alert, AppState, Linking, PermissionsAndroid, Platform } from 'react-native';
import { useFocusEffect } from '@react-navigation/native';
import { assistantNative, type AssistantStatus, type WakeStatus } from './native-assistant';
import type { BuddyApi, PrivateVoiceScope } from './api';
import { eventAlarm } from './event-alarm';
import { voice, setVoiceLanguage } from './native-voice';
import { supportsDirectVoice } from './wake-handoff';
import { waitForVoiceWindow } from './voice-window';
import { Button, Busy, Notice, PageScroll, Text } from './ui';

export default function HandsFreeScreen({ api, owner, startChat, openChats, resumeKey, resumeUntil, memoryAllowed = false, actionsAllowed = false }: {
  api: BuddyApi;
  memoryAllowed?: boolean;
  actionsAllowed?: boolean;
  resumeKey?: string;
  resumeUntil?: number;
  owner: string;
  startChat: () => Promise<void>; openChats: () => void;
}) {
  const [status, setStatus] = useState<AssistantStatus | null>(null);
  const [wake, setWake] = useState<WakeStatus | null>(null);
  const [language, setLanguage] = useState<'en-IN' | 'en-US' | 'en-GB'>('en-IN');
  const [chargingOnly, setChargingOnly] = useState(false);
  const [minutes, setMinutes] = useState(15);
  const [autoVoice, setAutoVoice] = useState(false);
  const [publicVoice, setPublicVoice] = useState(false);
  const [autoRearm, setAutoRearm] = useState(false);
  const [lockedWeb, setLockedWeb] = useState(false);
  const [lockedCalendar, setLockedCalendar] = useState(false);
  const [lockedReminders, setLockedReminders] = useState(false);
  const [privateScopes, setPrivateScopes] = useState<PrivateVoiceScope[]>([]);
  useEffect(() => { if (!memoryAllowed) setPrivateScopes(old => old.includes("memory") ? old.filter(s => s !== "memory") : old); }, [memoryAllowed]);
  const selectedPrivate = privateScopes.filter(s => (s !== "memory" || memoryAllowed) && (s !== "alarm_edit" || actionsAllowed));
  const memoryConsent=useRef(memoryAllowed);memoryConsent.current=memoryAllowed;
  const actionConsent = useRef(actionsAllowed);
  actionConsent.current = actionsAllowed;
  useEffect(() => {
    if (!actionsAllowed && privateScopes.includes("alarm_edit")) {
      setPrivateScopes(old => old.filter(s => s !== "alarm_edit"));
      void assistantNative.stopWake().catch(() => undefined);
    }
  }, [actionsAllowed, privateScopes]);
  const [lockedCalls, setLockedCalls] = useState(false);
  const [recoverCalls, setRecoverCalls] = useState(false);
  const armed = !!wake && (['starting', 'waiting', 'listening', 'detected'].includes(wake.phase) || wake.phase.startsWith('voice-'));
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState('');
  const focused = useRef(false);
  const focusGeneration = useRef(0);
  const refreshGeneration = useRef(0);
  const appliedRefreshGeneration = useRef(0);
  const locked = useRef(false);
  const resumed = useRef<string | undefined>(undefined);
  const refresh = useCallback(async () => {
    const focus = focusGeneration.current;
    const request = ++refreshGeneration.current;
    const [next, nextWake] = await Promise.all([assistantNative.status(), assistantNative.wakeStatus(owner)]);
    if (focused.current && focus === focusGeneration.current && request > appliedRefreshGeneration.current) {
      appliedRefreshGeneration.current = request; setStatus(next); setWake(nextWake);
    }
  }, [owner]);
  useFocusEffect(useCallback(() => {
    focused.current = true; ++focusGeneration.current;
    void refresh();
    const sub = AppState.addEventListener('change', state => { if (state === 'active') void refresh(); });
    const timer = setInterval(() => { if (AppState.currentState === 'active') void refresh(); }, 1000);
    return () => {
      focused.current = false; ++focusGeneration.current; sub.remove(); clearInterval(timer);
      if (AppState.currentState === 'active') void assistantNative.stopWake().catch(() => undefined);
    };
  }, [refresh]));
  const run = async (action: () => Promise<void>, success?: string) => {
    if (!focused.current || locked.current || AppState.currentState !== 'active') return;
    locked.current = true; setBusy(true); setNotice('');
    try { await action(); if (focused.current && success) setNotice(success); }
    catch { if (focused.current) setNotice('Could not open this option. Use normal chat or device settings.'); }
    finally { locked.current = false; setBusy(false); if (focused.current) void refresh(); }
  };
  // The spoken command is local, and the native continuation is account-bound,
  // one-use and inherits the original deadline. A route param alone cannot arm.
  useEffect(() => {
    if (!resumeKey || !resumeUntil || !Number.isFinite(resumeUntil) || Date.now() >= resumeUntil || resumed.current === resumeKey) return;
    resumed.current = resumeKey;
    let disposed = false;
    let revoked = false;
    const subscription = AppState.addEventListener('change', state => { if (state !== 'active') revoked = true; });
    setBusy(true); setNotice('Rearming Hey Buddy…');
    const current = () => !disposed && !revoked && focused.current && AppState.currentState === 'active' && Date.now() < resumeUntil;
    const timer = setTimeout(() => {
      void (async () => {
        try {
          const ready = await waitForVoiceWindow(current, async () =>
            voice.snapshot().phase === 'idle' && await assistantNative.voiceWindowReady(), undefined, 40);
          if (!ready || !current()) { if (!disposed && focused.current) setNotice('Could not rearm automatically. Arm again manually.'); return; }
          const armed = await assistantNative.resumeWake(owner);
          if (current()) setNotice(armed ? 'Rearming requested. Wait for Listening before locking.' : 'Original authorization expired, charger disconnected, or listening is unavailable. Arm again manually.');
        } catch { if (current()) setNotice('Could not rearm. Use manual controls.'); }
        finally { if (!disposed) { setBusy(false); if (current()) void refresh(); } }
      })();
    }, 100);
    return () => { disposed = true; subscription.remove(); clearTimeout(timer); setBusy(false); };
  }, [resumeKey, resumeUntil, owner, refresh]);
  const arm = () => {
    const focus = focusGeneration.current;
    const memoryVersion=api.consentVersion('memory'),actionsVersion=api.consentVersion('actions');
    const sameFocus = () => focused.current && focus === focusGeneration.current;
    const current = () => sameFocus() && AppState.currentState === 'active' && (!selectedPrivate.includes('alarm_edit') || actionConsent.current) && (!selectedPrivate.includes('memory') || memoryConsent.current && api.consentVersion('memory')===memoryVersion) && (!(selectedPrivate.includes('alarm_edit')||lockedCalendar||lockedReminders) || api.consentVersion('actions')===actionsVersion && api.consentSettled('actions'));
    Alert.alert('Arm Hey Buddy?',
    publicVoice ? `For up to ${minutes} minutes, Buddy listens locally for Hey Buddy. Say Hey Buddy by itself, or followed immediately by one command. It locally recognizes the complete utterance, discards speech without the wake prefix, and routes the command for general questions, even with the phone locked on compatible devices. Anyone nearby can trigger this mode. General questions and follow-up context are sent to your AI provider. Buddy does not retrieve Calendar data for the model or save a chat. Listening for longer periods, especially on battery, can drain power. Android may interrupt an armed session. ${lockedWeb ? "Up to 12 public web searches, including automatically recognized current questions, send your query to the configured search and AI providers. " : ""}${lockedCalendar ? "Calendar permission allows anyone nearby to request and verbally confirm up to three new events in your connected calendar, with local alarms. A voice confirmation is not biometric authentication. Event details can be collected over multiple replies (up to two minutes) and must be confirmed after the exact preview. The event name and times are sent to Buddy and Google Calendar. " : ""} ${lockedReminders ? "Standalone alarm permission allows up to three explicitly confirmed device alarms starting within 30 days, including daily or selected-weekday series on compatible builds that continue until cancelled, without Calendar. Anyone nearby could confirm an alarm; alarm title and time are processed by Buddy. " : ""}${lockedCalls ? "Locked calls permit anyone nearby to request a call to a saved contact and say confirm call. Buddy speaks the contact name and last four digits. Contacts and phone numbers stay on device. This is not voice authentication; normal carrier charges may apply. Wake microphone stops during calls. With Automatically rearm also enabled, it may resume after a verified call ends within the original session; otherwise it stops. " : ""}${autoRearm && recoverCalls ? "Phone-state access allows a verified post-call return to wake listening without enabling outgoing calls. No call audio or call history is collected. " : ""}${selectedPrivate.length ? "Private access separately authorizes these scopes only: " + selectedPrivate.join(", ") + ". Each private conversation requires Android authentication, expires in two minutes or eight turns, and may be overheard. Private reads do not use the public AI provider or approve actions. " + (selectedPrivate.includes("alarm_edit") ? "Recurring alarm edits stay on-device and require an exact spoken preview and confirmation followed by fresh Android authentication for that single change or cancellation. No other private actions are authorized. " : "") : ""}Please do not say private information in public mode. ${autoRearm ? "Say end voice chat to finish and return to wake listening. During a conversation, say stop listening, or tap notification Stop anytime to disarm completely. Each conversation supports up to 12 questions, with up to " + Math.min(120, minutes * 2) + " AI requests across the original session." : "Say end voice chat or tap Stop anytime."} Returning to Buddy, expiry, or unplugging in charging-only mode stops the session. Offline English speech playback and HTTPS are required.` :
    `For up to ${minutes} minutes Buddy listens locally for the exact wake phrase, including while locked if supported. Other speech is discarded. A microphone notification stays visible. Anyone nearby can trigger it. ${wake?.extended ? 'An unanswered alert pauses listening for one minute, then listening resumes within the original time limit. ' : ''}Tap the alert and unlock. ${autoVoice ? 'By arming with direct voice enabled, you consent to automatically begin an offline voice conversation after accepting the alert and unlocking. Final transcripts are sent automatically, messages saved, and replies read aloud; the AI provider and playback engine may use network processing. Memory and action proposals start off. Say “rearm Hey Buddy” to resume listening within the original time limit, or stop anytime. ' : 'Voice chat starts only when you choose it. '}Listening ends when you accept the alert, return to Buddy, stop it, or reach the time limit. No automatic background restart. Listening uses power; charging-only mode stops when unplugged.`,
    [{ text: 'Cancel', style: 'cancel' }, { text: 'Arm listening', onPress: () => { if (!current()) return; void run(async () => {
      if (Platform.OS !== 'android') return;
      const permissions = [PermissionsAndroid.PERMISSIONS.RECORD_AUDIO];
      if (Number(Platform.Version) >= 33) permissions.push(PermissionsAndroid.PERMISSIONS.POST_NOTIFICATIONS as typeof permissions[number]);
      const results = await PermissionsAndroid.requestMultiple(permissions);
      if (!sameFocus()) return;
      if (permissions.some(permission => results[permission] !== PermissionsAndroid.RESULTS.GRANTED)) {
        setNotice('Microphone and visible notifications are required for lock-screen listening. Manual chat remains available.'); return;
      }
      if (publicVoice && lockedCalls) {
        const callPermissions = [PermissionsAndroid.PERMISSIONS.READ_CONTACTS, PermissionsAndroid.PERMISSIONS.CALL_PHONE, PermissionsAndroid.PERMISSIONS.READ_PHONE_STATE];
        const callResults = await PermissionsAndroid.requestMultiple(callPermissions);
        if (!sameFocus()) return;
        if (callPermissions.some(permission => callResults[permission] !== PermissionsAndroid.RESULTS.GRANTED)) {
          setNotice('Contacts, Phone and phone-state permissions are required for locked calls. Turn off locked calls to keep using all other voice features.'); return;
        }
      }
      if (publicVoice && autoRearm && recoverCalls && !lockedCalls) {
        const granted = await PermissionsAndroid.request(PermissionsAndroid.PERMISSIONS.READ_PHONE_STATE);
        if (!sameFocus()) return;
        if (granted !== PermissionsAndroid.RESULTS.GRANTED) { setNotice('Phone-state access is required for post-call recovery. Turn off call recovery to continue.'); return; }
      }
      // Permission activities can resolve before Android restores window focus.
      if (!await waitForVoiceWindow(sameFocus, () => assistantNative.voiceWindowReady()) || !current()) {
        if (current()) setNotice('Return to Buddy and try again while unlocked.'); return;
      }
      let didArm = false;
      if (publicVoice) {
        if (lockedCalendar) {
          const [calendar, alarms] = await Promise.all([api.calendarStatus(), eventAlarm.status(owner)]);
          if (!current()) return;
          if (!calendar.writeAccess) { setNotice('Connect Calendar with event creation permission first, or turn off locked Calendar.'); return; }
          if (!alarms.supported || !alarms.exact || !alarms.notifications || !alarms.audible || alarms.items.length >= 32) {
            setNotice('Enable exact alarms, audible Calendar alarm notifications and free an alarm slot in Calendar, or turn off locked Calendar.'); return;
          }
        }
        let recurringAlarms=false;
        if (lockedReminders) {
          const alarms = await eventAlarm.status(owner);
          if (!current()) return;
          recurringAlarms=alarms.recurringSupported===true;
          if (!alarms.supported || !alarms.exact || !alarms.notifications || !alarms.audible || alarms.items.length >= 32) {
            setNotice('Allow exact alarms and audible alarm notifications, and free an alarm slot, or disable locked standalone alarms.'); return;
          }
        }
        const serverScopes = (lockedWeb ? 1 : 0) | (lockedCalendar ? 2 : 0) | (lockedReminders ? 8 : 0);
        const scopes = serverScopes | (lockedCalls ? 4 : 0) | (autoRearm && recoverCalls ? 16 : 0);
        const timezone = Intl.DateTimeFormat().resolvedOptions().timeZone;
        if ((serverScopes || selectedPrivate.length) && !timezone) { setNotice('Device time zone unavailable. Use normal chat.'); return; }
        const prepared = selectedPrivate.length ? await assistantNative.preparePrivateVoice(owner, selectedPrivate) : null;
        if (selectedPrivate.length && !prepared) { setNotice('Private conversation requires a secure Android device credential or strong biometric. Turn off private reads to arm public voice.'); return; }
        try {
          if (!current()) return;
          const grant = await api.issueLockedVoice(minutes, chargingOnly, autoRearm,
            serverScopes || prepared ? { web: lockedWeb, calendar: lockedCalendar, reminders: lockedReminders, ...(recurringAlarms?{recurringAlarms:true}:{}), timezone } : undefined,
            prepared ? { publicKey: prepared.publicKey, scopes: selectedPrivate } : undefined);
          try {
            if (!current() || !await waitForVoiceWindow(current, () => assistantNative.voiceWindowReady()) || !current()) return;
            didArm = await assistantNative.armPublicVoiceWake(owner, chargingOnly, language, grant, minutes, autoRearm, scopes, prepared?.id);
            if (didArm && !current()) { await assistantNative.stopWake(); didArm = false; }
          } finally { if (!didArm) void api.revokeLockedVoice(grant.token); }
        } finally { if (prepared) await assistantNative.discardPrivateVoice(owner, prepared.id); }
      } else didArm = await assistantNative.armWake(owner, chargingOnly, language, minutes, autoVoice);
      if (!current()) {
        if (didArm) await assistantNative.stopWake();
        return;
      }
      if (!didArm) {
        setNotice('Could not arm. Check offline speech, notifications, alarm / phone permissions (if selected), and charger connection.'); return;
      }
      if (autoVoice && !publicVoice) setVoiceLanguage(language);
      setNotice('Arming requested. Wait for Listening before locking the phone.');
    }); } }]);
  };
  return <PageScroll>
    <Text accessibilityRole="header" style={{ fontSize: 24, fontWeight: '700' }}>Hands-free assistant</Text>
    <Text>Start a voice conversation on an unlocked device, or optionally arm a timed wake-word session.</Text>
    <Button tone="primary" title="New voice chat" disabled={busy} onPress={() => void run(async () => { await assistantNative.stopWake(); await startChat(); })} />
    <Button title="Choose an existing chat" onPress={openChats} disabled={busy} />
    <Text accessibilityRole="header" style={{ fontSize: 19, fontWeight: '700' }}>Locked-screen Hey Buddy</Text>
    {wake?.supported ? <>
      <Text>{armed ? (wake.phase === 'listening' ? 'Listening for Hey Buddy' : wake.phase === 'detected' ? 'Wake detected · waiting for answer' : wake.phase === 'voice-listening' ? 'Listening to your question' : wake.phase === 'voice-call-paused' ? 'Microphone off during phone call' : wake.phase === 'voice-resetting' ? 'Returning to Hey Buddy' : wake.phase === 'voice-speaking' ? 'Buddy speaking' : wake.phase === 'voice-thinking' ? 'Buddy thinking' : 'Starting / waiting for offline recognition') + ' · ' + Math.ceil(wake.remainingSeconds / 60) + ' min remaining' + (wake.autoRearm ? ' · Auto-rearm on' : '') : wake.releasing ? 'Stopping microphone · waiting for native release' : wake.reason || 'Not armed.'}</Text>
      <Text>{wake.engine === 'offline-model' ? 'Wake engine: bundled offline English model' : wake.engine === 'android' ? 'Wake engine: Android on-device recognition' : 'Wake engine: checking'}</Text>
      <Text>{wake.microphone ? 'Microphone allowed' : 'Microphone permission needed'} · {wake.notifications ? 'Alerts allowed' : 'Enable notifications in Android settings'}</Text>
      {!armed && <>
        <Text>Conversation / Android fallback language: {language === 'en-IN' ? 'English (India)' : language === 'en-US' ? 'English (US)' : 'English (UK)'}</Text>
        <Button title="English (India)" disabled={busy || language === 'en-IN'} onPress={() => setLanguage('en-IN')} />
        <Button title="English (US)" disabled={busy || language === 'en-US'} onPress={() => setLanguage('en-US')} />
        <Button title="English (UK)" disabled={busy || language === 'en-GB'} onPress={() => setLanguage('en-GB')} />
        <Text>Power mode</Text>
        <Button title={chargingOnly ? 'Charging only (selected)' : 'Charging only'} disabled={busy || chargingOnly} onPress={() => { setChargingOnly(true); setMinutes(15); }} />
        <Button title={!chargingOnly ? 'On battery or charger (selected)' : 'On battery or charger'} disabled={busy || !chargingOnly} onPress={() => { setChargingOnly(false); setMinutes(15); }} />
        {wake.publicVoiceSupported && <>
          <Button title={publicVoice ? 'Locked public voice: On' : 'Locked public voice: Off'} disabled={busy} onPress={() => { setPublicVoice(value => !value); setAutoVoice(false); setAutoRearm(false); setLockedWeb(false); setLockedCalendar(false); setLockedReminders(false); setLockedCalls(false); setPrivateScopes([]); setMinutes(15); }} />
          <Text>Optional no-touch questions while locked. Personal tools require unlock unless separately enabled below. Anyone nearby can activate this mode.</Text>
        </>}
        {publicVoice && wake.lockedToolsSupported && <>
          <Button title={lockedWeb ? 'Locked web search: On' : 'Locked web search: Off'} disabled={busy} onPress={() => setLockedWeb(v => !v)} />
          <Text>Public lookups only. Search queries are sent to configured providers.</Text>
          <Button title={lockedCalendar ? 'Locked Calendar and alarms: On' : 'Locked Calendar and alarms: Off'} disabled={busy} onPress={() => setLockedCalendar(v => !v)} />
          <Text>Allows new events and reminders only, after spoken confirmation. Anyone nearby could confirm an event. Requires Calendar write access and audible exact alarms. Email and other personal tools still require unlock.</Text>
          {lockedCalendar && <Text>Event time zone: {Intl.DateTimeFormat().resolvedOptions().timeZone || 'Unavailable'}</Text>}
        </>}
        {publicVoice && wake.lockedRemindersSupported && <>
          <Button title={lockedReminders ? 'Locked standalone alarms: On' : 'Locked standalone alarms: Off'} disabled={busy} onPress={() => setLockedReminders(v => !v)} />
          <Text>Set a device alarm without Calendar: “Hey Buddy, remind me to study in 20 minutes”, then “confirm alarm”. Anyone nearby could confirm; requires audible exact alarms.</Text>
        </>}
        {publicVoice && wake.lockedCallsSupported && <>
          <Button title={lockedCalls ? 'Locked phone calls: On' : 'Locked phone calls: Off'} disabled={busy} onPress={() => setLockedCalls(v => !v)} />
          <Text>Call a saved contact after spoken confirmation, even while locked where Android permits. Anyone nearby can confirm. No raw numbers, emergency numbers, or automatic incoming-call answering. The system Phone app remains in control.</Text>
        </>}
        {publicVoice && assistantNative.privateVoiceSupported() && <>
          <Text>Authenticated private conversations (optional, per source). Tap Buddy's generic alert and authenticate with Android. Answers may be audible to nearby people. Read access does not authorize edits. Recurring alarm changes require a separate opt-in, explicit confirmation and a second Android authentication. Other private actions use ordinary approval after unlocking.</Text>
          {([["email","Gmail"],["event","Calendar"],["reminder","Buddy reminders"],["memory","Saved memories"],["alarm","Device alarms"],["call","Missed calls (authorized candidate only)"]] as const).map(([scope,label]) =>
            <Button key={scope} title={label + (selectedPrivate.includes(scope) ? ": On" : ": Off")} disabled={busy || (scope === "memory" && !memoryAllowed)}
              onPress={() => setPrivateScopes(old => old.includes(scope) ? old.filter(s => s !== scope) : [...old, scope])} />)}
          {assistantNative.privateAlarmEditsSupported() && <Button title={"Authenticated recurring alarm edits" + (selectedPrivate.includes("alarm_edit") ? ": On" : ": Off")} disabled={busy || !actionsAllowed}
              onPress={() => setPrivateScopes(old => old.includes("alarm_edit") ? old.filter(s => s !== "alarm_edit") : [...old, "alarm_edit"])} />}
          {!actionsAllowed && <Text>Enable action proposals in Settings to opt into authenticated recurring alarm edits.</Text>}
        </>}
        {publicVoice && wake.persistentVoiceSupported && <>
          <Button title={autoRearm ? 'Automatically rearm: On' : 'Automatically rearm: Off'} disabled={busy} onPress={() => { setAutoRearm(value => !value); setMinutes(15); }} />
          <Text>Return to Hey Buddy after each conversation or idle timeout, and after verified phone calls if Locked phone calls or post-call recovery is on, until the original session expires. During conversation, say “stop listening” to disarm; notification Stop works anytime. No automatic restart after reboot or app removal.</Text>
        </>}
        {publicVoice && autoRearm && wake.lockedCallsSupported && <>
          <Button title={recoverCalls ? 'Post-call recovery: On' : 'Post-call recovery: Off'} disabled={busy} onPress={() => setRecoverCalls(v => !v)} />
          <Text>Use phone-state permission to pause during calls and rearm after a verified idle state, without authorizing outgoing calls. Private conversations and unconfirmed actions are not resumed.</Text>
        </>}
        {wake.extended && (!publicVoice || autoRearm) && <>
          <Text>Listening duration</Text>
          <Text>Optional sessions up to 8 hours. Long sessions can drain the battery; charging is recommended. Android may stop listening before expiry.</Text>
          {(chargingOnly ? [15, 60, 240, 480] : [15, 30, 60, 120, 240, 480]).map(duration => <Button key={duration} title={`${duration >= 60 ? duration / 60 + ' hour' + (duration > 60 ? 's' : '') : duration + ' minutes'}${minutes === duration ? ' (selected)' : ''}`} disabled={busy || minutes === duration} onPress={() => setMinutes(duration)} />)}
          {!publicVoice && (supportsDirectVoice(Number(Platform.Version)) ? <Button title={autoVoice ? 'Direct voice after unlock: On' : 'Direct voice after unlock: Off'} disabled={busy} onPress={() => setAutoVoice(value => !value)} /> : <Text>Direct offline voice requires Android 13 or later. Tap the wake alert to open Buddy and choose manual voice or text.</Text>)}
          {!publicVoice && supportsDirectVoice(Number(Platform.Version)) && <Text>Direct voice starts the conversation after accepting and unlocking. Say “rearm Hey Buddy” during that conversation to resume the same timed session.</Text>}
        </>}
        <Button tone="primary" title="Arm Hey Buddy" disabled={busy || wake.releasing === true || !status?.unlocked || (chargingOnly && !status.plugged)} onPress={arm} />
      </>}
      {armed && <Button title="Stop Hey Buddy" disabled={busy} onPress={() => void run(assistantNative.stopWake)} />}
      {wake.extended && <>
        {typeof wake.batteryPercent === 'number' && wake.batteryPercent >= 0 && <Text>Battery: {wake.batteryPercent}%. Listening stops at 10% when unplugged.</Text>}
        {wake.microphoneMuted && <Notice text="Android microphone is muted. Enable it and arm Buddy again." />}
        <Text>{wake.batterySaver ? 'Battery saver is on. Android may interrupt listening.' : 'Battery saver is off.'} {wake.batteryUnrestricted ? 'Buddy is on Android’s power allowlist.' : 'Android battery restrictions may still apply.'}</Text>
        {wake.manufacturer?.toLowerCase() === 'samsung' && <Text>Samsung: if listening stops unexpectedly, check Buddy’s app battery setting and Battery → Background usage limits. Keep Buddy out of Sleeping / Deep sleeping apps only if you want longer sessions.</Text>}
        <Button title="Open Buddy Android settings" disabled={busy || armed} onPress={() => void run(() => Linking.openSettings())} />
      </>}
      <Text>{publicVoice ? 'Say “Hey Buddy” followed by a command, or say it by itself.' : 'Say “Hey Buddy” by itself.'} {publicVoice ? 'If you hear a greeting, ask a question. Say “end voice chat” to finish, or “stop listening” to disarm.' : 'A notification invites you to unlock and continue.'} Android may silence or stop listening; use manual voice or the shortcuts below if that happens.</Text>
    </> : <Text>Locked-screen wake detection requires Android 12+ and a bundled offline model or compatible on-device recognizer. Manual voice, charging mode and available shortcuts remain usable.</Text>}
    <Text accessibilityRole="header" style={{ fontSize: 19, fontWeight: '700' }}>While charging with screen on</Text>
    <Text>{status?.available ? 'In an open chat, choose Voice → Charging mode to keep the screen on for up to 15 minutes while connected to power. Then optionally arm the separate open-chat Hey Buddy mode.' : 'Charging mode requires the Android native app. Use ordinary voice controls where supported.'}</Text>
    {Platform.OS === 'android' && status?.available && <>
      <Text>{status.plugged ? 'Charger connected.' : 'Charger not connected.'}</Text>
      <Text accessibilityRole="header" style={{ fontSize: 19, fontWeight: '700' }}>Android assistant shortcut</Text>
      <Text>{status.roleHeld ? 'Buddy is the selected assistant.' : status.roleAvailable ? 'Buddy is not the selected assistant.' : 'Android assistant selection is unavailable on this device.'}</Text>
      {status.roleHeld && <Text>{status.voiceInteractionSelected ? 'Android voice interaction service selected. System invocation can use an already armed voice session.' : 'Assistant shortcut selected; voice interaction service is not active on this device.'}</Text>}
      {status.roleAvailable && !status.roleHeld && <Button title="Choose Buddy as device assistant" disabled={busy || !status.unlocked} onPress={() => Alert.alert('Change default assistant?',
        'This may replace your current system assistant. Android will ask for approval. Buddy opens an unlock-first entry, with a system voice session on supported devices. Listening still requires explicit arming. You can change back in device settings.',
        [{ text: 'Cancel', style: 'cancel' }, { text: 'Open Android prompt', onPress: () => void run(assistantNative.requestRole) }])} />}
      <Button title="Manage default assistant" disabled={busy || !status.unlocked} onPress={() => void run(assistantNative.manageRole)} />
      <Text accessibilityRole="header" style={{ fontSize: 19, fontWeight: '700' }}>Quick Settings shortcut</Text>
      <Text>Add “Open Buddy” to Quick Settings. The tile requests device unlock if locked and opens this page. Remove it through Android’s tile editor anytime.</Text>
      {status.tilePromptAvailable && <Button title="Request Quick Settings tile" disabled={busy || !status.unlocked} onPress={() => void run(assistantNative.requestTile, 'Check the Android tile prompt or edit Quick Settings manually.')} />}
      {!status.tilePromptAvailable && <Text>Use the Quick Settings edit button to add the tile if your device supports it.</Text>}
    </>}
    {status && !status.available && <Text>Android shortcuts and charging mode are unavailable in this build/device. You can still use text chat and supported manual voice features.</Text>}
    <Busy visible={busy || !status} label="Checking device…" />
    <Notice text={notice} />
    <Button title="Refresh device status" disabled={busy} onPress={() => void refresh()} />
  </PageScroll>;
}
