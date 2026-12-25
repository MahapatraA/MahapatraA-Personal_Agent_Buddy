import React, { useEffect, useState, useCallback, useRef } from 'react';
import { ActivityIndicator, Alert, AppState, Button, FlatList, KeyboardAvoidingView, Platform, StyleSheet, Switch, Text, TextInput, View } from 'react-native';
import { NavigationContainer, useFocusEffect } from '@react-navigation/native';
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
import { appendDictation, MAX_DRAFT, MAX_READ_ALOUD } from './voice';

type Routes = { JobMonitoring: undefined; Applications: { jobKey?: string; jobTitle?: string } | undefined; JobDiscovery: undefined; Calendar: undefined; Approvals: undefined; Memory: undefined; Briefings: undefined; Notifications: undefined; Gmail: undefined; Conversations: undefined; Chat: { id: string; title: string } };
const Stack = createNativeStackNavigator<Routes>();
const errorText = (error: unknown) => error instanceof ApiError ? error.message : 'Something went wrong. Please try again.';
function Notice({ text }: { text: string }) {
  return text ? <Text accessibilityRole="alert" style={styles.error}>{text}</Text> : null;
}

function Auth({ api, onLogin, initialError }: { api: BuddyApi; onLogin: (user: Account) => void; initialError: string }) {
  const [register, setRegister] = useState(false);
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(initialError);
  const submit = async () => {
    if (busy) return;
    if (!email.trim() || !password) { setError('Enter your email and password.'); return; }
    setBusy(true); setError('');
    try { const user = await api.signIn(email.trim(), password, register); setPassword(''); onLogin(user); }
    catch (e) { setError(errorText(e)); }
    finally { setBusy(false); }
  };
  return <SafeAreaView style={styles.center}>
    <Text style={styles.heading}>Buddy</Text>
    <Text style={styles.subheading}>{register ? 'Create account' : 'Sign in'}</Text>
    <TextInput style={styles.input} accessibilityLabel="Email" placeholder="Email" autoCapitalize="none" autoCorrect={false} keyboardType="email-address" autoComplete="email" value={email} onChangeText={setEmail} editable={!busy} />
    <TextInput style={styles.input} accessibilityLabel="Password" placeholder="Password" secureTextEntry autoCapitalize="none" autoComplete={register ? 'new-password' : 'current-password'} value={password} onChangeText={setPassword} editable={!busy} />
    <Notice text={error} />
    <Button title={busy ? 'Please wait…' : register ? 'Register' : 'Sign in'} onPress={() => void submit()} disabled={busy} />
    <Button title={register ? 'Already have an account? Sign in' : 'Create an account'} disabled={busy} onPress={() => { setRegister(!register); setPassword(''); setError(''); }} />
  </SafeAreaView>;
}

