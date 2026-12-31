import { reviewTiming } from './review-timing';
import { chatCalls } from './briefing-local';
import React, { useEffect, useState, useCallback, useRef } from 'react';
import { ActivityIndicator, Alert, AppState, FlatList, Keyboard, Linking, Modal, Platform, StatusBar, StyleSheet, View } from 'react-native';
import { DefaultTheme, NavigationContainer, createNavigationContainerRef, useFocusEffect } from '@react-navigation/native';
import { createNativeStackNavigator, type NativeStackScreenProps } from '@react-navigation/native-stack';
import { SafeAreaProvider, SafeAreaView } from 'react-native-safe-area-context';
import * as Crypto from 'expo-crypto';
import { ApiError, type Account, type BuddyApi, type ChatInput, type Conversation, type Message } from './api';
import { createApi, preferenceStorage, preferenceOrigin } from './session';
import { PreferencesController, defaultPreferences, mayRetryWithPreferences, type ChatPreferences, type PreferenceState } from './preferences';
import GmailScreen from './GmailScreen';
import { PushManager } from './push-manager';
import { pushNative, createPushStorage } from './native-push';
import ApplicationsScreen from './ApplicationsScreen';
import JobMonitoringScreen from './JobMonitoringScreen';
import JobDiscoveryScreen from './JobDiscoveryScreen';
import { deviceTimezone } from './schedule-display';
import { eventAlarm } from './event-alarm';
import { ChatLocalReads } from './chat-local-read';
import { reviewRecurringAlarm } from './recurring-alarm-review';
import { parseAlarmMutation, recurringEntries, resolveAlarmMutationTarget, describeRecurring,type AlarmMutation } from './recurring-alarm-conversation';
import CalendarScreen from './CalendarScreen';
import ApprovalsScreen from './ApprovalsScreen';
import MemoryScreen from './MemoryScreen';
import BriefingsScreen from './BriefingsScreen';
import { briefingAlarm, type AlarmInvitation } from './briefing-alarm';
import NotificationsScreen from './NotificationsScreen';
import ContactsScreen from './ContactsScreen';
import IncomingCallControlScreen from './IncomingCallControlScreen';
import CallerRulesScreen from './CallerRulesScreen';
import CallerAnnouncementsScreen from './CallerAnnouncementsScreen';
import { CallerAnnouncementsController } from './caller-announcements';
import { callerNative, telephony } from './native-telephony';
import { parseContactCommand } from './telephony';
import { voice, voiceCapabilities, setVoiceLanguage, type VoiceCapabilities } from './native-voice';
import { waitForVoiceWindow } from './voice-window';
import { appendDictation, mayReadVoiceReply, MAX_DRAFT, MAX_READ_ALOUD } from './voice';
import { VoiceConversation, MAX_VOICE_TURNS } from './voice-conversation';
import { WakeWordSession } from './wake-word';
import { ChargingSession } from './charging-mode';
import { assistantNative } from './native-assistant';
import HandsFreeScreen from './HandsFreeScreen';
import { isWakeRearm, WakeHandoff } from './wake-handoff';
import { Button, Busy, NavRow, Notice, PageScroll, Switch, Text, TextInput } from './ui';
import { MarkdownMessage } from './MarkdownMessage';
import { canSendMessage, consentSummary, palette, keyboardOverlap, chatCommands, officialJobLinks, webSourceLinks } from './ux';

type Routes = { HandsFree: { resumeWake?: string; resumeUntil?: number } | undefined; CallerRules: undefined; IncomingCallControl: undefined; CallerAnnouncements: undefined; Contacts: { initialName?: string } | undefined; Tools: undefined; Settings: undefined; JobMonitoring: undefined; Applications: { jobKey?: string; jobTitle?: string } | undefined; JobDiscovery: undefined; Calendar: undefined; Approvals: undefined; Memory: undefined; Briefings: { invite?: string; alarm?: AlarmInvitation } | undefined; Notifications: undefined; Gmail: undefined; Conversations: undefined; Chat: { id: string; title: string; initialDraft?: string; initialVoice?: boolean; wakeVoiceUntil?: number } };
const Stack = createNativeStackNavigator<Routes>();
const nav = createNavigationContainerRef<Routes>();
const errorText = (error: unknown) => error instanceof ApiError ? error.message : 'Something went wrong. Please try again.';

function Auth({ api, onLogin, initialError }: { api: BuddyApi; onLogin: (user: Account) => void; initialError: string }) {
  const [register, setRegister] = useState(false);
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(initialError);
  const lock = useRef(false);
  const submit = async () => {
    if (lock.current) return;
    if (!email.trim() || !password) { setError('Enter your email and password.'); return; }
    lock.current = true; setBusy(true); setError('');
    try { const user = await api.signIn(email.trim(), password, register); setPassword(''); onLogin(user); }
    catch (e) { setError(errorText(e)); }
    finally { lock.current = false; setBusy(false); }
  };
  return <PageScroll allEdges contentContainerStyle={styles.auth}>
    <Text style={styles.heading}>Buddy</Text>
    <Text style={styles.subheading}>{register ? 'Create account' : 'Sign in'}</Text>
    <TextInput style={styles.input} accessibilityLabel="Email" placeholder="Email" autoCapitalize="none" autoCorrect={false} keyboardType="email-address" autoComplete="email" value={email} onChangeText={setEmail} editable={!busy} />
    <TextInput style={styles.input} accessibilityLabel="Password" placeholder="Password" secureTextEntry autoCapitalize="none" autoComplete={register ? 'new-password' : 'current-password'} value={password} onChangeText={setPassword} editable={!busy} />
    <Notice text={error} />
    <Button tone="primary" title={busy ? 'Please wait…' : register ? 'Register' : 'Sign in'} onPress={() => void submit()} disabled={busy} />
    <Button title={register ? 'Already have an account? Sign in' : 'Create an account'} disabled={busy} onPress={() => { setRegister(!register); setPassword(''); setError(''); }} />
  </PageScroll>;
}

function Conversations({ api, navigation }: { api: BuddyApi } & NativeStackScreenProps<Routes, 'Conversations'>) {
  const [items, setItems] = useState<Conversation[]>([]);
  const [loaded, setLoaded] = useState(false);
  const [next, setNext] = useState<number | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [renaming, setRenaming] = useState<Conversation | null>(null);
  const [titleDraft, setTitleDraft] = useState('');
  const [renameError, setRenameError] = useState('');
  const lock = useRef(false);
  const load = useCallback(async (offset = 0) => {
    if (lock.current) return;
    lock.current = true; setBusy(true); setError('');
    try {
      const page = await api.listConversations(offset);
      setItems(old => offset ? [...old, ...page.items.filter(item => !old.some(o => o.id === item.id))] : page.items);
      setNext(page.nextOffset); setLoaded(true);
    } catch (e) { setError(errorText(e)); }
    finally { lock.current = false; setBusy(false); }
  }, [api]);
  useFocusEffect(useCallback(() => { void load(); }, [load]));
  const create = async () => {
    if (lock.current) return;
    lock.current = true; setBusy(true); setError('');
    try { const item = await api.createConversation(); navigation.navigate('Chat', { id: item.id, title: item.title }); }
    catch (e) { setError(errorText(e)); }
    finally { lock.current = false; setBusy(false); }
  };
  const rename = async () => {
    if (!renaming || lock.current) return;
    const title = titleDraft.trim();
    if (!title || title === 'New conversation') { setRenameError('Enter a different conversation title.'); return; }
    lock.current = true; setBusy(true); setRenameError('');
    try {
      const updated = await api.renameConversation(renaming.id, title);
      setItems(old => old.map(item => item.id === updated.id ? updated : item));
      setRenaming(null);
    } catch (e) { setRenameError(errorText(e)); }
    finally { lock.current = false; setBusy(false); }
  };
  const remove = (item: Conversation) => Alert.alert('Delete conversation?', 'This permanently removes its messages.', [
    { text: 'Cancel', style: 'cancel' },
    { text: 'Delete', style: 'destructive', onPress: () => { void (async () => {
      if (lock.current) return;
      lock.current = true; setBusy(true); setError('');
      try { await api.deleteConversation(item.id); }
      catch (e) { setError(errorText(e)); return; }
      finally { lock.current = false; setBusy(false); }
      await load();
    })(); } }
  ]);
  return <SafeAreaView edges={['bottom', 'left', 'right']} style={styles.screen}>
    <FlatList data={items} keyExtractor={i => i.id} refreshing={busy} onRefresh={() => void load()}
      contentContainerStyle={styles.listContent}
      ListHeaderComponent={<View style={styles.homeHeader}>
        <Text style={styles.heading}>Your conversations</Text>
        <Button tone="primary" title="New conversation" onPress={() => void create()} disabled={busy} />
        <Button title="Hands-free assistant" disabled={busy} onPress={() => navigation.navigate('HandsFree')} />
        <View style={styles.row}>
          <View style={styles.flexItem}><Button title="Tools" disabled={busy} onPress={() => navigation.navigate('Tools')} /></View>
          <View style={styles.flexItem}><Button title="Settings" disabled={busy} onPress={() => navigation.navigate('Settings')} /></View>
        </View>
        <Notice text={error} />
        {!loaded && !busy && !!error && <Button title="Retry loading conversations" onPress={() => void load()} />}
        <Text accessibilityRole="header" style={styles.subheading}>Recent</Text>
      </View>}
      ListEmptyComponent={loaded && !busy && !error ? <Text style={styles.muted}>No conversations yet. Start one above.</Text> : undefined}
      renderItem={({ item }) => <View style={styles.listItem}>
        <Text accessibilityRole="button" accessibilityState={{ disabled: busy }} onPress={busy ? undefined : () => navigation.navigate('Chat', { id: item.id, title: item.title })} style={styles.listTitle}>{item.title}{'\n'}<Text style={styles.date}>{new Date(item.updatedAt).toLocaleString()}</Text></Text>
        <Button title="Manage" accessibilityLabel={'Manage ' + item.title} disabled={busy} onPress={() => Alert.alert(item.title, 'Manage conversation', [
          { text: 'Cancel', style: 'cancel' },
          { text: 'Rename', onPress: () => { setRenaming(item); setTitleDraft(item.title === 'New conversation' ? '' : item.title); setRenameError(''); } },
          { text: 'Delete', style: 'destructive', onPress: () => remove(item) }
        ])} />
      </View>}
      ListFooterComponent={next !== null ? <Button title="Load more" disabled={busy} onPress={() => void load(next)} /> : undefined}
    />
    <Modal visible={!!renaming} animationType="slide" onRequestClose={() => { if (!busy) setRenaming(null); }}>
      <SafeAreaProvider><PageScroll allEdges>
        <Text style={styles.heading}>Rename conversation</Text>
        <TextInput accessibilityLabel="Conversation title" value={titleDraft} onChangeText={setTitleDraft} maxLength={160} editable={!busy} />
        <Notice text={renameError} />
        <Button tone="primary" title="Save title" disabled={busy || !titleDraft.trim()} onPress={() => void rename()} />
        <Button title="Cancel" disabled={busy} onPress={() => setRenaming(null)} />
      </PageScroll></SafeAreaProvider>
    </Modal>
  </SafeAreaView>;
}

