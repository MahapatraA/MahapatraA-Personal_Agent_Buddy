import React, { useCallback, useRef, useState } from 'react';
import { Alert, AppState, FlatList, Linking, Platform, Pressable, StyleSheet, View } from 'react-native';
import { Button, Text, TextInput, Notice, Busy, PageScroll } from './ui';
import { palette } from './ux';
import { SafeAreaView } from 'react-native-safe-area-context';
import { useFocusEffect } from '@react-navigation/native';
import { briefingAlarm } from './briefing-alarm';
import { ApiError, type BuddyApi, type GmailStatus, type Mail, type EmailPreview, type EmailIntelligence } from './api';

export default function GmailScreen({ api, owner, isCurrentOwner }: { api: BuddyApi; owner: string; isCurrentOwner: () => boolean }) {
  const [status, setStatus] = useState<GmailStatus | null>(null);
  const [intendedEmail, setIntendedEmail] = useState('');
  const [proof, setProof] = useState('');
  const [query, setQuery] = useState('in:inbox');
  const [searched, setSearched] = useState('in:inbox');
  const [messages, setMessages] = useState<Mail[]>([]);
  const [hasSearched, setHasSearched] = useState(false);
  const [next, setNext] = useState<string | null>(null);
  const [selected, setSelected] = useState<Mail | null>(null);
  const [enabled, setEnabled] = useState(false);
  const [preview, setPreview] = useState<EmailPreview | null>(null);
  const [analysis, setAnalysis] = useState<EmailIntelligence | null>(null);
  const clearIntelligence = () => { setPreview(null); setAnalysis(null); };
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const lock = useRef(false);
  const focused = useRef(false);
  const queued = useRef(false);
  const refreshLatest = useRef<() => void>(() => {});
  const clearMailbox = () => { setEnabled(false); setHasSearched(false); setMessages([]); setSelected(null); setNext(null); clearIntelligence(); };
  const perform = async (fn: () => Promise<void>) => {
    if (lock.current) return;
    lock.current = true; setBusy(true); setError('');
    try { await fn(); }
    catch (e) {
      if (e instanceof ApiError && (e.status === 401 || e.status === 409 || e.status === 503)) clearMailbox();
      setError(e instanceof ApiError ? e.message : 'Could not complete this action. Try again.');
    }
    finally {
      lock.current = false; setBusy(false);
      if (queued.current && focused.current && AppState.currentState === 'active') { queued.current = false; refreshLatest.current(); }
    }
  };
  const refresh = async () => {
    setStatus(null); clearMailbox();
    const current = await api.googleStatus();
    setStatus(current);
    if (current.configured && current.connected) setEnabled((await api.emailIntelligenceStatus()).enabled);
  };
  refreshLatest.current = () => { if (lock.current) queued.current = true; else void perform(refresh); };
  useFocusEffect(useCallback(() => {
    focused.current = true; refreshLatest.current();
    const subscription = AppState.addEventListener('change', state => { if (state === 'active' && focused.current) refreshLatest.current(); });
    return () => { focused.current = false; queued.current = false; subscription.remove(); };
  }, [api]));
  const disconnect = () => Alert.alert('Disconnect Google?', 'Buddy will remove its stored Gmail token and request Google revocation when available. Future Gmail briefings are disabled.', [
    { text: 'Cancel', style: 'cancel' }, { text: 'Disconnect', style: 'destructive', onPress: () => void perform(async () => {
      if (!isCurrentOwner() || !focused.current || AppState.currentState !== 'active') return;
      const finish = briefingAlarm.beginUpdate();
      let result;
      try { result = await api.googleDisconnect(); setStatus(null); clearMailbox(); setProof(''); }
      finally { finish(); }
      const alarmSynced = await briefingAlarm.refreshFromServer(owner, () => api.briefingSettings(), isCurrentOwner).then(() => true, () => false);
      await refresh();
      const warnings = [!result.revoked && 'Disconnected locally. Revoke access in your Google Account settings.', !alarmSynced && 'Could not refresh device briefing alarms. Open Daily briefing and refresh when online.'].filter(Boolean);
      if (warnings.length) setError(warnings.join(' '));
    }) }
  ]);
  const search = (more = false) => perform(async () => {
    const q = more ? searched : query.trim();
    const page = await api.gmailSearch(q, more ? next ?? undefined : undefined);
    setMessages(old => more ? [...old, ...page.items.filter(m => !old.some(o => o.id === m.id))] : page.items);
    setNext(page.nextPageToken); setHasSearched(true); setSearched(q); setSelected(null); clearIntelligence();
  });
  const header = <>
    <Text style={styles.heading}>Gmail</Text>
    <Text style={styles.muted}>Read-only. Say “summarise my recent emails” in chat for a private local inbox digest. Optional individual AI email analysis requires its own reviewed preview. Buddy cannot draft or send messages yet.</Text>
    <Notice text={error} />
    <Busy visible={busy} label="Loading Gmail…" />
    <Button title="Refresh connection status" disabled={busy} onPress={() => void perform(refresh)} />
  </>;
  const connection = <>
    {!status ? (!busy && !error ? <Text>Connection status unavailable. Refresh to retry.</Text> : null) :
      !status.configured ? <><Text>Google OAuth is not configured on the backend.</Text><Button tone="danger" title="Remove stored Gmail connection" disabled={busy} onPress={disconnect} /></> :
      status.reconnectRequired ? <>
        <Notice text="Your previous connection is blocked until you explicitly authorize a secondary address." />
        <Button tone="danger" title="Remove previous connection" disabled={busy} onPress={disconnect} />
      </> : !status.connected ? <>
        <Text>Enter the exact secondary Gmail address you want Buddy to read. Do not enter your primary mailbox.</Text>
        <TextInput style={styles.input} accessibilityLabel="Secondary Gmail address" placeholder="secondary@example.com" keyboardType="email-address" autoCapitalize="none" autoCorrect={false} value={intendedEmail} onChangeText={setIntendedEmail} maxLength={254} editable={!busy} />
        <Button tone="primary" title="Authorize secondary Gmail" disabled={busy || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(intendedEmail.trim())} onPress={() =>
          Alert.alert('Authorize this secondary mailbox?', 'Buddy will only connect to ' + intendedEmail.trim() + '. Select exactly this account in Google. Read-only access.', [
            { text: 'Cancel', style: 'cancel' }, { text: 'Continue', onPress: () => void perform(async () => { setProof(''); await Linking.openURL(await api.googleStart(intendedEmail.trim())); }) }
          ])} />
        <Text>After granting read-only access in your browser, paste the one-time code shown on the callback page.</Text>
        <TextInput style={styles.input} accessibilityLabel="Google connection code" autoCapitalize="none" autoCorrect={false} secureTextEntry maxLength={60} value={proof} onChangeText={setProof} editable={!busy} />
        <Button tone="primary" title="Confirm connection" disabled={busy || !/^[A-Za-z0-9_-]{43}$/.test(proof.trim())} onPress={() => void perform(async () => {
          const code = proof.trim(); setProof(''); await api.googleComplete(code); await refresh();
        })} />
      </> : <>
        <Text style={styles.muted}>Authorized secondary mailbox: {status.email}.</Text>
        <Button tone="danger" title="Disconnect Google" disabled={busy} onPress={disconnect} />
      </>}
  </>;
  const searchControls = <>
          <TextInput style={styles.input} accessibilityLabel="Gmail search" placeholder="Search Gmail" value={query} onChangeText={setQuery} maxLength={300} editable={!busy} />
          <Button tone="primary" title="Search" disabled={busy || !query.trim()} onPress={() => void search()} />
  </>;
  if (status?.configured && status.connected && !selected) return <SafeAreaView edges={['left', 'right', 'bottom']} style={styles.screen}>
    <FlatList data={messages} keyboardShouldPersistTaps="handled" automaticallyAdjustKeyboardInsets={Platform.OS === 'ios'}
      contentContainerStyle={styles.content} ListHeaderComponent={<View style={styles.header}>{header}{connection}{searchControls}</View>}
      ListEmptyComponent={!busy && !error ? <Text style={styles.muted}>{hasSearched ? 'No matching messages.' : 'Search Gmail to see your messages.'}</Text> : undefined}
       keyExtractor={m => m.id} renderItem={({ item }) => <Pressable accessibilityRole="button" accessibilityState={{ disabled: busy }} disabled={busy}
            accessibilityLabel={item.subject || '(No subject)'} accessibilityHint="Read message"
            style={({ pressed }) => [styles.item, pressed && { opacity: 0.75 }]} onPress={() => void perform(async () => { clearIntelligence(); setSelected(await api.gmailRead(item.id)); })}>
            <Text style={styles.subject}>{item.subject || '(No subject)'}</Text>
            <Text numberOfLines={1}>{item.from}</Text><Text numberOfLines={2} style={styles.muted}>{item.snippet}</Text>
          </Pressable>} ListFooterComponent={next ? <Button title="Load more" disabled={busy} onPress={() => void search(true)} /> : undefined} />
  </SafeAreaView>;
  return <PageScroll>
    {header}
    {connection}
    {status?.configured && status.connected && selected && <>
          <Button title="Back to search results" disabled={busy} onPress={() => { setSelected(null); clearIntelligence(); }} />
          <Text style={styles.heading}>{selected.subject || '(No subject)'}</Text>
          <Text selectable>{selected.from}</Text><Text style={styles.muted}>{selected.date}</Text>
          <Text selectable style={styles.body}>{selected.text || selected.snippet || 'No plain-text content available.'}</Text>
          {enabled ? <View style={styles.analysis}>
            <Text style={styles.subject}>Email intelligence</Text>
            {analysis ? <>
              <Text style={styles.muted}>AI-generated assessment, not a verified fact.</Text>
              <Text>Category: {analysis.category}</Text>
              <Text>Importance: {analysis.importance}</Text>
              <Text>Response needed: {analysis.responseNeeded}</Text>
              <Text selectable>{analysis.summary}</Text>
              <Text selectable style={styles.muted}>{analysis.reason}</Text>
            </> : null}
            {preview ? <>
              <Text>Review exactly what will be sent to the model provider:</Text>
              <Text selectable style={styles.muted}>{preview.destination} · {preview.model}</Text>
              <Text style={styles.subject}>{preview.input.subject || '(No subject)'}</Text>
              <Text selectable>{preview.input.excerpt || '(No text)'}</Text>
              <Text style={styles.muted}>Only this subject and excerpt are sent for analysis. Do not approve sensitive content you do not want to share. Approval is single-use and expires after five minutes.</Text>
              <Button tone="primary" title="Approve and analyze" disabled={busy} onPress={() => void perform(async () => {
                const current = preview; setPreview(null);
                setAnalysis(await api.emailAnalyze(selected.id, current.previewId, true));
              })} />
              <Button title="Cancel preview" disabled={busy} onPress={() => setPreview(null)} />
            </> : <Button title={analysis ? 'Review another analysis' : 'Review analysis preview'} disabled={busy} onPress={() => void perform(async () => {
              clearIntelligence(); setPreview(await api.emailPreview(selected.id));
            })} />}
          </View> : <Text style={styles.muted}>Email intelligence is disabled on this backend.</Text>}
    </>}
  </PageScroll>;
}
const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: palette.background },
  content: { padding: 16, gap: 12, paddingBottom: 24 }, header: { gap: 12 },
  heading: { fontSize: 22, lineHeight: 30, fontWeight: '700', color: '#172554' },
  muted: { color: palette.muted },
  input: { borderColor: palette.border, borderWidth: 1, borderRadius: 12, padding: 12, color: '#0f172a' },
  item: { backgroundColor: palette.surface, borderColor: palette.border, borderWidth: 1, borderRadius: 12, padding: 12, gap: 4 },
  subject: { fontWeight: '600', color: '#172554', fontSize: 16 },
  analysis: { gap: 10, padding: 12, marginTop: 16, borderWidth: StyleSheet.hairlineWidth, borderColor: palette.border, borderRadius: 12 },
  body: { color: '#0f172a', fontSize: 16, marginTop: 12 }
});
