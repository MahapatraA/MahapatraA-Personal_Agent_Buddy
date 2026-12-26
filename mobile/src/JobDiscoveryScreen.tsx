import React, { useCallback, useRef, useState } from 'react';
import { Alert, Linking, StyleSheet, View } from 'react-native';
import { Button, Switch, Text, TextInput, PageScroll as ScrollView, Notice, Busy } from './ui';
import { palette } from './ux';
import { useFocusEffect } from '@react-navigation/native';
import { ApiError, type BuddyApi, type JobDiscoveryResult, type JobDiscoveryStatus, type JobPosting, type JobVerification } from './api';

export default function JobDiscoveryScreen({ api, prepare }: { api: BuddyApi; prepare: (jobKey: string, jobTitle: string) => void }) {
  const [status, setStatus] = useState<JobDiscoveryStatus | null>(null);
  const [query, setQuery] = useState(''), [location, setLocation] = useState('');
  const [notify, setNotify] = useState(false), [busy, setBusy] = useState(false), [error, setError] = useState('');
  const [result, setResult] = useState<JobDiscoveryResult | null>(null);
  const [verified, setVerified] = useState<Record<string, JobVerification>>({});
  const [loaded, setLoaded] = useState(false);
  const [history, setHistory] = useState<JobPosting[]>([]), [next, setNext] = useState<number | null>(null);
  const lock = useRef(false);
  const action = async (work: () => Promise<void>) => {
    if (lock.current) return;
    lock.current = true; setBusy(true); setError('');
    try { await work(); } catch (e) { setError(e instanceof ApiError ? e.message : 'Unable to load job discovery.'); }
    finally { lock.current = false; setBusy(false); }
  };
  const load = async (offset = 0) => {
    const page = await api.discoveredJobs(offset);
    setHistory(old => offset ? [...old, ...page.items.filter(item => !old.some(o => o.key === item.key))] : page.items);
    setNext(page.nextOffset); setLoaded(true);
  };
  useFocusEffect(useCallback(() => { void action(async () => {
    setVerified({}); await load(); setStatus(await api.discoveryStatus());
  }); }, [api]));
  const search = () => void action(async () => {
    setResult(null); setVerified({}); const push = notify; setNotify(false);
    const found = await api.discoverJobs(query.trim(), location.trim(), push);
    setResult(found); await load();
  });
  const clear = () => Alert.alert('Clear discovered job history?', 'This deletes saved job results, disables monitoring and invalidates in-progress searches. It does not delete separate application drafts or external postings.', [
    { text: 'Cancel', style: 'cancel' }, { text: 'Clear', style: 'destructive', onPress: () => void action(async () => {
      await api.clearDiscoveredJobs(); setVerified({}); setResult(null); setHistory([]); setNext(null);
    }) }
  ]);
  const card = (item: JobPosting, saved: boolean) => <View key={item.key} style={styles.card}>
    <Text style={styles.heading}>{item.title}</Text>
    <Text>{item.company} · {item.location || 'Location not listed'}</Text>
    <Text>Observed {new Date(item.observedAt).toLocaleString()} · {item.provider}</Text>
    {saved && <Button title="Check official board" disabled={busy} onPress={() => void action(async () => {
      const check = await api.verifyJob(item.key); setVerified(old => ({ ...old, [item.key]: check }));
    })} />}
    {verified[item.key] && <Text>{verified[item.key].status === 'observed' ?
      'Observed on official board at ' + new Date(verified[item.key].observedAt!).toLocaleString() + '. Availability can change.' :
      verified[item.key].status === 'not_listed' ? 'Not returned by complete board feed. May have changed or closed.' : 'Availability unknown: board incomplete or unavailable.'}</Text>}
    {saved && <Button title="Prepare application" disabled={busy} onPress={() => prepare(item.key, item.title)} />}
    <Button title="Open official job posting" onPress={() => Alert.alert('Open external job page?', 'The listing may have changed or closed. Buddy will not submit an application.', [
      { text: 'Cancel', style: 'cancel' }, { text: 'Open', onPress: () => void Linking.openURL(item.url).catch(() => setError('Unable to open job posting.')) }
    ])} />
  </View>;
  return <ScrollView contentContainerStyle={styles.content} keyboardShouldPersistTaps="handled">
    <Text>Search configured public career boards with role aliases and relevance ranking. Matches are saved to your account for up to 30 days. No applications are submitted.</Text>
    {status?.configured === false && <Text>Job sources are not configured on the backend.</Text>}
    {!!status?.sources.length && <Text>Boards: {status.sources.map(s => s.company).join(', ')}</Text>}
    <TextInput style={styles.input} accessibilityLabel="Job title or company" placeholder="Job title or company" maxLength={100} value={query} onChangeText={setQuery} editable={!busy} />
    <TextInput style={styles.input} accessibilityLabel="Location filter" placeholder="Location (optional)" maxLength={100} value={location} onChangeText={setLocation} editable={!busy} />
    <View style={styles.row}><Text style={{ flex: 1 }}>Send a generic push if this search saves new jobs</Text><Switch accessibilityLabel="Notify for new jobs" value={notify} onValueChange={setNotify} disabled={busy} /></View>
    <Button tone="primary" title="Search and save matches" disabled={busy || !status?.configured || !query.trim()} onPress={search} />
    <Busy visible={busy} /><Notice text={error} />
    {result && <>
      <Text style={styles.heading}>Latest search · {result.newCount} newly saved</Text>
      {result.sources.map(source => <Text key={source.provider + ':' + source.board}>{source.company}: {source.status}</Text>)}
      {result.truncated && <Text>Result limit reached. Narrow the search for more specific matches.</Text>}
      {result.storageFull && <Text>Saved history is full; some matches were not saved.</Text>}
      {result.notification === 'accepted' && <Text>Push accepted by FCM.</Text>}
      {result.notification === 'unconfirmed' && <Text>Push delivery not confirmed.</Text>}
      {!result.items.length && <Text>{result.sources.every(s => s.status === 'available') ? 'No matching listings found.' : 'No matches returned; some sources were incomplete or unavailable.'}</Text>}
      {result.items.map(item => card(item, history.some(saved => saved.key === item.key)))}
    </>}
    <Text style={styles.heading}>Saved history</Text>
    <Text>Previously observed listings. Check the official board for current evidence (cached up to five minutes); a listing is not guaranteed open.</Text>
    <Button title="Refresh history" disabled={busy} onPress={() => void action(async () => { setVerified({}); await load(); setStatus(await api.discoveryStatus()); })} />
    {loaded && !busy && !error && !history.length && <Text>No saved listings.</Text>}
    {history.map(item => card(item, true))}
    {next !== null && <Button title="Load more" disabled={busy} onPress={() => void action(() => load(next))} />}
    <Button tone="danger" title="Clear history" disabled={busy} onPress={clear} />
  </ScrollView>;
}
const styles = StyleSheet.create({ content: { padding: 16, gap: 12 }, heading: { fontSize: 20, lineHeight: 28, fontWeight: '700', color: palette.ink },
  input: { borderWidth: 1, borderColor: palette.border, borderRadius: 6, padding: 10 }, card: { backgroundColor: palette.surface, borderWidth: 1, borderColor: palette.border, borderRadius: 12, padding: 12, gap: 8 },
  row: { flexDirection: 'row', flexWrap: 'wrap', gap: 8, alignItems: 'center' } });
