import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { isWakePhrase, VoiceController, RECOGNIZER_START_TIMEOUT_MS, type VoiceDevice } from '../src/voice';
import { VoiceConversation } from '../src/voice-conversation';
import { MAX_WAKE_ATTEMPTS, MAX_WAKE_MS, WAKE_GAP_MS, WAKE_BUSY_GAP_MS, WakeWordSession } from '../src/wake-word';

function fixture() {
  let events!: Parameters<VoiceDevice['listen']>[0];
  let foreground = true, ready = true;
  const device: VoiceDevice = {
    canDictate: vi.fn(() => true), requestMicrophone: vi.fn(async () => true),
    microphoneGranted: vi.fn(async () => true), isForeground: () => foreground,
    listen: vi.fn(callbacks => { events = callbacks; return () => {}; }),
    start: vi.fn(), stop: vi.fn(), abort: vi.fn(), recognitionIdle: vi.fn(async () => true),
    speechLimit: () => 4000, speak: vi.fn(), stopSpeaking: vi.fn(async () => {})
  };
  const voice = new VoiceController(device);
  const send = vi.fn(async (_text: string, _actions: boolean) => 'Reply');
  const conversation = new VoiceConversation({ voice, foreground: () => foreground, ready: () => ready, send });
  const activate = vi.fn(() => conversation.start());
  const wake = new WakeWordSession({ voice, eligible: () => foreground && ready && conversation.snapshot().phase === 'inactive', activate });
  return { device, voice, wake, activate, conversation, send, events: () => events,
    foreground: (v: boolean) => { foreground = v; }, ready: (v: boolean) => { ready = v; } };
}
const flush = async () => { for (let i = 0; i < 12; i++) await Promise.resolve(); };
const gap = () => vi.advanceTimersByTimeAsync(WAKE_GAP_MS);
async function arm(f: ReturnType<typeof fixture>) { expect(f.wake.start()).toBe(true); await flush(); }
async function utter(f: ReturnType<typeof fixture>, text: string) { f.events().result(text); f.events().end(); await flush(); }
beforeEach(() => vi.useFakeTimers());
afterEach(() => { vi.clearAllTimers(); vi.useRealTimers(); });

