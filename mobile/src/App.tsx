import React, { useEffect, useState, useCallback, useRef } from 'react';
import { ActivityIndicator, Alert, AppState, FlatList, Keyboard, KeyboardAvoidingView, Modal, Platform, StatusBar, StyleSheet, View } from 'react-native';
import { DefaultTheme, NavigationContainer, createNavigationContainerRef, useFocusEffect } from '@react-navigation/native';
import { createNativeStackNavigator, type NativeStackScreenProps } from '@react-navigation/native-stack';
import { SafeAreaProvider, SafeAreaView } from 'react-native-safe-area-context';
import * as Crypto from 'expo-crypto';
import { ApiError, type Account, type BuddyApi, type ChatInput, type Conversation, type Message } from './api';
import { createApi } from './session';
import GmailScreen from './GmailScreen';
import { PushManager } from './push-manager';
import { pushNative, createPushStorage } from './native-push';
import ApplicationsScreen from './ApplicationsScreen';
import JobMonitoringScreen from './JobMonitoringScreen';
import JobDiscoveryScreen from './JobDiscoveryScreen';
import CalendarScreen from './CalendarScreen';
import ApprovalsScreen from './ApprovalsScreen';
import MemoryScreen from './MemoryScreen';
import BriefingsScreen from './BriefingsScreen';
import NotificationsScreen from './NotificationsScreen';
import { voice } from './native-voice';
import { appendDictation, mayReadVoiceReply, MAX_DRAFT, MAX_READ_ALOUD } from './voice';
import { Button, Busy, NavRow, Notice, PageScroll, Switch, Text, TextInput } from './ui';
import { MarkdownMessage } from './MarkdownMessage';
import { canSendMessage, consentSummary, palette } from './ux';

type Routes = { Tools: undefined; Settings: undefined; JobMonitoring: undefined; Applications: { jobKey?: string; jobTitle?: string } | undefined; JobDiscovery: undefined; Calendar: undefined; Approvals: undefined; Memory: undefined; Briefings: { invite?: string } | undefined; Notifications: undefined; Gmail: undefined; Conversations: undefined; Chat: { id: string; title: string; initialDraft?: string } };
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
        <Button title="Rename" accessibilityLabel={'Rename ' + item.title} onPress={() => { setRenaming(item); setTitleDraft(item.title === 'New conversation' ? '' : item.title); setRenameError(''); }} disabled={busy} />
        <Button tone="danger" title="Delete" accessibilityLabel={'Delete ' + item.title} onPress={() => remove(item)} disabled={busy} />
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
    <NavRow title="Calendar" detail="View upcoming events, read-only" onPress={() => navigation.navigate('Calendar')} />
    <Text style={styles.subheading} accessibilityRole="header">Job search</Text>
    <NavRow title="Discover jobs" detail="Explore permitted public job boards" onPress={() => navigation.navigate('JobDiscovery')} />
    <NavRow title="Job monitoring" detail="Configure scheduled discovery" onPress={() => navigation.navigate('JobMonitoring')} />
    <NavRow title="Applications" detail="Review drafts and manual handoffs" onPress={() => navigation.navigate('Applications')} />
    <Text style={styles.subheading} accessibilityRole="header">Review</Text>
    <NavRow title="Approvals" detail="Approve or reject proposed actions" onPress={() => navigation.navigate('Approvals')} />
  </PageScroll>;
}

