import React, { useEffect, useRef, useState } from 'react';
import { ActivityIndicator, Alert, Button, FlatList, Linking, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { ApiError, type BuddyApi, type GmailStatus, type Mail, type EmailPreview, type EmailIntelligence } from './api';

export default function GmailScreen({ api }: { api: BuddyApi }) {
  const [status, setStatus] = useState<GmailStatus | null>(null);
  const [proof, setProof] = useState('');
  const [query, setQuery] = useState('in:inbox');
  const [searched, setSearched] = useState('in:inbox');
  const [messages, setMessages] = useState<Mail[]>([]);
  const [next, setNext] = useState<string | null>(null);
  const [selected, setSelected] = useState<Mail | null>(null);
  const [enabled, setEnabled] = useState(false);
  const [preview, setPreview] = useState<EmailPreview | null>(null);
  const [analysis, setAnalysis] = useState<EmailIntelligence | null>(null);
  const clearIntelligence = () => { setPreview(null); setAnalysis(null); };
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const lock = useRef(false);
  const perform = async (fn: () => Promise<void>) => {
    if (lock.current) return;
    lock.current = true; setBusy(true); setError('');
    try { await fn(); }
    catch (e) { setError(e instanceof ApiError ? e.message : 'Could not complete this action. Try again.'); }
    finally { lock.current = false; setBusy(false); }
  };
  const refresh = async () => {
    const current = await api.googleStatus();
    setStatus(current);
    setEnabled(false);
    clearIntelligence();
    if (!current.connected) { setMessages([]); setSelected(null); setNext(null); }
    else setEnabled((await api.emailIntelligenceStatus()).enabled);
  };
  useEffect(() => { void perform(refresh); }, [api]);
  const search = (more = false) => perform(async () => {
    const q = more ? searched : query.trim();
    const page = await api.gmailSearch(q, more ? next ?? undefined : undefined);
    setMessages(old => more ? [...old, ...page.items.filter(m => !old.some(o => o.id === m.id))] : page.items);
    setNext(page.nextPageToken); setSearched(q); setSelected(null); clearIntelligence();
  });
  return <SafeAreaView edges={['left', 'right', 'bottom']} style={styles.screen}>
    <Text style={styles.heading}>Gmail</Text>
    <Text style={styles.muted}>Read-only. Email analysis is optional and separate from chat. Buddy cannot draft or send messages yet.</Text>
    {error ? <Text accessibilityRole="alert" style={styles.error}>{error}</Text> : null}
    {busy && <ActivityIndicator accessibilityLabel="Loading Gmail" />}
    <Button title="Refresh connection status" disabled={busy} onPress={() => void perform(refresh)} />
    {!status ? null :
      !status.configured ? <Text>Google OAuth is not configured on the backend.</Text> :
      !status.connected ? <>
        <Button title="Connect Google" disabled={busy} onPress={() => void perform(async () => { setProof(''); await Linking.openURL(await api.googleStart()); })} />
        <Text>After granting read-only access in your browser, paste the one-time code shown on the callback page.</Text>
        <TextInput style={styles.input} accessibilityLabel="Google connection code" autoCapitalize="none" autoCorrect={false} secureTextEntry maxLength={60} value={proof} onChangeText={setProof} editable={!busy} />
        <Button title="Confirm connection" disabled={busy || !/^[A-Za-z0-9_-]{43}$/.test(proof.trim())} onPress={() => void perform(async () => {
          const code = proof.trim(); setProof(''); await api.googleComplete(code); await refresh();
        })} />
      </> : <>
        <Text style={styles.muted}>{status.email}</Text>
        <Button title="Disconnect Google" disabled={busy} onPress={() => Alert.alert('Disconnect Google?', 'Buddy will delete its stored token and request Google revocation.', [
          { text: 'Cancel', style: 'cancel' }, { text: 'Disconnect', style: 'destructive', onPress: () => void perform(async () => {
            const result = await api.googleDisconnect(); setMessages([]); setSelected(null); setNext(null); clearIntelligence(); await refresh();
            if (!result.revoked) setError('Disconnected locally. Revoke access in your Google Account settings.');
          }) }
        ])} />
        {selected ? <ScrollView style={styles.fill}>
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
              <Button title="Approve and analyze" disabled={busy} onPress={() => void perform(async () => {
                const current = preview; setPreview(null);
                setAnalysis(await api.emailAnalyze(selected.id, current.previewId, true));
              })} />
              <Button title="Cancel preview" disabled={busy} onPress={() => setPreview(null)} />
            </> : <Button title={analysis ? 'Review another analysis' : 'Review analysis preview'} disabled={busy} onPress={() => void perform(async () => {
              clearIntelligence(); setPreview(await api.emailPreview(selected.id));
            })} />}
          </View> : <Text style={styles.muted}>Email intelligence is disabled on this backend.</Text>}
        </ScrollView> : <>
          <TextInput style={styles.input} accessibilityLabel="Gmail search" placeholder="Search Gmail" value={query} onChangeText={setQuery} maxLength={300} editable={!busy} />
          <Button title="Search" disabled={busy} onPress={() => void search()} />
          <FlatList data={messages} keyExtractor={m => m.id} renderItem={({ item }) => <View style={styles.item}>
            <Text accessibilityRole="button" style={styles.subject} onPress={() => void perform(async () => { clearIntelligence(); setSelected(await api.gmailRead(item.id)); })}>{item.subject || '(No subject)'}</Text>
            <Text numberOfLines={1}>{item.from}</Text><Text numberOfLines={2} style={styles.muted}>{item.snippet}</Text>
          </View>} ListFooterComponent={next ? <Button title="Load more" disabled={busy} onPress={() => void search(true)} /> : undefined} />
        </>}
      </>}
  </SafeAreaView>;
}
const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: '#fff', padding: 16, gap: 12 },
  fill: { flex: 1 }, heading: { fontSize: 22, fontWeight: '700', color: '#172554' },
  muted: { color: '#475569' }, error: { color: '#991b1b' },
  input: { borderColor: '#94a3b8', borderWidth: 1, borderRadius: 8, padding: 12, color: '#0f172a' },
  item: { borderBottomColor: '#cbd5e1', borderBottomWidth: StyleSheet.hairlineWidth, paddingVertical: 12, gap: 3 },
  subject: { fontWeight: '600', color: '#172554', fontSize: 16 },
  analysis: { gap: 10, padding: 12, marginTop: 16, borderWidth: StyleSheet.hairlineWidth, borderColor: '#94a3b8', borderRadius: 8 },
  body: { color: '#0f172a', fontSize: 16, marginTop: 12 }
});
