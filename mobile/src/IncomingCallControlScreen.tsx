import React, { useCallback, useRef, useState } from 'react';
import { AppState } from 'react-native';
import { useFocusEffect } from '@react-navigation/native';
import { dialerPreview } from './native-telephony';
import { Button, Notice, PageScroll, Text } from './ui';

export default function IncomingCallControlScreen() {
  const [available, setAvailable] = useState(false);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const focused = useRef(false);
  const opening = useRef(false);
  const generation = useRef(0);
  const refresh = useCallback(async () => {
    const stamp = ++generation.current;
    let supported = false;
    try { supported = await dialerPreview.available(); } catch { /* unsupported build */ }
    if (focused.current && generation.current === stamp && AppState.currentState === 'active') setAvailable(supported);
  }, []);
  useFocusEffect(useCallback(() => {
    focused.current = true; void refresh();
    const subscription = AppState.addEventListener('change', state => {
      if (state !== 'active') { generation.current++; setAvailable(false); }
      else void refresh();
    });
    return () => { focused.current = false; generation.current++; subscription.remove(); };
  }, [refresh]));
  const open = async () => {
    if (opening.current || !focused.current || AppState.currentState !== 'active') return;
    opening.current = true; setBusy(true); setMessage('');
    try { await dialerPreview.open(); }
    catch { if (focused.current) setMessage('Could not open the native phone preview.'); }
    finally { opening.current = false; if (focused.current) setBusy(false); }
  };
  return <PageScroll>
    <Text>Android voice call control</Text>
    {available ? <>
      <Notice text="Developer preview only. Use a spare test device or emulator; do not replace your everyday Phone app. Android requires explicit default Phone selection." />
      <Text>Open the native phone preview to configure call notifications and choose Buddy in Android settings. During one eligible incoming audio call, unlock the phone, tap the voice control and say “Buddy, answer call” or “Buddy, reject call”. Touch controls remain available.</Text>
      <Button title="Open native phone preview" tone="primary" disabled={busy} onPress={() => void open()} />
    </> : <Notice text="Default-phone control is disabled in this build. Continue using your existing Phone app. An explicitly opted-in debug build is required for device testing." />}
    <Text>No background listening, call recording, or backend voice processing. The native phone interface works independently of Buddy's account session and internet connection.</Text>
    <Notice text={message} />
    <Button title="Refresh status" disabled={busy} onPress={() => void refresh()} />
  </PageScroll>;
}
