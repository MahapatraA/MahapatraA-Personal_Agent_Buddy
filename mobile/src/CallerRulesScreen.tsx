import React, { useCallback, useRef, useState } from 'react';
import { AppState, View } from 'react-native';
import { useFocusEffect } from '@react-navigation/native';
import type { CallerAnnouncementsController } from './caller-announcements';
import { type AnnouncementMode, type CallerRules, defaultCallerRules, evaluateCallerRules,
  clockMinutes, validCallerLabel, validatedCallerRules, MAX_CALLER_RULES } from './caller-rules';
import { Button, Notice, PageScroll, Switch, Text, TextInput } from './ui';

const modeNames: Record<AnnouncementMode, string> = { name: 'Speak name', generic: 'Generic alert', off: 'No Buddy alert' };
const options: AnnouncementMode[] = ['name', 'generic', 'off'];
const unidentifiedOptions: ('generic' | 'off')[] = ['generic', 'off'];

function ModePicker<T extends AnnouncementMode>({ value, set, choices }: {
  value: T; set: (mode: T) => void; choices: readonly T[];
}) {
  return <View style={{ flexDirection: 'row', gap: 8, flexWrap: 'wrap' }}>
    {choices.map(mode => <Button key={mode} title={modeNames[mode]} tone={value === mode ? 'primary' : 'secondary'}
      accessibilityLabel={modeNames[mode] + (value === mode ? ', selected' : '')} onPress={() => set(mode)} />)}
  </View>;
}