function Settings({ user, logout, navigation }: { user: Account; logout: () => Promise<void> } & NativeStackScreenProps<Routes, 'Settings'>) {
  return <PageScroll>
    <Text style={styles.subheading} accessibilityRole="header">Account</Text>
    <Text selectable style={styles.account}>{user.email}</Text>
    <Text style={styles.subheading} accessibilityRole="header">Privacy and preferences</Text>
    <NavRow title="Notifications" detail="Manage device permission and test delivery" onPress={() => navigation.navigate('Notifications')} />
    <NavRow title="Saved memory" detail="Search, edit or delete your memories" onPress={() => navigation.navigate('Memory')} />
    <NavRow title="Approvals" detail="Review and control proposed actions" onPress={() => navigation.navigate('Approvals')} />
    <NavRow title="Gmail connection" detail="Manage read-only Google access" onPress={() => navigation.navigate('Gmail')} />
    <NavRow title="Calendar connection" detail="Manage read-only Calendar access" onPress={() => navigation.navigate('Calendar')} />
    <Button tone="danger" title="Sign out" onPress={() => Alert.alert('Sign out?', 'This clears the local session and requests server revocation.', [
      { text: 'Cancel', style: 'cancel' }, { text: 'Sign out', style: 'destructive', onPress: () => void logout() }
    ])} />
  </PageScroll>;
}

