import React, { useCallback, useRef, useState } from 'react';
import { AppState, Keyboard, View, StyleSheet } from 'react-native';
import { useFocusEffect } from '@react-navigation/native';
import { telephony } from './native-telephony';
import { type DialContact, validContactName } from './telephony';
import { Busy, Button, Notice, PageScroll, Text, TextInput } from './ui';
import { palette } from './ux';

export default function ContactsScreen({ initialName = '' }: { initialName?: string }) {
  const [name, setName] = useState(initialName);
  const [results, setResults] = useState<DialContact[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState('');
  const focused = useRef(false);
  const generation = useRef(0);
  const lock = useRef(false);
  const initialLookup = useRef<string | undefined>(undefined);
  const available = telephony.available();

  useFocusEffect(useCallback(() => {
    focused.current = true; setBusy(lock.current);
    function clear() { generation.current++; setResults(null); setNotice(''); }
    const subscription = AppState.addEventListener('change', state => {
      if (state !== 'active') clear();
    });
    // A fresh voice/typed call command already names the contact. With existing
    // permission, look it up once instead of requiring another Find tap.
    // Still never pick a number, request a new permission, or dial automatically.
    if (initialName && initialLookup.current !== initialName && validContactName(initialName) && available && !lock.current) {
      initialLookup.current = initialName;
      setName(initialName); setResults(null); setNotice('');
      const epoch = ++generation.current;
      lock.current = true; setBusy(true);
      const current = () => focused.current && AppState.currentState === 'active' && generation.current === epoch;
      void (async () => {
        try {
          const granted = await telephony.contactsGranted();
          if (!current()) return;
          if (!granted) { setNotice('Tap Find contact to authorize contacts access.'); return; }
          const matches = await telephony.findContacts(initialName);
          if (current()) setResults(matches);
        } catch { if (current()) setNotice('Could not look up this contact. Tap Find contact to retry.'); }
        finally { lock.current = false; if (focused.current) setBusy(false); }
      })();
    }
    return () => { focused.current = false; generation.current++; subscription.remove(); setResults(null); setNotice(''); };
  }, [initialName, available]));

  const active = () => focused.current && AppState.currentState === 'active';
  const search = async () => {
    const query = name.trim();
    if (!active() || lock.current || !available || !validContactName(query)) return;
    Keyboard.dismiss();
    lock.current = true; setBusy(true); setNotice(''); setResults(null);
    const epoch = ++generation.current;
    try {
      const granted = await telephony.requestContacts();
      if (!active()) return;
      if (epoch !== generation.current) {
        setNotice(granted ? 'Permission updated. Tap Find contact again.' : 'Contacts permission is needed. You can retry or enable it in device settings.');
        return;
      }
      if (!granted) { setNotice('Contacts permission was not granted. You can retry or enable it in device settings.'); return; }
      const matches = await telephony.findContacts(query);
      if (active() && generation.current === epoch) setResults(matches);
    } catch {
      if (active() && generation.current === epoch) setNotice('Could not look up the contact. Check permission and try a saved name.');
    } finally {
      lock.current = false;
      if (focused.current) setBusy(false);
    }
  };

  const dial = async (contact: DialContact) => {
    if (!active() || lock.current || !results?.some(item => item.name === contact.name && item.number === contact.number)) return;
    lock.current = true; setBusy(true); setNotice(''); setResults(null);
    const epoch = ++generation.current;
    try {
      // Revalidate the exact selected record and permission after the explicit
      // tap; stale contacts or a provider change must never prefill a number.
      const current = await telephony.findContacts(name.trim());
      if (!active() || generation.current !== epoch) return;
      if (!current.some(x => x.name === contact.name && x.number === contact.number)) {
        setNotice('Contact changed. Search again before dialing.'); return;
      }
      await telephony.openDialer(contact.number);
    }
    catch { if (active() && generation.current === epoch) setNotice('Could not open the phone dialer. Search again to retry.'); }
    finally { lock.current = false; if (focused.current) setBusy(false); }
  };

  return <PageScroll>
    <Text>Find a contact saved on this Android device. Names and numbers stay on your device and are not sent to the Buddy server or AI provider.</Text>
    {!available ? <Notice text="Contact dialing needs a native Android Buddy build. It is unavailable in this runtime." /> : <>
      <TextInput accessibilityLabel="Contact name" placeholder="e.g. Mom" value={name} maxLength={80} editable={!busy} onChangeText={value => {
        generation.current++; setName(value); setResults(null); setNotice('');
      }} />
      <Button title="Find contact" tone="primary" disabled={busy || !validContactName(name.trim())} onPress={() => void search()} />
      <Busy visible={busy} label="Working on device…" />
      <Notice text={notice} />
      {results?.length === 0 && <Text>No matching contact. Check the saved name and try again.</Text>}
      {!!results?.length && <Text accessibilityRole="header">Choose a number to open in your phone app. You must tap Call there to place the call.</Text>}
      {results?.map(contact => <View key={contact.name + ":" + contact.number} style={styles.contact}>
        <Text style={styles.name}>{contact.name}</Text>
        <Text selectable>{contact.number}</Text>
        <Button title="Open dialer" accessibilityLabel={'Open dialer for ' + contact.name + ', ' + contact.number} disabled={busy} onPress={() => void dial(contact)} />
      </View>)}
    </>}
  </PageScroll>;
}

const styles = StyleSheet.create({
  contact: { backgroundColor: palette.surface, borderColor: palette.border, borderWidth: 1, borderRadius: 12, padding: 12, gap: 8 },
  name: { fontWeight: '700' }
});