function Tools({ navigation }: NativeStackScreenProps<Routes, 'Tools'>) {
  return <PageScroll>
    <Text style={styles.subheading} accessibilityRole="header">Your day</Text>
    <NavRow title="Daily briefing" detail="Review scheduled summaries" onPress={() => navigation.navigate('Briefings')} />
    <NavRow title="Gmail" detail="Search and analyze approved email previews" onPress={() => navigation.navigate('Gmail')} />
    <NavRow title="Calendar &amp; alarms" detail="Events and standalone ringing reminders" onPress={() => navigation.navigate('Calendar')} />
    {Platform.OS === 'android' && <NavRow title="Call contacts" detail="Find a number on this device and open the phone app" onPress={() => navigation.navigate('Contacts')} />}
    {Platform.OS === 'android' && <NavRow title="Incoming call voice control" detail="Answer or decline with a local voice command (activation pending)" onPress={() => navigation.navigate('IncomingCallControl')} />}
    {Platform.OS === 'android' && <NavRow title="Caller management rules" detail="Choose quiet hours, priority labels and voice alerts" onPress={() => navigation.navigate('CallerRules')} />}
    {Platform.OS === 'android' && <NavRow title="Incoming caller announcements" detail="Optional caller ID and foreground voice alerts" onPress={() => navigation.navigate('CallerAnnouncements')} />}
    <Text style={styles.subheading} accessibilityRole="header">Job search</Text>
    <NavRow title="Discover jobs" detail="Explore permitted public job boards" onPress={() => navigation.navigate('JobDiscovery')} />
    <NavRow title="Job monitoring" detail="Configure scheduled discovery" onPress={() => navigation.navigate('JobMonitoring')} />
    <NavRow title="Applications" detail="Review drafts and manual handoffs" onPress={() => navigation.navigate('Applications')} />
    <Text style={styles.subheading} accessibilityRole="header">Review</Text>
    <NavRow title="Approvals" detail="Approve or reject proposed actions" onPress={() => navigation.navigate('Approvals')} />
  </PageScroll>;
}

function Settings({ user, logout, navigation, preferences, update }: { user: Account; logout: () => Promise<void>; preferences: PreferenceState; update: (patch: Partial<ChatPreferences>) => void } & NativeStackScreenProps<Routes, 'Settings'>) {
  return <PageScroll>
    <Text style={styles.subheading} accessibilityRole="header">Account</Text>
    <Text selectable style={styles.account}>{user.email}</Text>
    <Text style={styles.subheading} accessibilityRole="header">Privacy and preferences</Text>
    <Text>Saved on this device until sign-out. Matching memories may be shared with the configured AI provider. Memory and Actions withdrawal invalidates active consent and pending proposals from this session. Manual tools and separately confirmed voice and briefing grants remain explicit.</Text>
    <Notice text={preferences.error} /><Busy visible={preferences.busy} label="Saving preferences…" />
    <View style={styles.row}><Text style={{ flex: 1 }}>Use saved memories</Text><Switch accessibilityLabel="Use saved memories" value={preferences.prefs.useMemory} disabled={preferences.busy} onValueChange={value => update({ useMemory: value })} /></View>
    <View style={styles.row}><Text style={{ flex: 1 }}>Allow action proposals (approval required)</Text><Switch accessibilityLabel="Allow action proposals" value={preferences.prefs.allowActions} disabled={preferences.busy} onValueChange={value => update({ allowActions: value })} /></View>
    <Text style={styles.subheading}>Speech recognition language</Text>
    <View style={styles.options}>{(['device', 'en-IN', 'en-US', 'en-GB'] as const).map(language =>
      <Button key={language} title={language === 'device' ? 'Automatic (device)' : language}
        tone={preferences.prefs.voiceLanguage === language ? 'primary' : undefined}
        disabled={preferences.busy} onPress={() => update({ voiceLanguage: language })} />
    )}</View>
    <NavRow title="Hands-free assistant" detail="Optional system shortcut and charging mode" onPress={() => navigation.navigate('HandsFree')} />
    {Platform.OS === 'android' && <NavRow title="Incoming call voice control" detail="Answer or decline with a local voice command (activation pending)" onPress={() => navigation.navigate('IncomingCallControl')} />}
    {Platform.OS === 'android' && <NavRow title="Caller management rules" detail="Choose quiet hours, priority labels and voice alerts" onPress={() => navigation.navigate('CallerRules')} />}
    {Platform.OS === 'android' && <NavRow title="Incoming caller announcements" detail="Manage local caller ID and voice consent" onPress={() => navigation.navigate('CallerAnnouncements')} />}
    <NavRow title="Notifications" detail="Manage device permission and test delivery" onPress={() => navigation.navigate('Notifications')} />
    <NavRow title="Saved memory" detail="Search, edit or delete your memories" onPress={() => navigation.navigate('Memory')} />
    <NavRow title="Approvals" detail="Review and control proposed actions" onPress={() => navigation.navigate('Approvals')} />
    <NavRow title="Gmail connection" detail="Manage read-only Google access" onPress={() => navigation.navigate('Gmail')} />
    <NavRow title="Calendar connection" detail="Manage Calendar access" onPress={() => navigation.navigate('Calendar')} />
    <Button tone="danger" title="Sign out" onPress={() => Alert.alert('Sign out?', 'This clears the local session and requests server revocation.', [
      { text: 'Cancel', style: 'cancel' }, { text: 'Sign out', style: 'destructive', onPress: () => void logout() }
    ])} />
  </PageScroll>;
}