function Chat({ api, route, navigation }: { api: BuddyApi } & NativeStackScreenProps<Routes, 'Chat'>) {
  const id = route.params.id;
  const [messages, setMessages] = useState<Message[]>([]);
  const [historyReady, setHistoryReady] = useState(false);
  const [keyboardOpen, setKeyboardOpen] = useState(false);
  const [showOptions, setShowOptions] = useState(false);
  const [sending, setSending] = useState(false);
  const followEnd = useRef(true);
  const [next, setNext] = useState<number | null>(null);
  const [draft, setDraft] = useState(route.params.initialDraft ?? '');
  const [allowActions, setAllowActions] = useState(false);
  const [useMemory, setUseMemory] = useState(false);
  const [pending, setPending] = useState<ChatInput | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [voiceState, setVoiceState] = useState(voice.snapshot());
  const [commandTool, setCommandTool] = useState<'gmail' | 'calendar' | 'jobs' | 'briefing' | null>(null);
  const voiceGeneration = useRef(0);
  const focused = useRef(false);
  useFocusEffect(useCallback(() => {
    focused.current = true;
    const keyboardShow = Keyboard.addListener('keyboardDidShow', () => setKeyboardOpen(true));
    const keyboardHide = Keyboard.addListener('keyboardDidHide', () => setKeyboardOpen(false));
    const unsubscribe = voice.subscribe(setVoiceState);
    const appState = AppState.addEventListener('change', state => {
      // The permission dialog may briefly make iOS inactive; do not start until foreground.
      if (state === 'background' || (state !== 'active' && voice.snapshot().phase !== 'permission')) {
        voiceGeneration.current++;
        void voice.cancel();
      }
    });
    return () => { focused.current = false; voiceGeneration.current++; keyboardShow.remove(); keyboardHide.remove(); setKeyboardOpen(false); unsubscribe(); appState.remove(); void voice.cancel(); };
  }, [id]));
  const voiceBusy = voiceState.phase !== 'idle';
  const latestResponse = messages.filter(message => message.role === 'assistant').at(-1);
  const list = useRef<FlatList<Message>>(null);
  const lock = useRef(false);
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
  const send = async (spoken?: { text: string; generation: number }) => {
    const messageDraft = spoken?.text ?? draft;
    if (spoken && (!focused.current || AppState.currentState !== 'active' || spoken.generation !== voiceGeneration.current || pending)) return;
    if (lock.current || !canSendMessage({ historyReady, busy, voiceBusy: voice.snapshot().phase !== 'idle', hasMore: next !== null, pending: !!pending, draft: messageDraft })) return;
    lock.current = true; setBusy(true); setSending(true); setError(''); setCommandTool(null); followEnd.current = true;
    let spokenReply: string | undefined;
    const input = pending ?? { conversationId: id, requestId: Crypto.randomUUID(), message: messageDraft.trim(), useMemory, allowActions };
    setPending(input); setUseMemory(false); setAllowActions(false); setShowOptions(false);
    try {
      const result = await api.chat(input);
      if (result.run.status === 'completed') {
        setCommandTool(result.run.localCommand ?? null);
        if (spoken && !result.replayed) spokenReply = result.message?.content;
      }
      if (result.run.status === 'running') { setError('Still processing. Retry to check the same request.'); }
      else {
        setPending(null); setDraft('');
        if (result.run.status !== 'completed') setError('The response failed. You can send a new message.');
      }
      // Fetch the persisted history, not an optimistic duplicate.
      try { await read(messages.at(-1)?.sequence ?? 0); }
      catch { setHistoryReady(false); setError(result.run.status === 'running' ? 'Still processing. Retry the same request or refresh history.' : 'Request finished, but history could not be refreshed. Refresh before sending again.'); }
    } catch (e) { setError(errorText(e) + ' Retry checks the same request.'); }
    finally {
      lock.current = false; setBusy(false); setSending(false);
      if (spoken && spokenReply && mayReadVoiceReply({
        authorizedGeneration: spoken.generation, currentGeneration: voiceGeneration.current, focused: focused.current,
        foreground: AppState.currentState === 'active', completed: true, replayed: false,
        voiceIdle: voice.snapshot().phase === 'idle'
      })) void voice.speak(spokenReply);
    }
  };
  const speakAndSend = () => {
    if (!focused.current || lock.current || busy || pending || draft.trim() || !historyReady || next !== null || voice.snapshot().phase !== 'idle') return;
    const generation = voiceGeneration.current;
    Alert.alert('Speak and send?', 'Your next final transcript will be sent to Buddy immediately. A reply may be read aloud by your device speech engine, which may use network processing. Chat messages are saved; direct Gmail summary requests read connected inbox subjects and snippets locally. Action proposals still require review. Use Dictate instead to review your transcript first.', [
      { text: 'Cancel', style: 'cancel' },
      { text: 'Speak and send', onPress: () => {
        if (!focused.current || lock.current || AppState.currentState !== 'active' || generation !== voiceGeneration.current || voice.snapshot().phase !== 'idle') return;
        void voice.dictate(text => {
          if (!focused.current || AppState.currentState !== 'active' || generation !== voiceGeneration.current) return;
          setDraft(text);
          void send({ text, generation });
        });
      } }
    ]);
  };
  return <SafeAreaView edges={['bottom', 'left', 'right']} style={styles.screen}>
    <KeyboardAvoidingView style={styles.fill} behavior={Platform.OS === 'ios' ? 'padding' : undefined} keyboardVerticalOffset={Platform.OS === 'ios' ? 90 : 0}>
      <FlatList style={styles.messageList} ref={list} data={messages} keyExtractor={m => m.id} keyboardShouldPersistTaps="handled" keyboardDismissMode="on-drag"
        onLayout={() => { if (followEnd.current) list.current?.scrollToEnd({ animated: false }); }}
        onContentSizeChange={() => { if (followEnd.current) list.current?.scrollToEnd({ animated: false }); }}
        onScroll={event => { const { contentOffset, contentSize, layoutMeasurement } = event.nativeEvent; followEnd.current = contentSize.height - contentOffset.y - layoutMeasurement.height < 100; }} scrollEventThrottle={64}
        renderItem={({ item }) => <View style={[styles.bubble, item.role === 'user' ? styles.user : styles.assistant]}>
          <Text style={styles.role}>{item.role === 'user' ? 'You' : 'Buddy'}</Text>{item.role === 'assistant' ? <MarkdownMessage content={item.content} /> : <Text selectable style={styles.message}>{item.content}</Text>}
        </View>}
        ListEmptyComponent={!busy && historyReady && !error ? <Text style={styles.muted}>Start a conversation.</Text> : undefined}
        ListFooterComponent={next !== null ? <Button title="Load later messages" disabled={busy} onPress={() => void load(next)} /> : undefined}
      />
      {!keyboardOpen && <>
      <Busy visible={busy} label={sending ? "Waiting for Buddy…" : "Loading messages…"} />
      <Notice text={error} />
      {pending && <Button title="Discard retry" disabled={busy} onPress={() => Alert.alert('Discard retry?', 'The message may already have been saved. Reload history before sending again.', [
        { text: 'Cancel', style: 'cancel' }, { text: 'Discard', style: 'destructive', onPress: () => { setPending(null); setDraft(''); setHistoryReady(false); void load(); } }
      ])} />}
      <Button title={'Options · ' + consentSummary(pending ? !!pending.useMemory : useMemory, pending ? !!pending.allowActions : allowActions)}
        onPress={() => setShowOptions(true)} disabled={busy || voiceBusy} />
      <Modal visible={showOptions} animationType="slide" onRequestClose={() => setShowOptions(false)}>
        <SafeAreaProvider>
        <PageScroll allEdges>
          <Text accessibilityRole="header" style={styles.heading}>Message options</Text>
          <Text>These permissions apply only to the current message.</Text>
          <View style={styles.options}>
      <View style={styles.row}>
        <Text style={{ flex: 1 }}>Use matching saved memories for this message (shared with the configured AI provider)</Text>
        <Switch accessibilityLabel="Use saved memories for this message" value={pending ? !!pending.useMemory : useMemory} disabled={busy || !!pending} onValueChange={setUseMemory} />
      </View>
      <View style={styles.row}>
        <Text style={{ flex: 1 }}>Allow action proposals for this message (review required)</Text>
        <Switch accessibilityLabel="Allow action proposals" value={pending ? !!pending.allowActions : allowActions} disabled={busy || !!pending} onValueChange={setAllowActions} />
      </View>
      <Button title="Review approvals" disabled={busy} onPress={() => { setShowOptions(false); navigation.navigate('Approvals'); }} />
          </View>
          <Button tone="primary" title="Done" onPress={() => setShowOptions(false)} />
        </PageScroll>
        </SafeAreaProvider>
      </Modal>
      <Notice text={voiceState.error} />
      {commandTool && <Button title={'Open ' + ({ gmail: 'Gmail', calendar: 'Calendar', jobs: 'Discover jobs', briefing: 'Daily briefing' }[commandTool])}
        disabled={busy || voiceBusy} onPress={() => {
          if (commandTool === 'gmail') navigation.navigate('Gmail');
          else if (commandTool === 'calendar') navigation.navigate('Calendar');
          else if (commandTool === 'jobs') navigation.navigate('JobDiscovery');
          else navigation.navigate('Briefings');
        }} />}
      {commandTool === 'jobs' && <Button title="Open job monitoring" disabled={busy || voiceBusy} onPress={() => navigation.navigate('JobMonitoring')} />}
      {(commandTool === 'calendar' || commandTool === 'jobs') && <Button title="Review approvals" disabled={busy || voiceBusy} onPress={() => navigation.navigate('Approvals')} />}
      {!voiceBusy && <Button title="Speak to Buddy" accessibilityLabel="Speak and send a voice command" disabled={busy || !!pending || !!draft.trim() || !historyReady || next !== null} onPress={speakAndSend} />}
      {voiceBusy && <Text accessibilityLiveRegion="polite">{voiceState.phase === 'permission' ? 'Waiting for microphone permission…' : voiceState.phase === 'listening' ? 'Listening on device…' : voiceState.phase === 'finishing' ? 'Finishing dictation…' : voiceState.phase === 'speaking' ? 'Reading aloud…' : 'Stopping voice…'}</Text>}
      <View style={styles.row}>
        {voiceState.phase === 'listening' ?
          <Button title="Finish dictation" onPress={() => voice.stopDictation()} /> :
          <Button title="Dictate (English)" disabled={busy || voiceBusy || !!pending || draft.length >= MAX_DRAFT} onPress={() => {
            if (!focused.current || lock.current || pending) return;
            void voice.dictate(text => { if (focused.current) setDraft(old => appendDictation(old, text)); });
          }} />}
        {voiceBusy ? <Button title="Cancel" accessibilityLabel="Cancel voice" onPress={() => void voice.cancel()} /> :
          <Button title="Read latest reply" disabled={busy || !latestResponse || next !== null} onPress={() => {
            if (!latestResponse) return;
            Alert.alert('Read reply aloud?', 'Your device speech engine may use network processing. Private text may be audible to others. Only the first ' + MAX_READ_ALOUD + ' characters (or the device limit) are read.', [
              { text: 'Cancel', style: 'cancel' },
              { text: 'Read aloud', onPress: () => { if (focused.current && !lock.current) void voice.speak(latestResponse.content); } }
            ]);
          }} />}
      </View>
      </>}
      <View style={styles.composerRow}>
      <TextInput style={[styles.input, styles.composer]} onFocus={() => setKeyboardOpen(true)} accessibilityLabel="Message" placeholder="Message Buddy" multiline maxLength={MAX_DRAFT} value={draft} editable={!busy && !pending && !voiceBusy} onChangeText={setDraft} />
      <Button tone="primary" title={pending ? 'Retry same request' : 'Send'} disabled={!canSendMessage({ historyReady, busy, voiceBusy, hasMore: next !== null, pending: !!pending, draft })} onPress={() => { Keyboard.dismiss(); setKeyboardOpen(false); void send(); }} />
      </View>
      {!keyboardOpen && <Button title="Refresh messages" disabled={busy || voiceBusy} onPress={() => void load()} />}
    </KeyboardAvoidingView>
  </SafeAreaView>;
}