function Conversations({ api, user, logout, navigation }: { api: BuddyApi; user: Account; logout: () => Promise<void> } & NativeStackScreenProps<Routes, 'Conversations'>) {
  const [items, setItems] = useState<Conversation[]>([]);
  const [next, setNext] = useState<number | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const lock = useRef(false);
  const load = useCallback(async (offset = 0) => {
    if (lock.current) return;
    lock.current = true; setBusy(true); setError('');
    try {
      const page = await api.listConversations(offset);
      setItems(old => offset ? [...old, ...page.items.filter(item => !old.some(o => o.id === item.id))] : page.items);
      setNext(page.nextOffset);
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
    <View style={styles.row}><Text style={styles.account} numberOfLines={1}>{user.email}</Text><Button title="Sign out" onPress={() => void logout()} /></View>
    <Button title="Notifications" onPress={() => navigation.navigate('Notifications')} disabled={busy} />
    <Button title="Approvals" onPress={() => navigation.navigate('Approvals')} disabled={busy} />
    <Button title="Saved memory" onPress={() => navigation.navigate('Memory')} disabled={busy} />
    <Button title="Daily briefing" onPress={() => navigation.navigate('Briefings')} disabled={busy} />
    <Button title="Job applications" onPress={() => navigation.navigate('Applications')} disabled={busy} />
    <Button title="Job monitoring" onPress={() => navigation.navigate('JobMonitoring')} disabled={busy} />
    <Button title="Discover jobs" onPress={() => navigation.navigate('JobDiscovery')} disabled={busy} />
    <Button title="Calendar" onPress={() => navigation.navigate('Calendar')} disabled={busy} />
    <Button title="Gmail" onPress={() => navigation.navigate('Gmail')} disabled={busy} />
    <Button title="New conversation" onPress={() => void create()} disabled={busy} />
    <Notice text={error} />
    <FlatList data={items} keyExtractor={i => i.id} refreshing={busy} onRefresh={() => void load()}
      ListEmptyComponent={!busy ? <Text style={styles.muted}>No conversations yet.</Text> : undefined}
      renderItem={({ item }) => <View style={styles.listItem}>
        <Text accessibilityRole="button" onPress={() => navigation.navigate('Chat', { id: item.id, title: item.title })} style={styles.listTitle}>{item.title}</Text>
        <Button title="Delete" accessibilityLabel={'Delete ' + item.title} onPress={() => remove(item)} disabled={busy} />
      </View>}
      ListFooterComponent={next !== null ? <Button title="Load more" disabled={busy} onPress={() => void load(next)} /> : undefined}
    />
  </SafeAreaView>;
}

function Chat({ api, route, navigation }: { api: BuddyApi } & NativeStackScreenProps<Routes, 'Chat'>) {
  const id = route.params.id;
  const [messages, setMessages] = useState<Message[]>([]);
  const [next, setNext] = useState<number | null>(null);
  const [draft, setDraft] = useState('');
  const [allowActions, setAllowActions] = useState(false);
  const [useMemory, setUseMemory] = useState(false);
  const [pending, setPending] = useState<ChatInput | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [voiceState, setVoiceState] = useState(voice.snapshot());
  const focused = useRef(false);
  useFocusEffect(useCallback(() => {
    focused.current = true;
    const unsubscribe = voice.subscribe(setVoiceState);
    const appState = AppState.addEventListener('change', state => {
      // The permission dialog may briefly make iOS inactive; do not start until foreground.
      if (state === 'background' || (state !== 'active' && voice.snapshot().phase !== 'permission')) void voice.cancel();
    });
    return () => { focused.current = false; unsubscribe(); appState.remove(); void voice.cancel(); };
  }, [id]));
  const voiceBusy = voiceState.phase !== 'idle';
  const latestResponse = messages.filter(message => message.role === 'assistant').at(-1);
  const list = useRef<FlatList<Message>>(null);
  const lock = useRef(false);
  const read = useCallback(async (after = 0) => {
    const page = await api.listMessages(id, after);
    setMessages(old => after ? [...old, ...page.items.filter(item => !old.some(o => o.id === item.id))] : page.items);
    setNext(page.nextAfter);
  }, [api, id]);
  const load = useCallback(async (after = 0) => {
    if (lock.current) return;
    lock.current = true; setBusy(true); setError('');
    try { await read(after); } catch (e) { setError(errorText(e)); }
    finally { lock.current = false; setBusy(false); }
  }, [read]);
  useEffect(() => { void load(); }, [load]);
  const send = async () => {
    if (lock.current || voice.snapshot().phase !== 'idle' || next !== null || (!pending && !draft.trim())) return;
    lock.current = true; setBusy(true); setError('');
    const input = pending ?? { conversationId: id, requestId: Crypto.randomUUID(), message: draft.trim(), useMemory, allowActions };
    setPending(input); setUseMemory(false); setAllowActions(false);
    try {
      const result = await api.chat(input);
      if (result.run.status === 'running') { setError('Still processing. Retry to check the same request.'); }
      else {
        setPending(null); setDraft('');
        if (result.run.status !== 'completed') setError('The response failed. You can send a new message.');
      }
      // Fetch the persisted history, not an optimistic duplicate.
      await read(messages.at(-1)?.sequence ?? 0);
    } catch (e) { setError(errorText(e) + ' Retry checks the same request.'); }
    finally { lock.current = false; setBusy(false); }
  };
  return <SafeAreaView edges={['bottom', 'left', 'right']} style={styles.screen}>
    <KeyboardAvoidingView style={styles.fill} behavior={Platform.OS === 'ios' ? 'padding' : undefined} keyboardVerticalOffset={Platform.OS === 'ios' ? 90 : 0}>
      <FlatList ref={list} data={messages} keyExtractor={m => m.id} keyboardShouldPersistTaps="handled"
        onContentSizeChange={() => list.current?.scrollToEnd({ animated: false })}
        renderItem={({ item }) => <View style={[styles.bubble, item.role === 'user' ? styles.user : styles.assistant]}>
          <Text style={styles.role}>{item.role === 'user' ? 'You' : 'Buddy'}</Text><Text selectable style={styles.message}>{item.content}</Text>
        </View>}
        ListEmptyComponent={!busy ? <Text style={styles.muted}>Start a conversation.</Text> : undefined}
        ListFooterComponent={next !== null ? <Button title="Load later messages" disabled={busy} onPress={() => void load(next)} /> : undefined}
      />
      {busy && <ActivityIndicator accessibilityLabel="Loading" />}
      <Notice text={error} />
      {pending && <Button title="Discard retry" disabled={busy} onPress={() => Alert.alert('Discard retry?', 'The message may already have been saved. Reload history before sending again.', [
        { text: 'Cancel', style: 'cancel' }, { text: 'Discard', style: 'destructive', onPress: () => { setPending(null); setDraft(''); void load(); } }
      ])} />}
      <View style={styles.row}>
        <Text style={{ flex: 1 }}>Use matching saved memories for this message (shared with the configured AI provider)</Text>
        <Switch accessibilityLabel="Use saved memories for this message" value={pending ? !!pending.useMemory : useMemory} disabled={busy || !!pending} onValueChange={setUseMemory} />
      </View>
      <View style={styles.row}>
        <Text style={{ flex: 1 }}>Allow action proposals for this message (review required)</Text>
        <Switch accessibilityLabel="Allow action proposals" value={pending ? !!pending.allowActions : allowActions} disabled={busy || !!pending} onValueChange={setAllowActions} />
      </View>
      <Button title="Review approvals" disabled={busy} onPress={() => navigation.navigate('Approvals')} />
      <Notice text={voiceState.error} />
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
      <TextInput style={[styles.input, styles.composer]} accessibilityLabel="Message" placeholder="Message Buddy" multiline maxLength={MAX_DRAFT} value={draft} editable={!busy && !pending && !voiceBusy} onChangeText={setDraft} />
      <Button title={pending ? 'Retry same request' : 'Send'} disabled={busy || voiceBusy || next !== null || (!pending && !draft.trim())} onPress={() => void send()} />
      <Button title="Refresh messages" disabled={busy || voiceBusy} onPress={() => void load()} />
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
    const manager = new PushManager(api, createPushStorage(user.id), pushNative, user.id, () => Alert.alert('Buddy', 'You have a Buddy notification.'));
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
    {!ready ? <SafeAreaView style={styles.center}><ActivityIndicator accessibilityLabel="Restoring session" /></SafeAreaView> :
     !api ? <SafeAreaView style={styles.center}><Notice text="Configure EXPO_PUBLIC_API_URL and restart the app. Release builds require HTTPS." /></SafeAreaView> :
     !user ? <Auth api={api} onLogin={u => { setError(''); setUser(u); }} initialError={error} /> :
      <NavigationContainer>
        <Stack.Navigator>
          <Stack.Screen name="Conversations">{props => <Conversations {...props} api={api} user={user} logout={logout} />}</Stack.Screen>
          <Stack.Screen name="Notifications">{() => push ? <NotificationsScreen manager={push} /> : <ActivityIndicator />}</Stack.Screen>
          <Stack.Screen name="Approvals">{() => <ApprovalsScreen api={api} />}</Stack.Screen>
          <Stack.Screen name="Memory" options={{ title: "Saved memory" }}>{() => <MemoryScreen api={api} />}</Stack.Screen>
          <Stack.Screen name="Briefings" options={{ title: "Daily briefing" }}>{() => <BriefingsScreen api={api} />}</Stack.Screen>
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
  screen: { flex: 1, padding: 16, backgroundColor: '#fff', gap: 12 },
  center: { flex: 1, backgroundColor: '#fff', justifyContent: 'center', padding: 24, gap: 12 },
  fill: { flex: 1, gap: 8 },
  heading: { fontSize: 36, fontWeight: '700', color: '#172554' },
  subheading: { fontSize: 20, fontWeight: '600', color: '#172554' },
  input: { borderWidth: 1, borderColor: '#94a3b8', borderRadius: 8, padding: 12, color: '#0f172a', fontSize: 16 },
  error: { color: '#991b1b', fontSize: 14 },
  muted: { color: '#475569', paddingVertical: 16 },
  row: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  account: { flex: 1, color: '#475569' },
  listItem: { borderBottomWidth: StyleSheet.hairlineWidth, borderColor: '#cbd5e1', flexDirection: 'row', alignItems: 'center', minHeight: 56 },
  listTitle: { flex: 1, paddingVertical: 16, color: '#172554', fontSize: 16, fontWeight: '600' },
  bubble: { marginVertical: 4, padding: 12, borderRadius: 12, maxWidth: '90%' },
  user: { backgroundColor: '#dbeafe', alignSelf: 'flex-end' },
  assistant: { backgroundColor: '#f1f5f9', alignSelf: 'flex-start' },
  role: { fontSize: 12, fontWeight: '600', color: '#334155', marginBottom: 4 },
  message: { color: '#0f172a', fontSize: 16 },
  composer: { minHeight: 52, maxHeight: 144, textAlignVertical: 'top' }
});