function Chat({ api,owner,isCurrentOwner, route, navigation, prefs, prefsBusy, prefsError, setPrefs }: { api: BuddyApi;owner:string;isCurrentOwner:()=>boolean; prefs: ChatPreferences; prefsBusy: boolean; prefsError: string; setPrefs: (prefs: Partial<ChatPreferences>) => void } & NativeStackScreenProps<Routes, 'Chat'>) {
  const id = route.params.id;
  const [messages, setMessages] = useState<Message[]>([]);
  const [historyReady, setHistoryReady] = useState(false);
  const [keyboardOpen, setKeyboardOpen] = useState(false);
  const [overlap, setOverlap] = useState(0);
  const host = useRef<React.ComponentRef<typeof View>>(null);
  const keyboardTop = useRef<number | null>(null);
  const measureEpoch = useRef(0);
  const [panel, setPanel] = useState<'options' | 'voice' | 'tools' | null>(route.params.initialVoice ? 'voice' : null);
  const [connections, setConnections] = useState<string[]>([]);
  const [alarmNotice,setAlarmNotice]=useState('');
  const recentAlarm=useRef<{until:number;selected?:string;choices?:string[];selectedSnapshot?:string;command:AlarmMutation}|null>(null);
  const measure = useCallback(() => {
    const epoch = ++measureEpoch.current;
    host.current?.measureInWindow((_x, y, _width, height) => {
      if (epoch === measureEpoch.current) setOverlap(keyboardOverlap(y, height, keyboardTop.current));
    });
  }, []);
  const [sending, setSending] = useState(false);
  const followEnd = useRef(true);
  const [next, setNext] = useState<number | null>(null);
  const [draft, setDraft] = useState(route.params.initialDraft ?? '');
  const { allowActions, useMemory } = prefs;
  const currentActions=useRef(allowActions);currentActions.current=allowActions;
  const setAllowActions = (value: boolean) => setPrefs({ allowActions: value });
  const setUseMemory = (value: boolean) => setPrefs({ useMemory: value });
  const [pending, setPending] = useState<ChatInput | null>(null);
  const pendingConsent=useRef<{actions:number;memory:number}|null>(null);
  const pendingAuthorized=()=>!pendingConsent.current||(!pending?.allowActions||pendingConsent.current.actions===api.consentVersion('actions'))&&(!pending?.useMemory||pendingConsent.current.memory===api.consentVersion('memory'));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [voiceState, setVoiceState] = useState(voice.snapshot());
  const [voiceInfo, setVoiceInfo] = useState<VoiceCapabilities | null>(null);
  const voiceLanguage = prefs.voiceLanguage;
  const voiceLaunch = useRef(0);
  const [voiceLaunchNotice, setVoiceLaunchNotice] = useState('');
  useEffect(() => {
    if (panel !== 'voice') return;
    let current = true;
    setVoiceInfo(null);
    void voiceCapabilities().then(info => { if (current) setVoiceInfo(info); });
    return () => { current = false; };
  }, [panel, voiceLanguage]);
  const voiceGeneration = useRef(0);
  // A local query, not a saved contact record or a server/model reference.
  const recentContact = useRef<{name:string; until:number; conversation:string} | null>(null);
  const focused = useRef(false);
  const lock = useRef(false);
  // The long-lived session uses current render inputs, never the stale closure
  // from the initial consent dialog or the previous spoken turn.
  const routeScope = useRef(id);
  routeScope.current = id;
  const sessionRoute = useRef<string | null>(null);
  const directWakeConversation = useRef(false);
  const conversationReady = useRef(false);
  conversationReady.current = historyReady && !busy && !pending && next === null && !draft.trim();
  const conversationSend = useRef<(text: string, actions: boolean) => Promise<string | null>>(async () => null);
  const conversationRef = useRef<VoiceConversation | null>(null);
  if (!conversationRef.current) conversationRef.current = new VoiceConversation({
    voice, foreground: () => focused.current && sessionRoute.current === routeScope.current && AppState.currentState === 'active',
    ready: () => conversationReady.current && !lock.current,
    send: (text, actions) => conversationSend.current(text, actions)
  });
  const conversation = conversationRef.current;
  const [conversationState, setConversationState] = useState(conversation.snapshot());
  const conversationActive = conversationState.phase !== 'inactive';
  const wakeRoute = useRef<string | null>(null);
  const wakeEligible = useRef(false);
  const wakeReady = conversationReady.current && panel === null;
  wakeEligible.current = wakeReady;
  const wakeActivate = useRef<() => boolean>(() => false);
  const wakeRef = useRef<WakeWordSession | null>(null);
  if (!wakeRef.current) wakeRef.current = new WakeWordSession({
    voice,
    eligible: () => focused.current && wakeRoute.current === routeScope.current &&
      wakeEligible.current && !lock.current && conversation.snapshot().phase === 'inactive' && AppState.currentState === 'active',
    activate: () => wakeActivate.current()
  });
  const wake = wakeRef.current;
  const [wakeState, setWakeState] = useState(wake.snapshot());
  const wakeActive = wakeState.phase !== 'off';
  const chargingRef = useRef<ChargingSession | null>(null);
  if (!chargingRef.current) chargingRef.current = new ChargingSession({
    eligible: () => focused.current && AppState.currentState === 'active' && assistantNative.available(),
    start: assistantNative.startCharging,
    stop: assistantNative.stopCharging,
    ended: () => { wake.stop('Charging mode ended.'); conversation.end('Charging mode ended.'); }
  });
  const charging = chargingRef.current;
  const [chargingState, setChargingState] = useState(charging.snapshot());

  wakeActivate.current = () => {
    if (!focused.current || wakeRoute.current !== id || !wakeEligible.current || lock.current ||
        AppState.currentState !== 'active' || voice.snapshot().phase !== 'idle') return false;
    Keyboard.dismiss();
    sessionRoute.current = id;
    return conversation.start();
  };
  useEffect(() => {
    if (wake.snapshot().phase !== 'off' && !wakeEligible.current) wake.stop('Wake word disarmed.');
  }, [wakeReady, wake]);

  useFocusEffect(useCallback(() => {
    focused.current = true;
    const updateKeyboard = (top: number | null) => {
      keyboardTop.current = top; setKeyboardOpen(top !== null);
      if (top === null) { measureEpoch.current++; setOverlap(0); }
      else measure();
    };
    updateKeyboard(Keyboard.metrics()?.screenY ?? null);
    const keyboardShow = Keyboard.addListener(Platform.OS === 'ios' ? 'keyboardWillChangeFrame' : 'keyboardDidShow', event => updateKeyboard(event.endCoordinates.screenY));
    const keyboardHide = Keyboard.addListener(Platform.OS === 'ios' ? 'keyboardWillHide' : 'keyboardDidHide', () => updateKeyboard(null));
    const unsubscribe = voice.subscribe(setVoiceState);
    const unsubscribeConversation = conversation.subscribe(setConversationState);
    const unsubscribeWake = wake.subscribe(setWakeState);
    const unsubscribeCharging = charging.subscribe(setChargingState);
    const unsubscribeChargingNative = assistantNative.onChargingEnded((token, reason) => charging.nativeEnded(token, reason));
    const blur = Platform.OS === 'android' ? AppState.addEventListener('blur', () => {
      if (wake.snapshot().phase !== 'off' && voice.snapshot().phase !== 'permission') wake.stop('Wake word disarmed because Android lost focus. Return to the chat and arm again.');
    }) : undefined;
    const appState = AppState.addEventListener('change', state => {
      if (state === 'background' || (state !== 'active' && voice.snapshot().phase !== 'permission')) { wake.stop('Wake word disarmed.'); charging.stop('Charging mode ended.'); }
      // The permission dialog may briefly make iOS inactive; do not start until foreground.
      if (state === 'background' || (state !== 'active' && voice.snapshot().phase !== 'permission')) {
        voiceGeneration.current++; voiceLaunch.current++; directWakeConversation.current = false; setVoiceLaunchNotice(''); localReads.current.clearSelection();
        if (conversation.snapshot().phase !== 'inactive') conversation.end();
        else void voice.cancel();
      }
    });
    return () => { focused.current = false; recentAlarm.current=null;localReads.current.clearSelection();setAlarmNotice(''); voiceGeneration.current++; voiceLaunch.current++; directWakeConversation.current = false; setVoiceLaunchNotice(''); wake.stop(); charging.stop(); unsubscribeCharging(); unsubscribeChargingNative(); unsubscribeWake(); blur?.remove(); keyboardShow.remove(); keyboardHide.remove(); keyboardTop.current = null; measureEpoch.current++; setOverlap(0); setKeyboardOpen(false); setPanel(null); if (conversation.snapshot().phase !== 'inactive') conversation.end(); else void voice.cancel(); unsubscribeConversation(); unsubscribe(); appState.remove(); };
  }, [id, measure, conversation, wake, charging]));
  useFocusEffect(useCallback(() => {
    let active = true;
    void api.getConversation(id).then(conversation => { if (active) navigation.setParams({ title: conversation.title }); }).catch(() => undefined);
    return () => { active = false; };
  }, [api, id, navigation]));
  const voiceBusy = voiceState.phase !== 'idle';
  const latestResponse = messages.filter(message => message.role === 'assistant').at(-1);
  const list = useRef<FlatList<Message>>(null);
  const read = useCallback(async (after = 0) => {
    const page = await api.listMessages(id, after);
    setMessages(old => after ? [...old, ...page.items.filter(item => !old.some(o => o.id === item.id))] : page.items);
    setNext(page.nextAfter); setHistoryReady(true);
    // Title refresh is independent of successful message persistence.
    try {
      const conversation = await api.getConversation(id);
      if (focused.current) navigation.setParams({ title: conversation.title });
    } catch { /* A later refresh can recover the title. */ }
  }, [api, id, navigation]);
  const load = useCallback(async (after = 0) => {
    if (lock.current) return;
    lock.current = true; setBusy(true); setError('');
    try { await read(after); } catch (e) { if (!after) setHistoryReady(false); setError(errorText(e)); }
    finally { lock.current = false; setBusy(false); }
  }, [read]);
  useEffect(() => { void load(); }, [load]);
  // A direct wake entry is minted by native code only after an opted-in
  // notification acceptance and system unlock. Never retry on later focus.
  const wakeVoiceUsed = useRef<string | null>(null);
  const localReads=useRef(new ChatLocalReads());
  useEffect(() => {
    const until = route.params.wakeVoiceUntil;
    if (typeof until !== 'number' || !Number.isFinite(until) || wakeVoiceUsed.current === id) return;
    wakeVoiceUsed.current = id;
    // Clear the route parameter immediately so remounting cannot replay consent.
    navigation.setParams({ wakeVoiceUntil: undefined });
    const generation = voiceGeneration.current;
    const launch = ++voiceLaunch.current;
    let disposed = false;
    const current = () => !disposed && focused.current && routeScope.current === id &&
      generation === voiceGeneration.current && launch === voiceLaunch.current &&
      AppState.currentState === 'active' && Date.now() < until;
    setVoiceLaunchNotice('Preparing voice conversation…');
    const timer = setTimeout(() => {
      void waitForVoiceWindow(current, async () =>
        conversationReady.current && !lock.current && voice.snapshot().phase === 'idle' &&
        await assistantNative.voiceWindowReady(), undefined, 60).then(ok => {
        if (ok && current() && conversationReady.current && !lock.current) {
          sessionRoute.current = id;
          setVoiceLaunchNotice('');
          directWakeConversation.current = conversation.start(false);
          if (!directWakeConversation.current) setVoiceLaunchNotice('Could not start voice automatically. Open Voice to try again.');
        } else if (!disposed && focused.current && launch === voiceLaunch.current) {
          setVoiceLaunchNotice('Voice could not start automatically. Open Voice to try again.');
        }
      });
    }, 100);
    return () => { disposed = true; clearTimeout(timer); };
  }, [id, conversation, navigation]);

  const send = async (spoken?: { text: string; generation: number; conversation?: boolean; actions?: boolean }): Promise<string | null> => {
    let messageDraft = spoken?.text ?? draft;
    let timingCommand=false;
    if (spoken && (!focused.current || AppState.currentState !== 'active' || spoken.generation !== voiceGeneration.current || pending)) return null;
    if (lock.current || (pending ? !pendingAuthorized() || !mayRetryWithPreferences(pending, prefs, prefsBusy) : prefsBusy && !spoken?.conversation) || !canSendMessage({ historyReady, busy, voiceBusy: voice.snapshot().phase !== 'idle', hasMore: next !== null, pending: !!pending, draft: messageDraft })) return null;
    if (wake.snapshot().phase !== 'off' || (!spoken?.conversation && conversation.snapshot().phase !== 'inactive')) return null;
    // Resolve any latest device-read reference before the recurring edit or
    // contact parsers. They use different inventories; an ordinal must not
    // accidentally target the second item in a different list.
    if(!pending){
      const generation=voiceGeneration.current,origin=preferenceOrigin();
      const current=()=>focused.current&&isCurrentOwner()&&routeScope.current===id&&AppState.currentState==='active'&&preferenceOrigin()===origin&&generation===voiceGeneration.current;
      lock.current=true;
      try{
        const version=api.consentVersion('actions');
        const permitted=()=>current()&&api.consentSettled('actions')&&api.consentVersion('actions')===version&&(spoken?.conversation?!!spoken.actions:currentActions.current);
        const answer=await localReads.current.answer(messageDraft,{
          actions:{enabled:spoken?.conversation?!!spoken.actions:allowActions,current:permitted,version,review:reviewTiming},
          current,now:Date.now,read:async kind=>{
            if(kind==='call')return chatCalls(owner,origin,current);
            if(kind==='alarm'){
              const status=await eventAlarm.status(owner);
              return {available:status.supported,partial:status.items.length>=32,
                rows:status.items.filter(a=>a.scheduled!==false&&!a.ringing).map(a=>({id:a.id,at:a.at,label:a.label??'Device alarm'})),
                ...(!status.exact||!status.notifications?{notice:'Android alarm or notification permission is unavailable; delivery is not guaranteed.'}:{})};
            }
            const history=await api.backgroundHistory();
            return {available:true,partial:history.items.length>=50,rows:history.items.filter(j=>j.kind==='reminder'&&(j.status==='queued'||j.status==='running')).map(j=>({id:j.id,at:Date.parse(j.scheduledAt),label:'Buddy reminder'}))};
          }
        });
        if(answer.handled){
          recentAlarm.current=null;recentContact.current=null;
          if(answer.command){
            if(!permitted())return null;
            timingCommand=true;messageDraft=answer.command;
          }else{
          if(!current()||!answer.text)return null;
          setAlarmNotice(answer.text);setDraft('');setError('');
          if(spoken&&!spoken.conversation&&mayReadVoiceReply({authorizedGeneration:spoken.generation,currentGeneration:voiceGeneration.current,focused:focused.current,foreground:AppState.currentState==='active',completed:true,replayed:false,voiceIdle:voice.snapshot().phase==='idle'}))void voice.speak(answer.text);
          return answer.text;
          }
        }
      }finally{lock.current=false;}
      if(!current())return null;
    }
    // Private, device-local inventory never goes to the LLM. Only an
    // explicit user-authored command can propose an exact alarm edit.
    if(!pending&&!timingCommand){
      const context=recentAlarm.current && recentAlarm.current.until>performance.now()?recentAlarm.current:null;
      const mutation=parseAlarmMutation(messageDraft,context?.command);
      if(mutation){
        if(!(spoken?.conversation?spoken.actions:allowActions)){setError('Enable action proposals before changing device alarms. Nothing changed.');return null;}
        const version=api.consentVersion('actions');
        const authorized=()=>api.consentSettled('actions') && api.consentVersion('actions')===version && (spoken?.conversation?!!spoken.actions:currentActions.current);
        const current=()=>focused.current && isCurrentOwner() && AppState.currentState==='active' && routeScope.current===id && authorized();
        const display=(value:string)=>{setAlarmNotice(value);setDraft('');return value;};
        if(mutation==='invalid')return display('Specify one repeating alarm and an exact time or weekday rule. Nothing changed.');
        lock.current=true;setBusy(true);setError('');
        try {
          const status=await eventAlarm.status(owner);
          if(!current())return null;
          const inventory=recurringEntries(status.items);
          const {matches,stale}=resolveAlarmMutationTarget(inventory,mutation,messageDraft,context??undefined);
          if(stale){
            recentAlarm.current=null;return display('The selected alarm changed. Select it again. Nothing changed.');
          }
          if(matches.length!==1){
            const choices=matches.length?matches:inventory;
            recentAlarm.current={until:performance.now()+120000,choices:choices.slice(0,10).map(i=>i.id),command:mutation};
            return display(choices.length?'Choose one repeating alarm by number, or say choose followed by its exact title. Nothing changed.\n'+choices.slice(0,10).map((item,i)=>(i+1)+'. '+describeRecurring(item)).join('\n'):'No matching repeating device alarm. Nothing changed.');
          }
          const target=matches[0]!;
          recentAlarm.current={until:performance.now()+120000,selected:target.id,selectedSnapshot:JSON.stringify(target),command:mutation};
          if(mutation.ambiguousHour)return display('Is '+mutation.ambiguousHour+' AM or PM? Nothing changed.');
          const rule={...target.recurrence,time:mutation.time??target.recurrence.time,days:mutation.days??target.recurrence.days};
          const first=mutation.kind==='change'?await eventAlarm.previewRecurringEdit(owner,target,rule):null;
          if(!current())return null;
          // Confirmation is a separate visible UI action. The native layer
          // validates the exact previous instance again after the dialog.
          if(spoken?.conversation)conversation.end('Review the exact alarm change.');
          setDraft('');setAlarmNotice('Review the device alarm confirmation. Nothing changed yet.');
          reviewRecurringAlarm({owner,target,mutation,rule,first,current,busy:()=>lock.current,
            setBusy:value=>{lock.current=value;setBusy(value);},notice:setAlarmNotice,
            applied:result=>{
              const replacement=result.items.find(item=>item.eventId===target.eventId);
              recentAlarm.current=replacement?{until:performance.now()+120000,selected:replacement.id,command:mutation}:null;
            }});
          return null;
        }catch{if(current())return display('Recurring alarm query or preview unavailable. Check Calendar & alarms. Nothing changed.');return null;}
        finally{lock.current=false;setBusy(false);}
      }
      // An unrelated turn must not retain a selection or pending mutation.
      recentAlarm.current=null;setAlarmNotice('');
    }
    // Only a fresh user-authored draft can route to device contacts. Backend
    // replies, notifications, and retries can never trigger phone operations.
    if (!pending&&!timingCommand) {
      const prior = recentContact.current;
      recentContact.current = null;
      const command = parseContactCommand(messageDraft, prior && prior.conversation === id && prior.until > performance.now() ? prior.name : undefined);
      if (command.kind !== 'chat') {
        if (!focused.current || AppState.currentState !== 'active') return null;
        if (command.kind === 'invalid') { setError('Use a saved contact name, for example: Buddy, call Mom.'); return null; }
        recentContact.current = {name:command.name, until:performance.now()+60_000, conversation:id};
        setError(''); setDraft(''); setPanel(null);
        conversation.end();
        navigation.navigate('Contacts', { initialName: command.name });
        return null;
      }
    }
    lock.current = true; setBusy(true); setSending(true); setError(''); followEnd.current = true;
    let spokenReply: string | undefined;
    const input = pending ?? { conversationId: id, requestId: Crypto.randomUUID(), message: messageDraft.trim(), ...(timingCommand?{briefingActionOnly:true as const}:{}), useMemory: timingCommand||spoken?.conversation ? false : useMemory, allowActions: spoken?.conversation ? !!spoken.actions : allowActions, deviceTimezone: deviceTimezone() };
    if(!pending)pendingConsent.current={actions:api.consentVersion('actions'),memory:api.consentVersion('memory')};
    setPending(input); setPanel(null);
    try {
      const result = await api.chat(input);
      if(!isCurrentOwner()||(input.allowActions&&pendingConsent.current?.actions!==api.consentVersion('actions'))||(input.useMemory&&pendingConsent.current?.memory!==api.consentVersion('memory'))){
        setError('Conversation consent changed. Refresh history before sending a new request.');return null;
      }
      if (result.run.status === 'completed') {
        if (spoken && !result.replayed) spokenReply = result.message?.content;
      }
      if (result.run.status === 'running') { setError('Still processing. Retry to check the same request.'); }
      else {
        setPending(null); setDraft('');
        if (result.run.status !== 'completed') setError('The response failed. You can send a new message.');
      }
      // Fetch the persisted history, not an optimistic duplicate.
      try { await read(messages.at(-1)?.sequence ?? 0); }
      catch { spokenReply = undefined; setHistoryReady(false); setError(result.run.status === 'running' ? 'Still processing. Retry the same request or refresh history.' : 'Request finished, but history could not be refreshed. Refresh before sending again.'); }
    } catch (e) { setError(errorText(e) + ' Retry checks the same request.'); }
    finally {
      lock.current = false; setBusy(false); setSending(false);
      if (spoken && !spoken.conversation && spokenReply && mayReadVoiceReply({
        authorizedGeneration: spoken.generation, currentGeneration: voiceGeneration.current, focused: focused.current,
        foreground: AppState.currentState === 'active', completed: true, replayed: false,
        voiceIdle: voice.snapshot().phase === 'idle'
      })) void voice.speak(spokenReply);
    }
    return spokenReply ?? null;
  };
  conversationSend.current = (text, actions) => {
    if (conversation.snapshot().phase !== 'processing' || sessionRoute.current !== id || !focused.current || !conversationReady.current || lock.current || AppState.currentState !== 'active') return Promise.resolve(null);
    if (directWakeConversation.current && isWakeRearm(text)) {
      directWakeConversation.current = false;
      conversation.end('Rearming Hey Buddy…');
      navigation.navigate('HandsFree', { resumeWake: Crypto.randomUUID(), resumeUntil: Date.now() + 15000 });
      return Promise.resolve(null);
    }
    setDraft(text);
    return send({ text, generation: voiceGeneration.current, conversation: true, actions });
  };
  const enableCharging = () => {
    if (!focused.current || AppState.currentState !== 'active' || !assistantNative.available() ||
        charging.snapshot().phase !== 'off') return;
    const generation = voiceGeneration.current;
    Alert.alert('Charging mode for this chat?',
      'While plugged in and unlocked, Buddy keeps this screen awake for at most 15 minutes. It does not start the microphone. You can separately arm Hey Buddy or start voice chat. Unplugging, locking, leaving Buddy or ending this mode turns off the screen-awake flag and ends active wake-word/voice conversations. Keeping the display on can generate heat and use power. Screen timeout resumes normally after the mode ends.',
      [{ text: 'Cancel', style: 'cancel' }, { text: 'Enable charging mode', onPress: () => {
        if (focused.current && generation === voiceGeneration.current && AppState.currentState === 'active') void charging.start();
      }}]);
  };
  const afterVoicePanel = (run: () => void) => {
    const generation = voiceGeneration.current;
    const launch = ++voiceLaunch.current;
    setPanel(null); Keyboard.dismiss(); setError(''); setVoiceLaunchNotice('Preparing voice…');
    // Wait one frame for React to commit the modal dismissal, then verify
    // native activity focus and lock state instead of assuming 400 ms is enough.
    const current = () => focused.current && generation === voiceGeneration.current && launch === voiceLaunch.current && AppState.currentState === 'active';
    setTimeout(() => {
      void waitForVoiceWindow(current, assistantNative.voiceWindowReady).then(ready => {
        if (ready && current()) { setVoiceLaunchNotice(''); run(); }
        else if (current()) setVoiceLaunchNotice('Voice could not start while a dialog was open. Close it, unlock your device and try again.');
      });
    }, 100);
  };
  const armWakeWord = () => {
    directWakeConversation.current = false;
    if (!focused.current || !conversationReady.current || lock.current || voice.snapshot().phase !== 'idle' ||
        conversation.snapshot().phase !== 'inactive' || wake.snapshot().phase !== 'off') return;
    const generation = voiceGeneration.current;
    Alert.alert('Enable “Hey Buddy” for this chat?',
      'Buddy will use the compatible on-device English recognizer in short listening windows for up to five minutes (or 40 attempts). Only the exact phrase “Hey Buddy” activates voice chat. Other speech is discarded and is not sent or saved by Buddy. Say the phrase by itself, wait for Listening, then speak your question. Voice chat sends subsequent final transcripts automatically, saves messages and reads replies aloud; the configured AI provider and device speech engine may use network processing. Memory and action proposals start off; proposals still require approval. Anyone nearby could activate it, so do not arm it around sensitive conversations. Stop anytime. Leaving this chat, losing foreground, errors or one activation disarms it. No locked-screen or background listening.',
      [{ text: 'Cancel', style: 'cancel' }, { text: 'Arm Hey Buddy', onPress: () => afterVoicePanel(() => {
        if (!focused.current || generation !== voiceGeneration.current || !wakeEligible.current ||
            lock.current || AppState.currentState !== 'active') { setVoiceLaunchNotice('Wake word could not start. Return to an empty, loaded chat and retry.'); return; }
        Keyboard.dismiss();
        wakeRoute.current = id;
        if (!wake.start()) setVoiceLaunchNotice('Could not arm Hey Buddy. Check the empty draft and try again.');
      })}]);
  };
  const startConversation = (system = false) => {
    directWakeConversation.current = false;
    if (!focused.current || !conversationReady.current || lock.current || voice.snapshot().phase !== 'idle') return;
    const generation = voiceGeneration.current;
    Alert.alert('Start voice conversation?',
      ('While this chat is open, each final transcript is sent automatically and Buddy reads replies aloud before listening again. ' + (system ? 'Your Android speech provider may process microphone audio online. ' : 'Speech recognition uses the on-device English recognizer. ') + 'Playback may use your device’s network speech engine and private replies may be audible. Messages are saved and ordinary requests may use the configured AI provider. Public web searches send public queries to configured services. Avoid speaking secrets. Memory is off. Action proposals are off unless you explicitly enable them for the current listening turn, and still need review. Stop anytime; the session also ends after 10 turns, 10 minutes, errors or leaving this screen.'),
      [{ text: 'Cancel', style: 'cancel' }, { text: 'Start voice chat', onPress: () => afterVoicePanel(() => {
        if (!focused.current || generation !== voiceGeneration.current || !conversationReady.current || lock.current || AppState.currentState !== 'active') return;
        setPanel(null); Keyboard.dismiss();
        sessionRoute.current = id;
        if (!conversation.start(system)) setVoiceLaunchNotice('Could not start voice chat. Check the empty draft and try again.');
      })}]);
  };
  const speakAndSend = () => {
    if (conversation.snapshot().phase !== 'inactive' || !focused.current || lock.current || busy || pending || draft.trim() || !historyReady || next !== null || voice.snapshot().phase !== 'idle') return;
    const generation = voiceGeneration.current;
    Alert.alert('Speak and send?', 'Your next final transcript will be sent to Buddy immediately. A reply may be read aloud by your device speech engine, which may use network processing. Chat messages are saved except local contact commands, which open the contact picker. Direct Gmail summary requests read connected inbox subjects and snippets locally. Explicit or automatically recognized current-information searches send your public query and retrieved excerpts to configured services; never dictate secrets. Action proposals still require review. Use Dictate instead to review your transcript first.', [
      { text: 'Cancel', style: 'cancel' },
      { text: 'Speak and send', onPress: () => afterVoicePanel(() => {
        if (!focused.current || lock.current || AppState.currentState !== 'active' || generation !== voiceGeneration.current || voice.snapshot().phase !== 'idle') return;
        void voice.dictate(text => {
          if (!focused.current || AppState.currentState !== 'active' || generation !== voiceGeneration.current) return;
          setDraft(text);
          void send({ text, generation });
        });
      }) }
    ]);
  };
  useEffect(() => {
    if (panel !== 'tools') return;
    let active = true;
    setConnections([]);
    void Promise.allSettled([api.googleStatus(), api.calendarStatus(), api.discoveryStatus(), api.briefingSettings(), api.notificationStatus()] as const).then(([g, c, j, b, n]) => {
      if (!active) return;
      const connection = (r: typeof g | typeof c) => r.status === 'rejected' ? 'Unavailable' : !r.value.configured ? 'Not configured' : r.value.connected ? 'Connection saved' : 'Not connected';
      setConnections([connection(g), connection(c), j.status === 'fulfilled' ? (j.value.configured ? 'Available' : 'Not configured') : 'Unavailable',
        b.status === 'fulfilled' ? (!b.value.available ? 'Unavailable' : b.value.enabled ? 'Scheduled' : 'Not scheduled') : 'Unavailable',
        n.status === 'fulfilled' ? (n.value.enabled ? 'Backend enabled' : 'Not configured') : 'Unavailable']);
    });
    return () => { active = false; };
  }, [api, panel]);
  const openPanel = (value: 'options' | 'voice' | 'tools') => { voiceLaunch.current++; setVoiceLaunchNotice(''); Keyboard.dismiss(); setPanel(value); };
  const openTool = (screen: 'Gmail' | 'Calendar' | 'JobDiscovery' | 'Briefings' | 'Notifications' | 'Approvals' | 'JobMonitoring' | 'Applications' | 'Tools') => {
    charging.stop(); wake.stop(); conversation.end(); Keyboard.dismiss(); setPanel(null); navigation.navigate(screen);
  };
  const chooseCommand = (value: string) => {
    const apply = () => { if (!focused.current || lock.current || pending) return; setDraft(value); setPanel(null); };
    if (draft.trim()) Alert.alert('Replace draft?', 'Your unsent text will be replaced by this editable example.', [{ text: 'Cancel', style: 'cancel' }, { text: 'Replace', onPress: apply }]);
    else apply();
  };
  const openListing = (url: string) => { charging.stop(); wake.stop(); conversation.end(); Alert.alert('Open career board?', url + '\nListing availability is not verified.', [
    { text: 'Cancel', style: 'cancel' }, { text: 'Open', onPress: () => {
      if (focused.current && AppState.currentState === 'active') void Linking.openURL(url).catch(() => setError('Could not open the career board.'));
    } }
  ]); };
  const openWebSource = (url: string) => { charging.stop(); wake.stop(); conversation.end(); Alert.alert('Open external web source?', url + '\nThis website is not independently verified by Buddy. Do not enter credentials on unfamiliar sites.', [
    { text: 'Cancel', style: 'cancel' }, { text: 'Open browser', onPress: () => {
      if (focused.current && AppState.currentState === 'active') void Linking.openURL(url).catch(() => setError('Could not open the web source.'));
    } }
  ]); };
  const discardRetry = () => Alert.alert('Discard retry?', 'The message may already have been saved. Reload history before sending again.', [
    { text: 'Cancel', style: 'cancel' }, { text: 'Discard', style: 'destructive', onPress: () => { if (lock.current) return; setPending(null); setDraft(''); setHistoryReady(false); void load(); } }
  ]);
  return <SafeAreaView edges={['bottom', 'left', 'right']} style={styles.chatRoot}>
    <View ref={host} collapsable={false} onLayout={measure} style={styles.chatRoot}>
      <View style={[styles.chatBody, { paddingBottom: overlap }]}>
      <FlatList style={styles.messageList} contentContainerStyle={styles.chatContent} ref={list} data={messages} keyExtractor={m => m.id} keyboardShouldPersistTaps="handled" keyboardDismissMode="on-drag"
        onLayout={() => { if (followEnd.current) list.current?.scrollToEnd({ animated: false }); }}
        onContentSizeChange={() => { if (followEnd.current) list.current?.scrollToEnd({ animated: false }); }}
        onScroll={event => { const { contentOffset, contentSize, layoutMeasurement } = event.nativeEvent; followEnd.current = contentSize.height - contentOffset.y - layoutMeasurement.height < 100; }} scrollEventThrottle={64}
        renderItem={({ item }) => <View style={[styles.bubble, item.role === 'user' ? styles.user : styles.assistant]}>
          <Text style={styles.role}>{item.role === 'user' ? 'You' : 'Buddy'}</Text>{item.role === 'assistant' ? <MarkdownMessage content={item.content} /> : <Text selectable style={styles.message}>{item.content}</Text>}
          {item.role === 'assistant' && officialJobLinks(item.content, item.localCommand).map((url, i) =>
            <Button key={url} title={'Open listing ' + (i + 1)} accessibilityLabel={'Open career listing ' + (i + 1)} onPress={() => openListing(url)} />)}
          {item.role === 'assistant' && webSourceLinks(item.content, item.localCommand).map(source =>
            <Button key={source.url} title={'Open source [' + source.id + ']'} accessibilityLabel={'Open web source ' + source.id + ': ' + source.title} onPress={() => openWebSource(source.url)} />)}
          {item.role === 'assistant' && item.localCommand && item.localCommand !== 'web' && <View style={styles.row}>
            {item.localCommand === 'agent' && <Button title="Tools" onPress={() => openTool('Tools')} />}
            {item.localCommand === 'applications' && <Button title="Job applications" onPress={() => openTool('Applications')} />}
            {item.localCommand === 'notifications' && <Button title="Notifications" onPress={() => openTool('Notifications')} />}
            {item.localCommand === 'gmail' && <Button title="Gmail" onPress={() => openTool('Gmail')} />}
            {['calendar', 'reminder'].includes(item.localCommand ?? '') && <Button title="Calendar" onPress={() => openTool('Calendar')} />}
            {item.localCommand === 'jobs' && <Button title="Discover jobs" onPress={() => openTool('JobDiscovery')} />}
            {item.localCommand === 'briefing' && <Button title="Daily briefing" onPress={() => openTool('Briefings')} />}
            {['calendar', 'jobs', 'reminder'].includes(item.localCommand) && <Button title="Review approvals" onPress={() => openTool('Approvals')} />}
          </View>}
        </View>}
        ListEmptyComponent={!busy && historyReady && !error ? <View style={styles.chatEmpty}><Text style={styles.heading}>How can I help?</Text><Text style={styles.muted}>Ask Buddy a question, or choose a command below.</Text></View> : undefined}
        ListFooterComponent={<View style={styles.chatFooter}>
          {next !== null && <Button title="Load later messages" disabled={busy || conversationActive} onPress={() => void load(next)} />}
          <Busy visible={busy} label={sending ? "Waiting for Buddy…" : "Loading messages…"} />
          <Notice text={error} />
          {chargingState.notice !== '' && <Text style={styles.muted}>{chargingState.notice}</Text>}
          {pending && <Button title="Discard retry" disabled={busy || conversationActive} onPress={discardRetry} />}
          {!historyReady && !busy && <Button title="Refresh messages" onPress={() => void load()} />}
        </View>}
      />
      <View style={styles.composerArea}>
        <Notice text={voiceLaunchNotice || voiceState.error || wakeState.notice || conversationState.notice} />
        <Notice text={alarmNotice} />
        {chargingState.phase !== 'off' && <View style={styles.voiceSession}>
          <Text accessibilityLiveRegion="polite">{chargingState.phase === 'active' ? 'Charging mode · screen awake (15 min max)' : chargingState.phase === 'starting' ? 'Checking charging mode…' : 'Turning off charging mode…'}</Text>
          {chargingState.phase !== 'stopping' && <Button title="Turn off charging mode" onPress={() => charging.stop('Charging mode ended.')} />}
        </View>}
        {wakeActive && <View style={styles.voiceSession}>
          <Text accessibilityLiveRegion="polite" style={styles.subheading}>Hey Buddy armed</Text>
          <Text accessibilityLiveRegion="polite">{wakeState.phase === 'handoff' ? 'Wake phrase detected. Wait for voice chat…' : wakeState.phase === 'waiting' ? 'Preparing to listen…' : voiceState.phase === 'permission' ? 'Checking microphone…' : voiceState.phase === 'starting' ? 'Starting speech engine…' : 'Say “Hey Buddy” by itself.'}</Text>
          <Button tone="danger" title="Disarm Hey Buddy" onPress={() => wake.stop('Wake word disarmed.')} />
        </View>}
        {conversationActive && <View style={styles.voiceSession}>
          <Text accessibilityLiveRegion="polite" style={styles.subheading}>Voice chat · {conversationState.turns}/{MAX_VOICE_TURNS}</Text>
          <Text accessibilityLiveRegion="polite" style={styles.muted}>{conversationState.phase === 'listening' ? voiceState.phase === 'permission' ? 'Checking microphone…' : voiceState.phase === 'starting' ? 'Starting speech engine…' : voiceState.phase === 'finishing' ? 'Finishing speech…' : voiceState.phase === 'cancelling' ? 'Stopping microphone…' : 'Listening…' : conversationState.phase === 'processing' ? 'Waiting for Buddy…' : conversationState.phase === 'speaking' ? 'Buddy is speaking…' : 'Preparing to listen…'}</Text>
          {conversationState.phase === 'listening' && voiceState.phase === 'listening' && <View style={styles.row}>
            <Text style={styles.flexItem}>Allow action proposals this turn</Text>
            <Switch accessibilityLabel="Allow action proposals for this spoken turn" value={conversationState.allowActions} onValueChange={value => conversation.authorizeNextTurn(value)} />
          </View>}
          <View style={styles.row}>
            {conversationState.phase === 'listening' && voiceState.phase === 'listening' && <Button title="Finish speaking" onPress={() => voice.stopDictation()} />}
            {conversationState.phase === 'speaking' && <Button title="Interrupt reply" onPress={() => void conversation.interrupt()} />}
            <Button tone="danger" title="End voice chat" onPress={() => conversation.end('Voice conversation ended. An already sent message may still finish.')} />
          </View>
        </View>}
        {voiceBusy && !conversationActive && !wakeActive && <View style={styles.row}>
          <Text style={styles.flexItem} accessibilityLiveRegion="polite">{voiceState.phase === 'listening' ? 'Listening…' : voiceState.phase === 'speaking' ? 'Reading aloud…' : voiceState.phase === 'starting' ? 'Starting speech engine…' : voiceState.phase === 'permission' ? 'Checking microphone…' : voiceState.phase === 'finishing' ? 'Finishing speech…' : voiceState.phase === 'cancelling' ? 'Stopping voice…' : 'Voice working…'}</Text>
          {voiceState.phase === 'listening' && <Button title="Finish" onPress={() => voice.stopDictation()} />}
          <Button title="Cancel" accessibilityLabel="Cancel voice" onPress={() => void voice.cancel()} />
        </View>}
        {!keyboardOpen && !voiceBusy && !conversationActive && !wakeActive && <View style={styles.row}>
          <Button title="Commands" disabled={busy || !!pending} onPress={() => openPanel('tools')} />
          <Button title="Voice" disabled={busy} onPress={() => openPanel('voice')} />
          <Button title="Options" disabled={busy} onPress={() => openPanel('options')} />
        </View>}
        {pending && !prefsBusy && (!pendingAuthorized()||!mayRetryWithPreferences(pending, prefs, false)) && <Notice text="The original request used memory or action consent that is now off. Discard the retry and refresh history before sending a new request." />}
        <Text style={styles.consent} accessibilityLiveRegion="polite">{prefsBusy ? "Saving preferences… · " : ""}{consentSummary(conversationActive ? false : useMemory, conversationActive ? conversationState.allowActions : allowActions)}</Text>
        {!conversationActive && !wakeActive && <View style={styles.composerRow}>
          <TextInput style={[styles.input, styles.composer]} accessibilityLabel="Message" placeholder="Message Buddy" multiline maxLength={MAX_DRAFT} value={draft} editable={!busy && !pending && !voiceBusy && !conversationActive} onChangeText={value => { voiceLaunch.current++; setVoiceLaunchNotice(''); setDraft(value); }} />
          <Button tone="primary" title={pending ? 'Retry' : 'Send'} accessibilityLabel={pending ? 'Retry same request' : 'Send message'} disabled={conversationActive || (pending ? !pendingAuthorized() || !mayRetryWithPreferences(pending, prefs, prefsBusy) : prefsBusy) || !canSendMessage({ historyReady, busy, voiceBusy, hasMore: next !== null, pending: !!pending, draft })} onPress={() => { Keyboard.dismiss(); void send(); }} />
        </View>}
      </View>
      </View>
    </View>
    <Modal visible={panel !== null} animationType="slide" onRequestClose={() => setPanel(null)}>
      <SafeAreaProvider><PageScroll allEdges>
        <Text accessibilityRole="header" style={styles.heading}>{panel === 'tools' ? 'Commands & connections' : panel === 'voice' ? 'Voice' : 'Message options'}</Text>
        {panel === 'tools' && <>
          <Text>Choose an editable command. Nothing runs until you send it. Action proposals require opt-in in Options and approval. Web search sends the public query and retrieved excerpts to configured services; do not include private information.</Text>
          {Platform.OS === 'android' && <Button title="Call a contact" onPress={() => chooseCommand('Buddy, call ')} />}
          {chatCommands.map(command => <Button key={command.label} title={command.label} onPress={() => chooseCommand(command.draft)} />)}
          <Text accessibilityRole="header" style={styles.subheading}>Connections</Text>
          {([{ label: 'Gmail', screen: 'Gmail' }, { label: 'Calendar', screen: 'Calendar' }, { label: 'Job sources', screen: 'JobDiscovery' }, { label: 'Daily briefing', screen: 'Briefings' }, { label: 'Push notifications', screen: 'Notifications' }] as const).map((item, i) =>
            <NavRow key={item.screen} title={item.label} detail={connections[i] ?? 'Checking…'} onPress={() => openTool(item.screen)} />)}
          <Button title="Job monitoring" onPress={() => openTool('JobMonitoring')} />
          <Button title="Review approvals" onPress={() => openTool('Approvals')} />
        </>}
        {panel === 'voice' && <>
          <Text style={styles.subheading}>Speech recognition</Text>
          <Text>{voiceInfo ? 'Microphone: ' + (voiceInfo.microphone ? 'Allowed' : 'Not allowed') + ' · Offline service: ' + (voiceInfo.offline ? 'Available' : 'Unavailable') + ' · System: ' + (voiceInfo.system ? 'Available' : 'Unavailable') + ' · English: ' + voiceInfo.language : 'Checking speech services…'}</Text>
          <Text>English language</Text>
          <View style={styles.row}>{(['device', 'en-IN', 'en-US', 'en-GB'] as const).map(language => <Button key={language}
            title={language === 'device' ? 'Device default' : language === 'en-IN' ? 'India' : language === 'en-US' ? 'US' : 'UK'}
            tone={voiceLanguage === language ? 'primary' : undefined} disabled={voiceBusy || conversationActive || wakeActive || prefsBusy} onPress={() => setPrefs({ voiceLanguage: language })} />)}</View>
          <Text style={styles.muted}>For an installed English (India) offline model, choose India. Offline listening never switches to internet recognition automatically.</Text>
          {assistantNative.available() && <Button title="Charging mode (optional)" disabled={chargingState.phase !== 'off' || busy || voiceBusy || conversationActive || wakeActive}
            onPress={() => { afterVoicePanel(enableCharging); }} />}
          <Button title="Arm Hey Buddy (optional)" disabled={busy || !!pending || !!draft.trim() || !historyReady || next !== null || voiceBusy || conversationActive || wakeActive || voiceInfo?.offline === false} onPress={() => { afterVoicePanel(armWakeWord); }} />
          <Text style={styles.muted}>Hands-free activation in this open chat only. Requires compatible offline speech recognition; use the controls below if unavailable.</Text>
          <Button tone="primary" title="Start voice conversation" disabled={busy || !!pending || !!draft.trim() || !historyReady || next !== null || voiceBusy || conversationActive || voiceInfo?.offline === false} onPress={() => { afterVoicePanel(() => startConversation(false)); }} />
          <Text style={styles.muted}>Alternates listening and spoken replies until you stop. You can interrupt a reply or speak “End voice chat”.</Text>
          {Platform.OS === 'android' && <Button title="Voice conversation (system speech)" disabled={busy || !!pending || !!draft.trim() || !historyReady || next !== null || voiceBusy || conversationActive || wakeActive || voiceInfo?.system === false} onPress={() => afterVoicePanel(() => startConversation(true))} />}
          <Button title="Speak and send" disabled={busy || !!pending || !!draft.trim() || !historyReady || next !== null} onPress={() => { afterVoicePanel(speakAndSend); }} />
          <Button title="Dictate (English)" disabled={busy || !!pending || draft.length >= MAX_DRAFT} onPress={() => {
            if (!focused.current || lock.current || pending) return;
            const generation = voiceGeneration.current;
            afterVoicePanel(() => { void voice.dictate(text => { if (focused.current && generation === voiceGeneration.current && AppState.currentState === 'active') setDraft(old => appendDictation(old, text)); }); });
          }} />
          {Platform.OS === 'android' && <Button title="System dictation (may use internet)" disabled={busy || !!pending || voiceBusy} onPress={() => afterVoicePanel(() => {
            const generation = voiceGeneration.current;
            Alert.alert('Use system speech recognition?', 'Your Android speech provider may send audio to its servers. Buddy will put the transcript in your draft for review, not send it automatically. This does not enable background listening or Hey Buddy.', [
              { text: 'Cancel', style: 'cancel' },
              { text: 'Dictate', onPress: () => afterVoicePanel(() => {
                if (generation !== voiceGeneration.current || !focused.current || lock.current) return;
                void voice.dictate(text => { if (focused.current && generation === voiceGeneration.current && AppState.currentState === 'active') setDraft(old => appendDictation(old, text)); }, 'network');
              }) }
            ]);
          })} />}
          <Button title="Read latest reply" disabled={busy || !latestResponse || next !== null} onPress={() => {
            if (!latestResponse) return;
            const generation = voiceGeneration.current;
            setPanel(null);
            Alert.alert('Read reply aloud?', 'Your device speech engine may use network processing. Private text may be audible to others. Only the first ' + MAX_READ_ALOUD + ' characters (or the device limit) are read.', [
              { text: 'Cancel', style: 'cancel' },
              { text: 'Read aloud', onPress: () => { if (focused.current && !lock.current && generation === voiceGeneration.current && AppState.currentState === 'active') void voice.speak(latestResponse.content); } }
            ]);
          }} />
        </>}
        {panel === 'options' && <>
          <Text>Preferences are saved securely on this device for this signed-in account and survive app restarts. Sign-out clears them. Actions permit proposals; each action still requires approval. Turning Actions or Memory off invalidates the matching active grant. Continuous voice and locked-screen permissions remain separate.</Text>
          <Notice text={prefsError} />
          <Busy visible={prefsBusy} label="Saving preferences…" />
          <View style={styles.options}>
            <View style={styles.row}><Text style={{ flex: 1 }}>Use matching saved memories (shared with the configured AI provider)</Text>
              <Switch accessibilityLabel="Use saved memories" value={useMemory} disabled={busy || prefsBusy} onValueChange={setUseMemory} /></View>
            <View style={styles.row}><Text style={{ flex: 1 }}>Allow action proposals (review required)</Text>
              <Switch accessibilityLabel="Allow action proposals" value={allowActions} disabled={busy || prefsBusy} onValueChange={setAllowActions} /></View>
          </View>
          <Button title="Review approvals" onPress={() => openTool('Approvals')} />
          <Button title="Refresh messages" disabled={busy} onPress={() => { setPanel(null); void load(); }} />
        </>}
        <Button tone="primary" title="Done" onPress={() => setPanel(null)} />
      </PageScroll></SafeAreaProvider>
    </Modal>
  </SafeAreaView>;
}