export default function App() {
  const [user, setUser] = useState<Account | null>(null);
  const [ready, setReady] = useState(false);
  const [error, setError] = useState('');
  const pushRef = useRef<PushManager | null>(null);
  const [push, setPush] = useState<PushManager | null>(null);
  const [api] = useState(() => {
    try { return createApi(() => { void pushRef.current?.signOut(); setUser(null); setError('Session expired. Please sign in again.'); }); }
    catch { return null; }
  });
  useEffect(() => {
    if (!api) { setReady(true); return; }
    void api.restore().then(setUser).catch(e => setError(errorText(e))).finally(() => setReady(true));
  }, [api]);
  useEffect(() => {
    if (!api || !user) { setPush(null); return; }
    const manager = new PushManager(api, createPushStorage(user.id), pushNative, user.id, event => {
      if (event?.kind !== 'briefing_voice') { Alert.alert('Buddy', 'You have a Buddy notification.'); return; }
      const open = () => {
        if (pushRef.current !== manager || !nav.isReady() || AppState.currentState !== 'active') return;
        nav.navigate('Briefings', { invite: Crypto.randomUUID() });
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
  const logout = async () => {
    if (!api) return;
    setReady(false);
    try {
      const stopping = pushRef.current?.signOut();
      const revoked = await api.logout();
      if (stopping) await Promise.race([stopping, new Promise<void>(resolve => setTimeout(resolve, 5000))]);
      setError(revoked ? '' : 'Signed out locally; server revocation could not be confirmed. Disable alerts in device settings if needed.');
    }
    catch { setError('Secure storage could not be cleared. Check device settings before signing in again.'); }
    finally { setUser(null); setReady(true); }
  };
  return <SafeAreaProvider>
    <StatusBar barStyle="dark-content" />
    {!ready ? <SafeAreaView style={styles.center}><ActivityIndicator accessibilityLabel="Restoring session" /></SafeAreaView> :
     !api ? <SafeAreaView style={styles.center}><Notice text="Configure EXPO_PUBLIC_API_URL and restart the app. Release builds require HTTPS." /></SafeAreaView> :
     !user ? <Auth api={api} onLogin={u => { setError(''); setUser(u); }} initialError={error} /> :
      <NavigationContainer ref={nav} theme={{ ...DefaultTheme, colors: { ...DefaultTheme.colors, primary: palette.primary, background: palette.background, card: palette.surface, text: palette.ink, border: palette.border } }}>
        <Stack.Navigator screenOptions={{ headerTintColor: palette.ink, headerTitleStyle: { fontWeight: '700' }, contentStyle: { backgroundColor: palette.background } }}>
          <Stack.Screen name="Conversations" options={{ title: "Buddy" }}>{props => <Conversations {...props} api={api} />}</Stack.Screen>
          <Stack.Screen name="Tools" component={Tools} />
          <Stack.Screen name="Settings">{props => <Settings {...props} user={user} logout={logout} />}</Stack.Screen>
          <Stack.Screen name="Notifications">{() => push ? <NotificationsScreen manager={push} /> : <ActivityIndicator />}</Stack.Screen>
          <Stack.Screen name="Approvals">{() => <ApprovalsScreen api={api} />}</Stack.Screen>
          <Stack.Screen name="Memory" options={{ title: "Saved memory" }}>{() => <MemoryScreen api={api} />}</Stack.Screen>
          <Stack.Screen name="Briefings" options={{ title: "Daily briefing" }}>{({ route, navigation }) => <BriefingsScreen api={api} invite={route.params?.invite} openChat={async question => {
            const item = await api.createConversation();
            if (navigation.isFocused() && AppState.currentState === 'active') navigation.navigate('Chat', { id: item.id, title: item.title, initialDraft: question });
          }} />}</Stack.Screen>
          <Stack.Screen name="JobMonitoring" options={{ title: "Job monitoring" }}>{({ navigation }) => <JobMonitoringScreen api={api} openHistory={() => navigation.navigate('JobDiscovery')} />}</Stack.Screen>
          <Stack.Screen name="JobDiscovery" options={{ title: "Job discovery" }}>{({ navigation }) => <JobDiscoveryScreen api={api} prepare={(jobKey, jobTitle) => navigation.navigate('Applications', { jobKey, jobTitle })} />}</Stack.Screen>
          <Stack.Screen name="Applications" options={{ title: "Job applications" }}>{({ route }) => <ApplicationsScreen api={api} jobKey={route.params?.jobKey} jobTitle={route.params?.jobTitle} />}</Stack.Screen>
          <Stack.Screen name="Calendar">{() => <CalendarScreen api={api} />}</Stack.Screen>
          <Stack.Screen name="Gmail">{() => <GmailScreen api={api} />}</Stack.Screen>
          <Stack.Screen name="Chat" options={({ route }) => ({ title: route.params.title })}>{props => <Chat {...props} api={api} />}</Stack.Screen>
        </Stack.Navigator>
      </NavigationContainer>}
  </SafeAreaProvider>;
}

const styles = StyleSheet.create({
  screen: { flex: 1, padding: 16, backgroundColor: palette.background, gap: 12 },
  center: { flex: 1, backgroundColor: palette.background, justifyContent: 'center', padding: 24, gap: 12 },
  auth: { flexGrow: 1, justifyContent: 'center', padding: 24, gap: 12, maxWidth: 560, width: '100%', alignSelf: 'center' },
  fill: { flex: 1, gap: 8 },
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
  bubble: { marginVertical: 4, padding: 14, borderRadius: 16, maxWidth: '90%', borderWidth: 1, borderColor: palette.border },
  user: { backgroundColor: palette.primarySoft, alignSelf: 'flex-end' },
  assistant: { backgroundColor: palette.surface, alignSelf: 'flex-start' },
  role: { fontSize: 12, fontWeight: '600', color: '#334155', marginBottom: 4 },
  message: { color: palette.ink, fontSize: 16, lineHeight: 24 },
  composer: { flex: 1, minWidth: 0, minHeight: 52, maxHeight: 96, textAlignVertical: 'top' }
});
