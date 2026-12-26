import React, { useCallback, useRef, useState } from 'react';
import { Alert, AppState, Linking, StyleSheet, View } from 'react-native';
import { Button, Text, TextInput, PageScroll as ScrollView, Notice, Busy } from './ui';
import { palette } from './ux';
import { useFocusEffect } from '@react-navigation/native';
import { ApiError, type BuddyApi, type ApplicationDraft, type ApplicationReview, type ApplicationSubmissionReview, type ApplicationContact } from './api';

const label = { draft: 'Draft', handoff_approved: 'Handoff approved (not submitted)', submitted_reported: 'Submitted (self-reported)', submission_unknown: 'Submission outcome unknown — do not retry', submission_accepted: 'Submission accepted by API' };
const lineCount = (text: string) => text.split(/\r\n|\r|\n/).filter(line => line.trim()).length;
export default function ApplicationsScreen({ api, jobKey, jobTitle }: { api: BuddyApi; jobKey?: string; jobTitle?: string }) {
  const [loaded, setLoaded] = useState(false);
  const [items, setItems] = useState<ApplicationDraft[]>([]), [selected, setSelected] = useState<ApplicationDraft | null>(null);
  const [requirements, setRequirements] = useState(''), [facts, setFacts] = useState(''), [cover, setCover] = useState('');
  const [review, setReview] = useState<ApplicationReview | null>(null), [busy, setBusy] = useState(false), [error, setError] = useState('');
  const [contact, setContact] = useState<ApplicationContact>({ firstName: '', lastName: '', email: '', phone: '' });
  const [submission, setSubmission] = useState<{ preview: ApplicationSubmissionReview; contact: ApplicationContact } | null>(null);
  const clearPrivate = () => { setSubmission(null); setContact({ firstName: '', lastName: '', email: '', phone: '' }); };
  const lock = useRef(false), foreground = useRef(false), epoch = useRef(0);
  const action = async (work: () => Promise<void>) => {
    if (lock.current) return;
    lock.current = true; setBusy(true); setError('');
    try { await work(); } catch (e) { setError(e instanceof ApiError ? e.message : 'Unable to manage applications.'); }
    finally { lock.current = false; setBusy(false); }
  };
  const select = (draft: ApplicationDraft | null) => {
    setReview(null); clearPrivate(); setSelected(draft); setRequirements(draft?.requirements ?? ''); setFacts(draft?.facts ?? ''); setCover(draft?.coverNote ?? '');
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
      if (state !== 'active') { foreground.current = false; epoch.current++; setReview(null); clearPrivate(); }
      else foreground.current = true;
    });
    void action(() => refresh(true));
    return () => { foreground.current = false; epoch.current++; subscription.remove(); setReview(null); clearPrivate(); };
  }, [api, jobKey]));
  const dirty = !!selected && (requirements.trim() !== selected.requirements || facts.trim() !== selected.facts || cover.trim() !== selected.coverNote);
  const valid = !!requirements.trim() && !!facts.trim() && lineCount(requirements) <= 20 && lineCount(facts) <= 20;
  const canEdit = !selected || selected.status === 'draft' || selected.status === 'handoff_approved';
  const editable = loaded && !busy && !review && !submission && canEdit;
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
  const beginSubmission = () => void action(async () => {
    if (!selected || dirty || !selected.submissionAvailable) return;
    const stamp = epoch.current, input = { firstName: contact.firstName.trim(), lastName: contact.lastName.trim(), email: contact.email.trim(), phone: contact.phone.trim() };
    const pending = await api.reviewSubmission(selected.id, selected.revision, input);
    if (pending.draft.id !== selected.id || pending.draft.revision !== selected.revision || pending.draft.job.url !== selected.job.url ||
      pending.payload.first_name !== input.firstName || pending.payload.last_name !== input.lastName || pending.payload.email !== input.email ||
      (pending.payload.phone !== undefined && pending.payload.phone !== input.phone) || pending.payload.resume_text !== selected.tailoredResume ||
      (pending.payload.cover_letter_text !== undefined && pending.payload.cover_letter_text !== selected.coverNote)) throw new ApiError(0, 'Unexpected submission review.');
    if (foreground.current && stamp === epoch.current) setSubmission({ preview: pending, contact: input });
  });
  const approveSubmission = () => {
    if (!submission || !foreground.current || AppState.currentState !== 'active') return;
    const confirmed = submission, stamp = epoch.current;
    Alert.alert('Submit to employer?', 'Confirm that you have not already applied to this job. Send the exact reviewed personal data to the employer. This cannot be undone.', [
      { text: 'Cancel', style: 'cancel' }, { text: 'Approve and submit', onPress: () => void action(async () => {
        if (!foreground.current || epoch.current !== stamp || AppState.currentState !== 'active') return;
        clearPrivate();
        try {
          const { draft, token } = confirmed.preview;
          const result = await api.submitApplication(draft.id, draft.revision, token, confirmed.contact);
          if (result.id !== draft.id || result.job.url !== draft.job.url) throw new ApiError(0, 'Unexpected submission result.');
          replace(result);
          if (result.status === 'submission_unknown') setError('Submission outcome unknown. Check with the employer. Do not retry.');
        } catch { setError('Submission outcome not confirmed. Refresh drafts and check with the employer before taking any further action. Do not retry.'); }
      }) }
    ]);
  };
  const report = (draft: ApplicationDraft) => Alert.alert('Mark as submitted?', 'Confirm only if you personally submitted this application on the employer website. Buddy cannot verify delivery.', [
    { text: 'Cancel', style: 'cancel' }, { text: 'I submitted it', onPress: () => void action(async () => replace(await api.reportApplicationSubmitted(draft.id, draft.revision))) }
  ]);
  const remove = (id?: string) => Alert.alert(id ? 'Delete application draft?' : 'Delete all application drafts?', 'This deletes the drafts, not external applications. Minimal API dispatch records remain for up to 30 days to prevent duplicate submission.', [
    { text: 'Cancel', style: 'cancel' }, { text: 'Delete', style: 'destructive', onPress: () => void action(async () => {
      await api.deleteApplications(id); if (!id || selected?.id === id) select(null); await refresh();
    }) }
  ]);
  return <ScrollView contentContainerStyle={styles.content} keyboardShouldPersistTaps="handled">
    <Text>Tailor a resume using your verified facts. Apply manually, or review and approve a single submission when an employer-authorized API is available.</Text>
    <Busy visible={busy} /><Notice text={error} />
    {(selected || jobKey) && <>
      <Text style={styles.heading}>{selected?.job.title ?? jobTitle ?? 'New application draft'}</Text>
      {selected && <Text>{selected.job.company} · {label[selected.status]}</Text>}
      {!review && !submission && <>
        <Text>Paste up to 20 job requirements and 20 verified experience facts, one per line. Avoid sensitive details.</Text>
        <TextInput style={styles.input} accessibilityLabel="Job requirements" placeholder="Job requirements" multiline maxLength={2500} value={requirements} onChangeText={setRequirements} editable={editable} />
        <TextInput style={styles.input} accessibilityLabel="Verified experience facts" placeholder="Your verified skills and experience" multiline maxLength={2500} value={facts} onChangeText={setFacts} editable={editable} />
        {selected && <TextInput style={styles.input} accessibilityLabel="Cover note" placeholder="Cover note" multiline maxLength={4000} value={cover} onChangeText={setCover} editable={editable} />}
        {canEdit && <Button title={selected ? 'Save edits' : 'Generate draft'} disabled={!editable || !valid || (!!selected && (!dirty || !cover.trim()))} onPress={save} />}
        {selected && !dirty && canEdit && <Button title="Review browser handoff" disabled={busy} onPress={beginReview} />}
        {selected && !dirty && selected.tailoredResume && <View style={styles.card}>
          <Text style={styles.heading}>Tailored resume — text</Text><Text selectable>{selected.tailoredResume}</Text>
          <Text>Ranked from your facts only. Review, select and copy the text into your resume.</Text>
        </View>}
        {selected?.submissionAvailable && !dirty && selected.status === 'draft' && <View style={styles.card}>
          <Text style={styles.heading}>Employer-authorized submission</Text>
          <Text>Contact details stay in this review until you approve the exact application. Only supported employer forms are eligible.</Text>
          <TextInput accessibilityLabel="First name" placeholder="First name" value={contact.firstName} maxLength={100} editable={!busy} onChangeText={firstName => setContact(c => ({ ...c, firstName }))} />
          <TextInput accessibilityLabel="Last name" placeholder="Last name" value={contact.lastName} maxLength={100} editable={!busy} onChangeText={lastName => setContact(c => ({ ...c, lastName }))} />
          <TextInput accessibilityLabel="Email address" placeholder="Email" autoCapitalize="none" keyboardType="email-address" value={contact.email} maxLength={254} editable={!busy} onChangeText={email => setContact(c => ({ ...c, email }))} />
          <TextInput accessibilityLabel="Phone number" placeholder="Phone (optional)" keyboardType="phone-pad" value={contact.phone} maxLength={40} editable={!busy} onChangeText={phone => setContact(c => ({ ...c, phone }))} />
          <Button title="Review API submission" disabled={busy || !contact.firstName.trim() || !contact.lastName.trim() || !contact.email.trim()} onPress={beginSubmission} />
        </View>}
        {selected?.status === 'handoff_approved' && !dirty && <Button title="Mark manually submitted" disabled={busy} onPress={() => report(selected)} />}
      </>}
      {submission && <View style={styles.card}>
        <Text style={styles.heading}>Review exact employer submission</Text>
        <Text selectable>{submission.preview.draft.job.title} at {submission.preview.draft.job.company}</Text>
        <Text selectable>{submission.preview.draft.job.url}</Text>
        <Text selectable>{submission.preview.payload.first_name} {submission.preview.payload.last_name} · {submission.preview.payload.email}</Text>
        {submission.preview.payload.phone && <Text selectable>{submission.preview.payload.phone}</Text>}
        <Text>Resume text</Text><Text selectable>{submission.preview.payload.resume_text}</Text>
        {submission.preview.payload.cover_letter_text && <><Text>Cover note</Text><Text selectable>{submission.preview.payload.cover_letter_text}</Text></>}
        <Text>Expires {new Date(submission.preview.expiresAt).toLocaleTimeString()}. Your approval sends these details to the employer once. If delivery is uncertain, Buddy does not retry.</Text>
        <Button title="Approve and submit application" tone="primary" disabled={busy} onPress={approveSubmission} />
        <Button title="Cancel submission review" disabled={busy} onPress={clearPrivate} />
      </View>}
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