export default function CallerRulesScreen({ manager, openAnnouncements }: {
  manager: CallerAnnouncementsController; openAnnouncements: () => void;
}) {
  const [draft, setDraft] = useState<CallerRules>(() => manager.rulesSnapshot());
  const [label, setLabel] = useState('');
  const [mode, setMode] = useState<AnnouncementMode>('name');
  const [priority, setPriority] = useState(false);
  const [previewLabel, setPreviewLabel] = useState('');
  const [previewTime, setPreviewTime] = useState('12:00');
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState('');
  const [success, setSuccess] = useState(false);
  const focused = useRef(false);
  const saving = useRef(false);
  const active = () => focused.current && AppState.currentState === 'active';

  useFocusEffect(useCallback(() => {
    focused.current = true;
    setDraft(manager.rulesSnapshot());
    setLabel(''); setPriority(false); setMode('name'); setNotice('');
    return () => { focused.current = false; };
  }, [manager]));

  const update = (next: CallerRules) => { setDraft(next); setNotice(''); };
  const message = (text: string, ok = false) => { setNotice(text); setSuccess(ok); };
  const add = () => {
    const name = label.trim();
    if (!validCallerLabel(name)) { message('Use the exact contact display name (letters and common name punctuation only).'); return; }
    const matching = draft.overrides.findIndex(rule => rule.label.normalize('NFC').toLowerCase() === name.normalize('NFC').toLowerCase());
    const overrides = draft.overrides.slice();
    const rule = { label: name, mode, priority: mode !== 'off' && priority };
    if (matching >= 0) overrides[matching] = rule;
    else {
      if (overrides.length >= MAX_CALLER_RULES) { message('Remove a rule before adding another.'); return; }
      overrides.push(rule);
    }
    update({ ...draft, overrides }); setLabel(''); setMode('name'); setPriority(false);
  };
  const apply = async () => {
    if (!active() || saving.current) return;
    if (label.trim()) { message('Add or clear the contact rule before applying.'); return; }
    if (!validatedCallerRules(draft)) { message('Check quiet hours (valid HH:MM times with different start and end) and contact rules.'); return; }
    saving.current = true; setBusy(true); setNotice('');
    try {
      const changed = await manager.applyRules(draft);
      if (active()) message(changed ? 'Rules applied for this session. Voice alerts are off until you enable them again.' :
        'Rules not applied. Return to Buddy and try again.', changed);
    } catch {
      if (active()) message('Could not apply rules. Voice alerts have been revoked locally; check announcement settings.');
    } finally {
      saving.current = false;
      if (focused.current) setBusy(false);
    }
  };

  const minute = clockMinutes(previewTime);
  const preview = minute === null ? null : evaluateCallerRules(draft, previewLabel.trim() || null, minute);
  return <PageScroll>
    <Text>Choose when Buddy speaks about an incoming caller. Rules affect only Buddy's voice, not your ringtone, spam filtering or call handling.</Text>
    <Text>Rules stay on this device for the current signed-in session. They reset on sign-out or app restart. Changing them turns voice announcements off until you authorize them again.</Text>
    <Text accessibilityRole="header" style={{ fontWeight: '700', fontSize: 19 }}>Default alerts</Text>
    <Text>Identified contact</Text>
    <ModePicker value={draft.identified} choices={options} set={identified => update({ ...draft, identified })} />
    <Text>Unidentified caller (including hidden or unresolved names)</Text>
    <ModePicker value={draft.unidentified} choices={unidentifiedOptions} set={unidentified => update({ ...draft, unidentified })} />

    <Text accessibilityRole="header" style={{ fontWeight: '700', fontSize: 19 }}>Quiet hours</Text>
    <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 12 }}>
      <Text style={{ flex: 1 }}>Skip Buddy alerts during quiet hours</Text>
      <Switch accessibilityLabel="Quiet hours" value={draft.quiet !== null} onValueChange={enabled =>
        update({ ...draft, quiet: enabled ? { start: '22:00', end: '08:00' } : null })} />
    </View>
    {draft.quiet && <>
      <Text>Device local time (24-hour HH:MM, can span midnight)</Text>
      <TextInput accessibilityLabel="Quiet hours start" placeholder="Start (HH:MM)" value={draft.quiet.start} maxLength={5}
        onChangeText={start => update({ ...draft, quiet: { ...draft.quiet!, start } })} autoCorrect={false} />
      <TextInput accessibilityLabel="Quiet hours end" placeholder="End (HH:MM)" value={draft.quiet.end} maxLength={5}
        onChangeText={end => update({ ...draft, quiet: { ...draft.quiet!, end } })} autoCorrect={false} />
    </>}

    <Text accessibilityRole="header" style={{ fontWeight: '700', fontSize: 19 }}>Contact exceptions</Text>
    <Text>Exact display-name rules override the default. Matching a name does not verify identity; different contacts may have the same label. Mark an exception as priority only if it may bypass Buddy's quiet hours. Android silent mode and Do Not Disturb still apply. Locked/background alerts require separate opt-in.</Text>
    {draft.overrides.map(rule => <View key={rule.label.normalize('NFC').toLowerCase()} style={{ gap: 6 }}>
      <Text>{rule.label}: {modeNames[rule.mode]}{rule.priority ? ' · Priority' : ''}</Text>
      <View style={{ flexDirection: 'row', gap: 8 }}>
        <Button title="Edit" accessibilityLabel={'Edit rule for ' + rule.label} onPress={() => { setLabel(rule.label); setMode(rule.mode); setPriority(rule.priority); }} />
        <Button title="Remove" tone="danger" accessibilityLabel={'Remove rule for ' + rule.label} onPress={() =>
          update({ ...draft, overrides: draft.overrides.filter(item => item.label !== rule.label) })} />
      </View>
    </View>)}
    <TextInput placeholder="Exact contact name" value={label} onChangeText={setLabel} maxLength={80} autoCorrect={false} />
    <ModePicker value={mode} choices={options} set={next => { setMode(next); if (next === 'off') setPriority(false); }} />
    <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 12 }}>
      <Text style={{ flex: 1 }}>Priority: bypass Buddy quiet hours</Text>
      <Switch accessibilityLabel="Priority contact" disabled={mode === 'off'} value={priority} onValueChange={setPriority} />
    </View>
    <Button title="Add or update contact exception" disabled={!label.trim()} onPress={add} />
    <Button title="Clear contact editor" disabled={!label && mode === 'name' && !priority} onPress={() => { setLabel(''); setMode('name'); setPriority(false); }} />

    <Text accessibilityRole="header" style={{ fontWeight: '700', fontSize: 19 }}>Preview rules</Text>
    <Text>Simulate a caller and time. This does not call anyone or play audio.</Text>
    <TextInput placeholder="Test contact name (blank = unidentified)" value={previewLabel} onChangeText={setPreviewLabel} maxLength={80} />
    <TextInput placeholder="Test local time (HH:MM)" value={previewTime} onChangeText={setPreviewTime} maxLength={5} autoCorrect={false} />
    <Text accessibilityLiveRegion="polite">{!preview || preview.reason === 'invalid' ? 'Check the rules and preview inputs.' :
      preview.text ? 'Buddy would say: ' + preview.text : preview.reason === 'quiet' ? 'No Buddy alert during quiet hours.' : 'No Buddy voice alert.'}</Text>
    <Text>Preview assumes voice alerts are enabled and Android permits them.</Text>
    <Button title="Apply session rules (turns alerts off)" tone="primary" disabled={busy} onPress={() => void apply()} />
    <Notice text={notice} success={success} />
    <Button title="Reset draft to defaults" disabled={busy} onPress={() => { update(defaultCallerRules()); setLabel(''); setMode('name'); setPriority(false); }} />
    <Button title="Manage announcement consent" disabled={busy} onPress={openAnnouncements} />
  </PageScroll>;
}