export default function App() {
  const [user, setUser] = useState<Account | null>(null);
  const [ready, setReady] = useState(false);
  const entryAccount = useRef<string | null>(null);
  entryAccount.current = ready ? user?.id ?? null : null;
  const handoff = useRef(new WakeHandoff()).current;
  const entryBusy = useRef(false);
  const entryQueued = useRef(false);
  const lastRouteKey = useRef<string | undefined>(undefined);
  const [error, setError] = useState('');
  const pushRef = useRef<PushManager | null>(null);
  const [chatPrefs, setChatPrefs] = useState<PreferenceState>({ owner: null, prefs: defaultPreferences(), busy: false, error: '' });
  const preferenceApi = useRef<BuddyApi | null>(null);
  const previousPrefs=useRef<PreferenceState|null>(null);
  const [preferences] = useState(() => new PreferencesController(preferenceStorage, preferenceOrigin(), state => {
    const prior=previousPrefs.current;previousPrefs.current=state;
    setVoiceLanguage(state.prefs.voiceLanguage);setChatPrefs(state);
    if(state.owner&&prior?.owner===state.owner){
      for(const [scope,withdrawn] of [['actions',prior.prefs.allowActions&&!state.prefs.allowActions],['memory',prior.prefs.useMemory&&!state.prefs.useMemory]] as const){
        if(!withdrawn)continue;
        const api=preferenceApi.current;
        if(scope==='actions')void assistantNative.revokePrivateAlarmEdits(state.owner).catch(()=>undefined);
        else void assistantNative.revokePrivateMemory(state.owner).catch(()=>undefined);
        void api?.revokeConsent(scope).catch(()=>undefined);
      }
    }
  }, () => {
    void preferenceApi.current?.invalidatePreferenceSession().catch(() => undefined);
  }));
  const callerRef = useRef<CallerAnnouncementsController | null>(null);
  const [caller, setCaller] = useState<CallerAnnouncementsController | null>(null);
  const [push, setPush] = useState<PushManager | null>(null);
  const [api] = useState(() => {
    try { return createApi(() => { entryAccount.current = null; void preferences.close().catch(() => undefined); void assistantNative.reconcileWake(null).catch(() => undefined); void telephony.revokeIncomingVoice().catch(() => undefined); void briefingAlarm.reconcile(null).catch(() => undefined); void eventAlarm.reconcile(null).catch(() => undefined); void pushRef.current?.signOut(); callerRef.current?.close(); setUser(null); setError('Session expired. Please sign in again.'); }, () => preferences.close()); }
    catch { return null; }
  });
  preferenceApi.current = api;
  useEffect(() => {
    if (!api) { setReady(true); return; }
    void api.restore().then(async account => { if (account) await preferences.open(account.id, true); setUser(account); }).catch(e => setError(errorText(e))).finally(() => setReady(true));
  }, [api]);
  useEffect(() => {
    if (!api || !user) { setPush(null); return; }
    const manager = new PushManager(api, createPushStorage(user.id), pushNative, user.id, event => {
      if (event?.kind === 'test') return;
      if (event?.kind !== 'briefing_voice') { if (!event?.opened) Alert.alert('Buddy', 'You have a Buddy notification.'); return; }
      const open = () => {
        if (pushRef.current !== manager || !nav.isReady() || AppState.currentState !== 'active') return;
        nav.navigate('Briefings', { invite: Crypto.randomUUID(), alarm: undefined });
      };
      if (event.opened && nav.isReady() && AppState.currentState === 'active') open();
      else Alert.alert('Buddy briefing ready', 'Open Buddy to answer and listen.', [{ text: 'Dismiss', style: 'cancel' }, { text: 'Open briefing', onPress: open }]);
    });
    pushRef.current = manager; setPush(manager);
    void manager.sync().catch(() => undefined);
    const subscription = AppState.addEventListener('change', state => {
      if (state === 'active') void manager.sync().catch(() => undefined);
    });
    return () => { subscription.remove(); manager.close(); if (pushRef.current === manager) pushRef.current = null; };
  }, [api, user]);
  useEffect(() => {
    if (!user) { setCaller(null); return; }
    const manager = new CallerAnnouncementsController(callerNative, {
      idle: () => voice.snapshot().phase === 'idle',
      speak: text => { void voice.speak(text, 'caller'); },
      cancel: () => { void voice.cancelCaller(); }
    });
    callerRef.current = manager; setCaller(manager);
    const subscription = AppState.addEventListener('change', state => {
      if (state !== 'active') manager.background();
      else void manager.status().catch(() => undefined);
    });
    return () => { subscription.remove(); manager.close(); if (callerRef.current === manager) callerRef.current = null; };
  }, [user]);
  const openAssistantEntry = useCallback(async () => {
    const account = entryAccount.current;
    if (!account || !nav.isReady() || AppState.currentState !== 'active') return;
    if (entryBusy.current) { entryQueued.current = true; return; }
    entryBusy.current = true;
    const current = () => entryAccount.current === account && nav.isReady() && AppState.currentState === 'active';
    try {
      do {
        entryQueued.current = false;
        if (!current()) break;
        const valid = handoff.begin();
        const alarm = await briefingAlarm.consume(account);
        if (!current() || !valid()) continue;
        if (alarm && current()) {
          nav.navigate('Briefings', { invite: undefined, alarm });
          break;
        }
        const privateDraft = await assistantNative.privateVoiceDraft(account);
        if (!current() || !valid()) continue;
        if (privateDraft && api) {
          const routeKey = nav.getCurrentRoute()?.key;
          try {
            const item = await api.createConversation();
            if (valid() && current() && nav.getCurrentRoute()?.key === routeKey) {
              // Ordinary editable draft, not a voice auto-start or a tool approval.
              nav.navigate('Chat', { id: item.id, title: item.title, initialDraft: privateDraft });
            }
          } catch { if (valid() && current()) nav.navigate('HandsFree'); }
          break;
        }
        const mode = await assistantNative.entryMode(account);
        if (!current() || !valid()) continue;
        if (mode === 'handsfree') nav.navigate('HandsFree');
        else if (mode === 'voice' && api) {
          // Keep a short handoff deadline through network and history load.
          // Changes to route/account/foreground invalidate the automatic start.
          const until = Date.now() + 15000;
          const routeKey = nav.getCurrentRoute()?.key;
          try {
            const item = await api.createConversation();
            if (valid() && current() && nav.getCurrentRoute()?.key === routeKey) {
              if (Date.now() < until) nav.navigate('Chat', { id: item.id, title: item.title, wakeVoiceUntil: until });
              else nav.navigate('Chat', { id: item.id, title: item.title, initialVoice: true });
            }
          } catch {
            if (valid() && current() && nav.getCurrentRoute()?.key === routeKey) nav.navigate('HandsFree');
          }
        }
      } while (entryQueued.current && current());
    } catch { /* Missing or unsupported native module: no automatic action. */ }
    finally { entryBusy.current = false; entryQueued.current = false; }
  }, [api, handoff]);
  useEffect(() => {
    if (!user) return;
    const off = assistantNative.onEntry(() => { void openAssistantEntry(); });
    const sub = AppState.addEventListener('change', state => { if (state === 'active') void openAssistantEntry(); else handoff.invalidate(); });
    void openAssistantEntry();
    return () => { handoff.invalidate(); off(); sub.remove(); };
  }, [user, openAssistantEntry, handoff]);
  useEffect(() => {
    if (!ready || !api) return;
    const owner = user?.id ?? null;
    let active = true;
    const sync = async () => {
      try {
        const current = () => active && entryAccount.current === owner;
        if (!current()) return;
        if (!owner) await pushNative.clearReceipts?.().catch(() => undefined);
        if (!current()) return;
        await assistantNative.reconcileWake(owner).catch(() => undefined);
        if (!current()) return;
        await eventAlarm.reconcile(owner).catch(() => undefined);
        if (!current()) return;
        await briefingAlarm.reconcile(owner).catch(() => undefined);
        if (!owner || !active || entryAccount.current !== owner) return;
        await Promise.all([
          briefingAlarm.refreshFromServer(owner, () => api.briefingSettings(), current),
          eventAlarm.refreshCalendar(owner,(connection,ids)=>api.calendarAlarmStatus(connection,ids),()=>current() && AppState.currentState==='active')
            .then(()=>eventAlarm.renewBackgroundWatch(owner,api,()=>current() && AppState.currentState==='active'))
        ]);
      } catch { /* Keep bounded native schedule when offline; no private data in alarms. */ }
    };
    void sync();
    const subscription = AppState.addEventListener('change', state => { if (state === 'active') void sync(); });
    return () => { active = false; subscription.remove(); };
  }, [api, ready, user]);
  const logout = async () => {
    if (!api) return;
    callerRef.current?.close();
    entryAccount.current = null;
    setReady(false);
    const clearingPreferences = preferences.close().then(() => true, () => false);
    try {
      await assistantNative.reconcileWake(null).catch(() => undefined);
      await telephony.revokeIncomingVoice().catch(() => undefined);
      await eventAlarm.reconcile(null).catch(() => undefined);
      await briefingAlarm.reconcile(null).catch(() => undefined);
      const stopping = pushRef.current?.signOut();
      const revoked = await api.logout();
      if (stopping) await Promise.race([stopping, new Promise<void>(resolve => setTimeout(resolve, 5000))]);
      const cleared = await clearingPreferences;
      setError(!cleared ? 'Signed out, but device preference cleanup failed. New sign-in starts with memory and actions off.' : revoked ? '' : 'Signed out locally; server revocation could not be confirmed. Disable alerts in device settings if needed.');
    }
    catch { setError('Secure storage could not be cleared. Check device settings before signing in again.'); }
    finally { setUser(null); setReady(true); }
  };
  return <SafeAreaProvider>
    <StatusBar barStyle="dark-content" />
    {!ready ? <SafeAreaView style={styles.center}><ActivityIndicator accessibilityLabel="Restoring session" /></SafeAreaView> :
     !api ? <SafeAreaView style={styles.center}><Notice text="Configure EXPO_PUBLIC_API_URL and restart the app. Release builds require HTTPS." /></SafeAreaView> :
     !user ? <Auth api={api} onLogin={u => { setReady(false); setError(''); void preferences.open(u.id, false).then(() => { setUser(u); setReady(true); }); }} initialError={error} /> :
      <NavigationContainer ref={nav} onReady={() => { lastRouteKey.current = nav.getCurrentRoute()?.key; void openAssistantEntry(); }}
        onStateChange={() => {
          const key = nav.getCurrentRoute()?.key;
          if (lastRouteKey.current !== key) handoff.invalidate();
          lastRouteKey.current = key;
        }} theme={{ ...DefaultTheme, colors: { ...DefaultTheme.colors, primary: palette.primary, background: palette.background, card: palette.surface, text: palette.ink, border: palette.border } }}>
        <Stack.Navigator screenOptions={{ headerTintColor: palette.ink, headerTitleStyle: { fontWeight: '700' }, contentStyle: { backgroundColor: palette.background } }}>
          <Stack.Screen name="Conversations" options={{ title: "Buddy" }}>{props => <Conversations {...props} api={api} />}</Stack.Screen>
          <Stack.Screen name="Tools" component={Tools} />
          <Stack.Screen name="HandsFree" options={{ title: 'Hands-free assistant' }}>{({ navigation, route }) => <HandsFreeScreen api={api} owner={user.id} memoryAllowed={chatPrefs.owner === user.id && !chatPrefs.busy && chatPrefs.prefs.useMemory} actionsAllowed={chatPrefs.owner === user.id && !chatPrefs.busy && chatPrefs.prefs.allowActions} resumeKey={route.params?.resumeWake} resumeUntil={route.params?.resumeUntil}
            openChats={() => navigation.navigate('Conversations')}
            startChat={async () => {
              const account = entryAccount.current;
              if (!account || !navigation.isFocused() || AppState.currentState !== 'active') return;
              const item = await api.createConversation();
              if (entryAccount.current === account && navigation.isFocused() && AppState.currentState === 'active')
                navigation.navigate('Chat', { id: item.id, title: item.title, initialVoice: true });
            }} />}</Stack.Screen>
          <Stack.Screen name="IncomingCallControl" component={IncomingCallControlScreen} options={{ title: "Voice call control" }} />
          <Stack.Screen name="CallerRules" options={{ title: "Caller management rules" }}>{({ navigation }) => caller ? <CallerRulesScreen manager={caller} openAnnouncements={() => navigation.navigate('CallerAnnouncements')} /> : <ActivityIndicator />}</Stack.Screen>
          <Stack.Screen name="CallerAnnouncements" options={{ title: "Caller announcements" }}>{() => caller ? <CallerAnnouncementsScreen manager={caller} /> : <ActivityIndicator />}</Stack.Screen>
          <Stack.Screen name="Contacts" options={{ title: "Call contacts" }}>{({ route }) => <ContactsScreen initialName={route.params?.initialName} />}</Stack.Screen>
          <Stack.Screen name="Settings">{props => <Settings {...props} user={user} logout={logout} preferences={chatPrefs.owner === user.id ? chatPrefs : { owner: null, prefs: defaultPreferences(), busy: true, error: "" }} update={patch => { void preferences.change(user.id, patch); }} />}</Stack.Screen>
          <Stack.Screen name="Notifications">{() => push ? <NotificationsScreen manager={push} /> : <ActivityIndicator />}</Stack.Screen>
          <Stack.Screen name="Approvals">{() => <ApprovalsScreen api={api} owner={user.id} isCurrentOwner={() => entryAccount.current === user.id} />}</Stack.Screen>
          <Stack.Screen name="Memory" options={{ title: "Saved memory" }}>{() => <MemoryScreen api={api} />}</Stack.Screen>
          <Stack.Screen name="Briefings" options={{ title: "Daily briefing" }}>{({ route, navigation }) => <BriefingsScreen api={api} owner={user.id} alarm={route.params?.alarm} invite={route.params?.invite} isCurrentOwner={() => entryAccount.current === user.id} openChat={async (question, conversationId, current) => {
            const account = user.id;
            if (!current() || entryAccount.current !== account || !navigation.isFocused() || AppState.currentState !== 'active') return;
            const item = conversationId ? { id: conversationId, title: 'Briefing follow-up' } : await api.createConversation();
            if (current() && entryAccount.current === account && navigation.isFocused() && AppState.currentState === 'active')
              navigation.navigate('Chat', { id: item.id, title: item.title, initialDraft: question });
          }} />}</Stack.Screen>
          <Stack.Screen name="JobMonitoring" options={{ title: "Job monitoring" }}>{({ navigation }) => <JobMonitoringScreen api={api} openHistory={() => navigation.navigate('JobDiscovery')} />}</Stack.Screen>
          <Stack.Screen name="JobDiscovery" options={{ title: "Job discovery" }}>{({ navigation }) => <JobDiscoveryScreen api={api} prepare={(jobKey, jobTitle) => navigation.navigate('Applications', { jobKey, jobTitle })} />}</Stack.Screen>
          <Stack.Screen name="Applications" options={{ title: "Job applications" }}>{({ route }) => <ApplicationsScreen api={api} jobKey={route.params?.jobKey} jobTitle={route.params?.jobTitle} />}</Stack.Screen>
          <Stack.Screen name="Calendar" options={{ title: "Calendar & alarms" }}>{() => <CalendarScreen api={api} owner={user.id} isCurrentOwner={() => entryAccount.current === user.id} />}</Stack.Screen>
          <Stack.Screen name="Gmail">{() => <GmailScreen api={api} owner={user.id} isCurrentOwner={() => entryAccount.current === user.id} />}</Stack.Screen>
          <Stack.Screen name="Chat" getId={({ params }) => params.id} options={({ route }) => ({ title: route.params.title })}>{props => <Chat key={props.route.params.id} {...props} api={api} owner={user.id} isCurrentOwner={()=>entryAccount.current===user.id} prefs={chatPrefs.owner === user.id ? chatPrefs.prefs : defaultPreferences()} prefsBusy={chatPrefs.owner !== user.id || chatPrefs.busy} prefsError={chatPrefs.owner === user.id ? chatPrefs.error : ''} setPrefs={patch => { void preferences.change(user.id, patch); }} />}</Stack.Screen>
        </Stack.Navigator>
      </NavigationContainer>}
  </SafeAreaProvider>;
}

