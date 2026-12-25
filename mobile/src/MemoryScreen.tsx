import React, { useCallback, useRef, useState } from 'react';
import { Alert, StyleSheet, View } from 'react-native';
import { Button, Text, TextInput, PageScroll as ScrollView, Notice, Busy } from './ui';
import { palette } from './ux';
import { useFocusEffect } from '@react-navigation/native';
import { ApiError, type BuddyApi, type Memory } from './api';

export default function MemoryScreen({ api }: { api: BuddyApi }) {
  const [loaded, setLoaded] = useState(false);
  const [items, setItems] = useState<Memory[]>([]);
  const [query, setQuery] = useState('');
  const [editing, setEditing] = useState<string | undefined>();
  const [title, setTitle] = useState('');
  const [content, setContent] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const lock = useRef(false);
  const action = async (work: () => Promise<void>) => {
    if (lock.current) return;
    lock.current = true; setBusy(true); setError('');
    try { await work(); } catch (e) { setError(e instanceof ApiError ? e.message : 'Unable to manage memory.'); }
    finally { lock.current = false; setBusy(false); }
  };
  const load = async (q = '') => { setItems((await (q.trim() ? api.searchMemory(q.trim()) : api.listMemory())).items); setLoaded(true); };
  const reset = () => { setEditing(undefined); setTitle(''); setContent(''); };
  useFocusEffect(useCallback(() => { void action(() => load()); }, [api]));
  const save = () => Alert.alert(editing ? 'Update saved memory?' : 'Save memory?', 'Keep only information you want Buddy to remember. Avoid passwords, tokens, financial or other sensitive details. Memory is shared with the AI provider only when you opt in to matching saved memories in chat.', [
    { text: 'Cancel', style: 'cancel' }, { text: 'Save', onPress: () => void action(async () => {
      await api.saveMemory({ title: title.trim(), content: content.trim() }, editing); reset(); setQuery(''); await load();
    }) }
  ]);
  const remove = (id?: string) => Alert.alert(id ? 'Delete memory?' : 'Delete all saved memories?', 'This removes saved memory, not chat history or information already sent to the AI provider.', [
    { text: 'Cancel', style: 'cancel' }, { text: 'Delete', style: 'destructive', onPress: () => void action(async () => {
      await api.deleteMemory(id); if (!id || id === editing) reset(); setQuery(''); await load();
    }) }
  ]);
  return <ScrollView contentContainerStyle={styles.content} keyboardShouldPersistTaps="handled">
    <Text>Save preferences and useful context manually. Buddy never automatically saves chat, email, or tool output here.</Text>
    <Text style={styles.heading}>{editing ? 'Edit memory' : 'Add memory'}</Text>
    <TextInput accessibilityLabel="Memory title" placeholder="Title" value={title} onChangeText={setTitle} maxLength={80} editable={!busy} style={styles.input} />
    <TextInput accessibilityLabel="Memory details" placeholder="What should Buddy remember?" value={content} onChangeText={setContent} maxLength={500} multiline editable={!busy} style={[styles.input, { minHeight: 80 }]} />
    <Button title={editing ? 'Save changes' : 'Save memory'} disabled={busy || !title.trim() || !content.trim()} onPress={save} />
    {editing && <Button title="Cancel edit" disabled={busy} onPress={reset} />}
    <Busy visible={busy} /><Notice text={error} />
    <Text style={styles.heading}>Saved memories</Text>
    <TextInput accessibilityLabel="Search memories" placeholder="Search saved memories" value={query} onChangeText={setQuery} maxLength={200} editable={!busy} style={styles.input} />
    <Button title="Search" disabled={busy} onPress={() => void action(() => load(query))} />
    <Button title="Show all" disabled={busy} onPress={() => { setQuery(''); void action(() => load()); }} />
    {loaded && !busy && !error && !items.length && <Text>No matching memories.</Text>}
    {items.map(item => <View key={item.id} style={styles.card}>
      <Text style={styles.heading}>{item.title}</Text><Text selectable>{item.content}</Text>
      <View style={styles.row}>
        <Button title="Edit" accessibilityLabel={'Edit ' + item.title} disabled={busy} onPress={() => { setEditing(item.id); setTitle(item.title); setContent(item.content); }} />
        <Button tone="danger" title="Delete" accessibilityLabel={'Delete ' + item.title} disabled={busy} onPress={() => remove(item.id)} />
      </View>
    </View>)}
    <Button tone="danger" title="Delete all memories" disabled={busy} onPress={() => remove()} />
  </ScrollView>;
}
const styles = StyleSheet.create({ content: { padding: 16, gap: 12 }, heading: { fontSize: 20, lineHeight: 28, fontWeight: '700', color: palette.ink },
  input: { borderWidth: 1, borderColor: palette.border, borderRadius: 6, padding: 10 }, card: { backgroundColor: palette.surface, borderWidth: 1, borderColor: palette.border, borderRadius: 12, padding: 12, gap: 8 },
  row: { flexDirection: 'row', flexWrap: 'wrap', gap: 8, justifyContent: 'space-around' } });
