import React, { useCallback, useEffect, useRef, useState } from 'react';
import { AppState } from 'react-native';
import { useFocusEffect } from '@react-navigation/native';
import { IncomingCallController, type CallStatus } from './incoming-call-control';
import { incomingCallNative } from './native-telephony';
import { voice } from './native-voice';
import { Button, Notice, PageScroll, Text } from './ui';

const statusText: Record<CallStatus, string> = {
  integrationPending: 'Not activated. Buddy needs a complete Android phone interface and default-phone role before it can safely control calls. Continue using your system phone app.',
  roleRequired: 'Default phone role is not held. Use your system phone app.',
  unavailable: 'Voice call control is unavailable in this build or device state.',
  noRingingCall: 'No eligible incoming call is ringing.',
  ringing: 'One eligible incoming audio call is ringing.'
};

export default function IncomingCallControlScreen() {
  const [status, setStatus] = useState<CallStatus>('unavailable');
  const [message, setMessage] = useState('');
  const [phase, setPhase] = useState(voice.snapshot().phase);
  const focused = useRef(false);
  const epoch = useRef(0);
  const [controller] = useState(() => new IncomingCallController(incomingCallNative, {
    idle: () => voice.snapshot().phase === 'idle',
    dictate: commit => voice.dictate(commit, 'call-control'),
    cancel: () => voice.cancelCallControl()
  }, setMessage));

  const refresh = useCallback(async () => {
    const current = ++epoch.current;
    try {
      const next = await incomingCallNative.status();
      if (focused.current && epoch.current === current && AppState.currentState === 'active') setStatus(next);
    } catch {
      if (focused.current && epoch.current === current) setStatus('unavailable');
    }
  }, []);

  useEffect(() => voice.subscribe(state => setPhase(state.phase)), []);
  useFocusEffect(useCallback(() => {
    focused.current = true; controller.focus(); void refresh();
    const subscription = AppState.addEventListener('change', state => {
      if (state !== 'active') {
        epoch.current++; controller.blur(); setStatus('unavailable'); setMessage('');
      } else { controller.focus(); void refresh(); }
    });
    return () => {
      focused.current = false; epoch.current++; controller.blur(); subscription.remove();
    };
  }, [controller, refresh]));

  return <PageScroll>
    <Text>Voice-controlled incoming call answering and rejection</Text>
    <Notice text={statusText[status]} />
    <Text>Once available, tap the microphone control during a ringing call and say “Buddy, answer call” or “Buddy, reject call”. Only a fresh, exact command can request an action. No automatic listening, call recording, or cloud processing.</Text>
    {status === 'ringing' && <>
      <Button title="Speak answer or reject" tone="primary" disabled={phase !== 'idle'} onPress={() => void controller.start()} />
      {phase === 'listening' && <Button title="Finish speaking" onPress={() => voice.stopDictation()} />}
      <Button title="Cancel voice control" onPress={() => controller.cancel()} />
    </>}
    <Notice text={message} />
    <Button title="Refresh status" onPress={() => void refresh()} />
  </PageScroll>;
}