const styles = StyleSheet.create({
  screen: { flex: 1, padding: 16, backgroundColor: palette.background, gap: 12 },
  center: { flex: 1, backgroundColor: palette.background, justifyContent: 'center', padding: 24, gap: 12 },
  auth: { flexGrow: 1, justifyContent: 'center', padding: 24, gap: 12, maxWidth: 560, width: '100%', alignSelf: 'center' },
  chatRoot: { flex: 1, backgroundColor: palette.background },
  chatBody: { flex: 1, minHeight: 0 },
  chatContent: { padding: 12, gap: 6, flexGrow: 1 },
  chatEmpty: { flex: 1, justifyContent: 'center', alignItems: 'center', padding: 20 },
  chatFooter: { gap: 8 },
  voiceSession: { gap: 6, padding: 10, borderRadius: 12, borderWidth: 1, borderColor: palette.border, backgroundColor: palette.primarySoft },
  composerArea: { paddingHorizontal: 12, paddingVertical: 8, gap: 6, flexShrink: 0, backgroundColor: palette.surface, borderTopWidth: 1, borderColor: palette.border },
  consent: { fontSize: 12, color: palette.muted, lineHeight: 16 },
  homeHeader: { gap: 12, paddingBottom: 12 },
  listContent: { paddingBottom: 24, gap: 8 },
  flexItem: { flex: 1, minWidth: 100 },
  options: { backgroundColor: palette.surface, padding: 12, borderRadius: 12, gap: 8, borderWidth: 1, borderColor: palette.border },
  heading: { fontSize: 28, lineHeight: 36, fontWeight: '700', color: palette.ink },
  subheading: { fontSize: 20, lineHeight: 28, fontWeight: '700', color: palette.ink },
  input: { borderWidth: 1, borderColor: palette.border, borderRadius: 8, padding: 12, color: '#0f172a', fontSize: 16 },
  error: { color: '#991b1b', fontSize: 14 },
  muted: { color: palette.muted, paddingVertical: 16 },
  row: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 8 },
  account: { paddingVertical: 8, color: palette.muted },
  listItem: { borderWidth: 1, borderColor: palette.border, backgroundColor: palette.surface, borderRadius: 12, padding: 10, gap: 8, flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', minHeight: 64 },
  date: { fontSize: 12, color: palette.muted, fontWeight: '400' },
  messageList: { flex: 1, minHeight: 0 },
  composerRow: { flexDirection: 'row', alignItems: 'flex-end', gap: 8, flexShrink: 0 },
  listTitle: { flex: 1, minWidth: 120, paddingVertical: 16, color: palette.ink, fontSize: 16, fontWeight: '600' },
  bubble: { gap: 6, marginVertical: 4, padding: 14, borderRadius: 16, maxWidth: '90%', borderWidth: 1, borderColor: palette.border },
  user: { backgroundColor: palette.primarySoft, alignSelf: 'flex-end' },
  assistant: { backgroundColor: palette.surface, alignSelf: 'flex-start' },
  role: { fontSize: 12, fontWeight: '600', color: '#334155', marginBottom: 4 },
  message: { color: palette.ink, fontSize: 16, lineHeight: 24 },
  composer: { flex: 1, minWidth: 0, minHeight: 52, maxHeight: 96, textAlignVertical: 'top' }
});
