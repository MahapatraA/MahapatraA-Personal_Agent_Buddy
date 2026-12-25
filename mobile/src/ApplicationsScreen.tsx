import React, { useCallback, useRef, useState } from 'react';
import { Alert, AppState, Linking, StyleSheet, View } from 'react-native';
import { Button, Text, TextInput, PageScroll as ScrollView, Notice, Busy } from './ui';
import { palette } from './ux';
import { useFocusEffect } from '@react-navigation/native';
import { ApiError, type BuddyApi, type ApplicationDraft, type ApplicationReview } from './api';

const label = { draft: 'Draft', handoff_approved: 'Handoff approved (not submitted)', submitted_reported: 'Submitted (self-reported)' };
const lineCount = (text: string) => text.split(/\r\n|\r|\n/).filter(line => line.trim()).length;
export default function ApplicationsScreen({ api, jobKey, jobTitle }: { api: BuddyApi; jobKey?: string; jobTitle?: string }) {
  const [loaded, setLoaded] = useState(false);
  const [items, setItems] = useState<ApplicationDraft[]>([]), [selected, setSelected] = useState<ApplicationDraft | null>(null);
  const [requirements, setRequirements] = useState(''), [facts, setFacts] = useState(''), [cover, setCover] = useState('');
  const [review, setReview] = useState<ApplicationReview | null>(null), [busy, setBusy] = useState(false), [error, setError] = useState('');
  const lock = useRef(false), foreground = useRef(false), epoch = useRef(0);
  const action = async (work: () => Promise<void>) => {
    if (lock.current) return;
    lock.current = true; setBusy(true); setError('');
    try { await work(); } catch (e) { setError(e instanceof ApiError ? e.message : 'Unable to manage applications.'); }
    finally { lock.current = false; setBusy(false); }
  };
  const select = (draft: ApplicationDraft | null) => {
    setReview(null); setSelected(draft); setRequirements(draft?.requirements ?? ''); setFacts(draft?.facts ?? ''); setCover(draft?.coverNote ?? '');
  };
  const refresh = async (choose = false) => {
    const response = await api.applications(); setItems(response.items); setLoaded(true);
    if (choose) select(response.items.find(d => d.job.key === jobKey) ?? null);
  };
  const replace = (draft: ApplicationDraft) => {
    setItems(old => [draft, ...old.filter(d => d.id !== draft.id)]); select(draft);
  };
  useFocusEffect(useCallback(() => {
    foreground.current = AppState.currentState === 'active'; epoch.current++;
    const subscription = AppState.addEventListener('change', state => {
      if (state !== 'active') { foreground.current = false; epoch.current++; setReview(null); }
      else foreground.current = true;
    });
    void action(() => refresh(true));
    return () => { foreground.current = false; epoch.current++; subscription.remove(); setReview(null); };
  }, [api, jobKey]));
  const dirty = !!selected && (requirements.trim() !== selected.requirements || facts.trim() !== selected.facts || cover.trim() !== selected.coverNote);
  const valid = !!requirements.trim() && !!facts.trim() && lineCount(requirements) <= 20 && lineCount(facts) <= 20;
  const editable = loaded && !busy && !review && selected?.status !== 'submitted_reported';
  const save = () => Alert.alert(selected ? 'Save changes?' : 'Create application draft?', 'Your requirements and verified experience will be saved privately for up to 30 days. Do not enter passwords, identity documents, financial information or other sensitive details. No AI provider or employer receives this data.', [
    { text: 'Cancel', style: 'cancel' }, { text: 'Save', onPress: () => void action(async () => {
      if (selected) replace(await api.editApplication(selected.id, selected.revision, requirements.trim(), facts.trim(), cover.trim()));
      else if (jobKey) replace(await api.createApplication(jobKey, requirements.trim(), facts.trim()));
    }) }
  ]);
  const beginReview = () => void action(async () => {
    if (!selected || dirty) return;
    const stamp = epoch.current, pending = await api.reviewApplication(selected.id, selected.revision);
    if (foreground.current && stamp === epoch.current) setReview(pending);
  });
  const approve = () => void action(async () => {
    if (!review || !foreground.current || AppState.currentState !== 'active') return;
    const stamp = epoch.current, confirmed = review;
    setReview(null);
    const response = await api.approveApplication(confirmed.draft.id, confirmed.draft.revision, confirmed.token);
    // A mismatched or stale response must never launch a different job page.
    if (response.draft.id !== confirmed.draft.id || response.draft.job.url !== confirmed.draft.job.url ||
        response.draft.coverNote !== confirmed.draft.coverNote || response.draft.facts !== confirmed.draft.facts ||
        response.draft.requirements !== confirmed.draft.requirements) throw new ApiError(0, 'Unexpected application handoff.');
    replace(response.draft);
    if (foreground.current && stamp === epoch.current && AppState.currentState === 'active') {
      try { await Linking.openURL(response.url); } catch { setError('Browser did not open. Review again to retry.'); }
    } else setError('Handoff saved, but browser was not opened. Review again to retry.');
  });
  const report = (draft: ApplicationDraft) => Alert.alert('Mark as submitted?', 'Confirm only if you personally submitted this application on the employer website. Buddy cannot verify delivery.', [
    { text: 'Cancel', style: 'cancel' }, { text: 'I submitted it', onPress: () => void action(async () => replace(await api.reportApplicationSubmitted(draft.id, draft.revision))) }
  ]);
  const remove = (id?: string) => Alert.alert(id ? 'Delete application draft?' : 'Delete all application drafts?', 'This deletes Buddy’s private records, not any application submitted externally.', [
    { text: 'Cancel', style: 'cancel' }, { text: 'Delete', style: 'destructive', onPress: () => void action(async () => {
      await api.deleteApplications(id); if (!id || selected?.id === id) select(null); await refresh();
    }) }
  ]);
  return <ScrollView contentContainerStyle={styles.content} keyboardShouldPersistTaps="handled">
    <Text>Prepare a draft from a saved job. Only you submit it on the employer website. No automatic form filling, uploading or submission.</Text>
    <Busy visible={busy} /><Notice text={error} />
    {(selected || jobKey) && <>
      <Text style={styles.heading}>{selected?.job.title ?? jobTitle ?? 'New application draft'}</Text>
      {selected && <Text>{selected.job.company} · {label[selected.status]}</Text>}
      {!review && <>
        <Text>Paste up to 20 job requirements and 20 verified experience facts, one per line. Avoid sensitive details.</Text>
        <TextInput style={styles.input} accessibilityLabel="Job requirements" placeholder="Job requirements" multiline maxLength={2500} value={requirements} onChangeText={setRequirements} editable={editable} />
        <TextInput style={styles.input} accessibilityLabel="Verified experience facts" placeholder="Your verified skills and experience" multiline maxLength={2500} value={facts} onChangeText={setFacts} editable={editable} />
        {selected && <TextInput style={styles.input} accessibilityLabel="Cover note" placeholder="Cover note" multiline maxLength={4000} value={cover} onChangeText={setCover} editable={editable} />}
        {selected?.status !== 'submitted_reported' && <Button title={selected ? 'Save edits' : 'Generate draft'} disabled={!editable || !valid || (!!selected && (!dirty || !cover.trim()))} onPress={save} />}
        {selected && !dirty && selected.status !== 'submitted_reported' && <Button title="Review browser handoff" disabled={busy} onPress={beginReview} />}
        {selected?.status === 'handoff_approved' && !dirty && <Button title="Mark manually submitted" disabled={busy} onPress={() => report(selected)} />}
      </>}
      {review && <View style={styles.card}>
        <Text style={styles.heading}>Review the exact saved draft</Text>
        <Text selectable>{review.draft.job.title} at {review.draft.job.company}</Text>
        <Text selectable>{review.draft.job.url}</Text>
        <Text>Requirements</Text><Text selectable>{review.draft.requirements}</Text>
        <Text>Verified facts</Text><Text selectable>{review.draft.facts}</Text>
        <Text>Cover note — copy manually if desired</Text><Text selectable>{review.draft.coverNote}</Text>
        <Text>Expires {new Date(review.expiresAt).toLocaleTimeString()}. The listing may be closed. Approval only opens the job page; complete any login, CAPTCHA and submission yourself.</Text>
        <Button tone="primary" title="Approve and open official page" disabled={busy} onPress={() => void approve()} />
        <Button title="Cancel review" disabled={busy} onPress={() => setReview(null)} />
      </View>}
      {selected && !dirty && <View style={styles.card}>
        <Text style={styles.heading}>Requirement checklist</Text>
        <Text>Word overlap is not proof of qualification. Verify each requirement yourself.</Text>
        {selected.comparison.map((entry, i) => <View key={i}>
          <Text>{entry.requirement}</Text><Text>{entry.status === 'possible_overlap' ? 'Possible overlap: ' + entry.evidence : 'Needs your review'}</Text>
        </View>)}
      </View>}
    </>}
    <Text style={styles.heading}>Saved applications</Text>
    <Button title="Refresh drafts" disabled={busy} onPress={() => void action(() => refresh(true))} />
    {loaded && !busy && !error && !items.length && <Text>No application drafts. Select a saved job in Discover jobs.</Text>}
    {items.map(draft => <View key={draft.id} style={styles.card}>
      <Text style={styles.heading}>{draft.job.title}</Text><Text>{draft.job.company} · {label[draft.status]}</Text>
      <Button title="Open draft" disabled={busy} onPress={() => select(draft)} />
      <Button tone="danger" title="Delete" disabled={busy} onPress={() => remove(draft.id)} />
    </View>)}
    <Button tone="danger" title="Delete all drafts" disabled={busy} onPress={() => remove()} />
  </ScrollView>;
}
const styles = StyleSheet.create({ content: { padding: 16, gap: 12 }, heading: { fontSize: 20, lineHeight: 28, fontWeight: '700', color: palette.ink },
  input: { borderWidth: 1, borderColor: palette.border, borderRadius: 6, padding: 10, minHeight: 80, textAlignVertical: 'top' },
  card: { backgroundColor: palette.surface, borderWidth: 1, borderColor: palette.border, borderRadius: 12, padding: 12, gap: 8 } });