describe('foreground wake-word activation', () => {
  it('matches only the entire English phrase and optional punctuation', () => {
    for (const phrase of ['Hey Buddy', 'hey buddy!', '  Hey, Buddy?  ']) expect(isWakePhrase(phrase)).toBe(true);
    for (const phrase of ['Buddy', 'hey buddy make a call', 'I said hey buddy', 'hey somebody', 'hey buddy hey buddy', '']) expect(isWakePhrase(phrase)).toBe(false);
  });
  it('defaults off and only listens after explicit arming', async () => {
    const f = fixture();
    expect(f.wake.snapshot().phase).toBe('off');
    await vi.advanceTimersByTimeAsync(MAX_WAKE_MS);
    expect(f.device.start).not.toHaveBeenCalled();
    await arm(f); expect(f.wake.start()).toBe(false);
    expect(f.device.requestMicrophone).not.toHaveBeenCalled();
  });
  it('discards unrelated speech and trailing commands, with no chat request', async () => {
    const f = fixture(); await arm(f);
    await utter(f, 'private conversation'); await gap();
    await utter(f, 'Hey Buddy call Mom'); await gap();
    expect(f.activate).not.toHaveBeenCalled(); expect(f.send).not.toHaveBeenCalled();
    expect(f.device.start).toHaveBeenCalledTimes(3);
    expect(f.device.requestMicrophone).not.toHaveBeenCalled();
    expect(f.device.microphoneGranted).toHaveBeenCalledTimes(3);
  });
  it('waits for native end and handoff gap, starts M30.3 exactly once, then sends a fresh command with actions off', async () => {
    const f = fixture(); await arm(f);
    const old = f.events(); old.result('Hey Buddy');
    expect(f.activate).not.toHaveBeenCalled();
    old.end(); old.end(); await flush();
    expect(f.wake.snapshot().phase).toBe('handoff');
    expect(f.activate).not.toHaveBeenCalled();
    await gap(); await flush();
    expect(f.wake.snapshot().phase).toBe('off');
    expect(f.activate).toHaveBeenCalledOnce(); expect(f.send).not.toHaveBeenCalled();
    expect(f.conversation.snapshot().phase).toBe('listening');
    await utter(f, 'What is the Taj Mahal?');
    expect(f.send).toHaveBeenCalledExactlyOnceWith('What is the Taj Mahal?', false);
    expect(f.device.speak).toHaveBeenCalledOnce();
    f.conversation.end(); await flush(); await gap();
    expect(f.wake.snapshot().phase).toBe('off'); expect(f.activate).toHaveBeenCalledOnce();
  });
  it('handles terminal no-speech and speech-timeout as bounded empty windows, not a wake', async () => {
    const f = fixture(); await arm(f);
    f.events().error('no-speech'); f.events().result('Hey Buddy');
    expect(f.device.start).toHaveBeenCalledOnce();
    f.events().end(); await gap();
    f.events().error('speech-timeout'); f.events().end(); await gap();
    expect(f.activate).not.toHaveBeenCalled(); expect(f.device.start).toHaveBeenCalledTimes(3);
  });
  it('does not continue when microphone permission is revoked between windows', async () => {
    const f = fixture(); await arm(f);
    vi.mocked(f.device.microphoneGranted!).mockResolvedValue(false);
    await utter(f, 'noise'); await gap();
    expect(f.wake.snapshot().phase).toBe('off'); expect(f.device.start).toHaveBeenCalledOnce();
    expect(f.device.requestMicrophone).not.toHaveBeenCalled();
  });
  it('fails closed when recognizer is unsupported or permission is denied', async () => {
    const f = fixture(); vi.mocked(f.device.canDictate).mockReturnValue(false);
    await arm(f); expect(f.wake.snapshot().phase).toBe('off');
    expect(f.device.requestMicrophone).not.toHaveBeenCalled();
    vi.mocked(f.device.canDictate).mockReturnValue(true);
    vi.mocked(f.device.microphoneGranted!).mockResolvedValue(false);
    vi.mocked(f.device.requestMicrophone).mockResolvedValue(false);
    await arm(f); expect(f.wake.snapshot().phase).toBe('off');
    expect(f.device.start).not.toHaveBeenCalled(); expect(f.activate).not.toHaveBeenCalled();
  });
  it('stops on real native errors and discards a late result', async () => {
    const f = fixture(); await arm(f);
    f.events().error('network'); f.events().result('Hey Buddy'); f.events().end(); await gap();
    expect(f.wake.snapshot().phase).toBe('off'); expect(f.device.abort).not.toHaveBeenCalled();
    expect(f.activate).not.toHaveBeenCalled(); expect(f.device.start).toHaveBeenCalledOnce();
  });
  it('backs off twice for a busy offline engine and never switches to system recognition', async () => {
    const f = fixture(); await arm(f);
    for (let attempt = 0; attempt < 2; attempt++) {
      f.events().error('busy'); f.events().end();
      expect(f.wake.snapshot().phase).toBe('waiting');
      await vi.advanceTimersByTimeAsync(WAKE_BUSY_GAP_MS); await flush();
    }
    f.events().error('busy'); f.events().end();
    expect(f.wake.snapshot().phase).toBe('off');
    expect(vi.mocked(f.device.start).mock.calls.every(([purpose]) => purpose === 'wake')).toBe(true);
    expect(f.activate).not.toHaveBeenCalled();
  });
  it('retries a startup timeout only after the native end and detects the next wake', async () => {
    const f = fixture(); f.device.requiresReadyEvent = true;
    await arm(f);
    await vi.advanceTimersByTimeAsync(RECOGNIZER_START_TIMEOUT_MS);
    expect(f.device.abort).toHaveBeenCalledOnce();
    expect(f.device.start).toHaveBeenCalledOnce();
    f.events().end(); await flush();
    expect(f.wake.snapshot().phase).toBe('waiting');
    await vi.advanceTimersByTimeAsync(WAKE_BUSY_GAP_MS); await flush();
    expect(f.device.start).toHaveBeenCalledTimes(2);
    f.events().ready(); await utter(f, 'Hey Buddy'); await gap();
    expect(f.activate).toHaveBeenCalledOnce();
  });
  it('does not rearm after explicit stop during startup teardown', async () => {
    const f = fixture(); f.device.requiresReadyEvent = true;
    await arm(f); await vi.advanceTimersByTimeAsync(RECOGNIZER_START_TIMEOUT_MS);
    f.wake.stop(); f.events().end();
    await vi.advanceTimersByTimeAsync(WAKE_BUSY_GAP_MS * 2);
    expect(f.device.start).toHaveBeenCalledOnce();
    expect(f.activate).not.toHaveBeenCalled();
    expect(f.wake.snapshot().phase).toBe('off');
  });
  it('disarms while permission is pending without starting capture', async () => {
    const f = fixture(); let grant!: (v: boolean) => void;
    vi.mocked(f.device.microphoneGranted!).mockResolvedValue(false);
    vi.mocked(f.device.requestMicrophone).mockReturnValue(new Promise(resolve => { grant = resolve; }));
    expect(f.wake.start()).toBe(true); await flush();
    f.wake.stop(); grant(true); await flush();
    expect(f.device.start).not.toHaveBeenCalled(); expect(f.wake.snapshot().phase).toBe('off');
  });
  it('disarms during capture; late native results cannot trigger activation', async () => {
    const f = fixture(); await arm(f);
    f.wake.stop(); f.events().result('Hey Buddy'); f.events().end(); await gap();
    expect(f.device.abort).toHaveBeenCalledOnce(); expect(f.activate).not.toHaveBeenCalled();
  });
  it('disarms on loss of foreground during the handoff and does not reactivate on return', async () => {
    const f = fixture(); await arm(f); await utter(f, 'Hey Buddy');
    f.foreground(false); await gap(); f.foreground(true); await gap();
    expect(f.activate).not.toHaveBeenCalled(); expect(f.wake.snapshot().phase).toBe('off');
  });
  it('disallows activation when the chat becomes ineligible before native end', async () => {
    const f = fixture(); await arm(f); f.ready(false); await utter(f, 'Hey Buddy'); await gap();
    expect(f.activate).not.toHaveBeenCalled(); expect(f.wake.snapshot().phase).toBe('off');
  });
  it('does not cancel unrelated voice playback if it starts during the gap', async () => {
    const f = fixture(); await arm(f); await utter(f, 'Hey Buddy');
    await f.voice.speak('caller', 'caller'); await gap();
    expect(f.device.stopSpeaking).not.toHaveBeenCalled(); expect(f.activate).not.toHaveBeenCalled();
    expect(f.wake.snapshot().phase).toBe('off'); expect(f.voice.snapshot().phase).toBe('speaking');
  });
  it('bounds attempts even when the recognizer quickly returns empty windows', async () => {
    const f = fixture(); await arm(f);
    for (let i = 0; i < MAX_WAKE_ATTEMPTS; i++) { f.events().end(); await gap(); }
    expect(f.device.start).toHaveBeenCalledTimes(MAX_WAKE_ATTEMPTS);
    expect(f.wake.snapshot().phase).toBe('off');
  });
  it('disarms at the five-minute deadline even during capture', async () => {
    const f = fixture(); await arm(f);
    // Complete short windows without exceeding the attempt bound.
    for (let elapsed = 0; elapsed < MAX_WAKE_MS - 20000; elapsed += 20000) {
      await vi.advanceTimersByTimeAsync(20000 - WAKE_GAP_MS);
      f.events().end(); await gap();
    }
    await vi.advanceTimersByTimeAsync(20000);
    expect(f.wake.snapshot().phase).toBe('off');
    expect(f.device.abort).toHaveBeenCalled();
    expect(f.activate).not.toHaveBeenCalled();
  });
});
