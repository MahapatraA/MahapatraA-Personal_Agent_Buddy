import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { VoiceController, type VoiceDevice } from '../src/voice';
import { VoiceConversation, isVoiceStop, conversationalNarration, MAX_VOICE_SESSION_MS, MAX_VOICE_TURNS, VOICE_TURN_GAP_MS, MAX_VOICE_EMPTY_RETRIES, VOICE_RECOVERY_GAP_MS } from '../src/voice-conversation';

function fixture() {
  let events!: Parameters<VoiceDevice['listen']>[0];
  let done!: () => void;
  let playbackError!: () => void;
  let foreground = true, ready = true;
  const device: VoiceDevice = {
    canDictate: vi.fn(() => true), requestMicrophone: vi.fn(async () => true), microphoneGranted: vi.fn(async () => false), isForeground: () => foreground,
    listen: vi.fn(callbacks => { events = callbacks; return () => {}; }), start: vi.fn(), stop: vi.fn(), abort: vi.fn(),
    recognitionIdle: vi.fn(async () => true), speechLimit: () => 4000,
    speak: vi.fn((_text, callback, error) => { done = callback; playbackError = error; }), stopSpeaking: vi.fn(async () => {})
  };
  let granted = false;
  vi.mocked(device.microphoneGranted!).mockImplementation(async () => granted);
  vi.mocked(device.requestMicrophone).mockImplementation(async () => { granted = true; return true; });
  const voice = new VoiceController(device);
  const send = vi.fn<(text: string, actions: boolean) => Promise<string | null>>().mockResolvedValue('Buddy reply');
  const conversation = new VoiceConversation({ voice, foreground: () => foreground, ready: () => ready, send });
  return { device, voice, conversation, send, events: () => events, done: () => done, playbackError: () => playbackError,
    foreground: (value: boolean) => { foreground = value; }, ready: (value: boolean) => { ready = value; } };
}
const flush = async () => { for (let i = 0; i < 16; i++) await Promise.resolve(); };
async function begin(f: ReturnType<typeof fixture>) {
  expect(f.conversation.start()).toBe(true);
  await flush();
  expect(f.voice.snapshot().phase).toBe('listening');
}
async function utter(f: ReturnType<typeof fixture>, text: string) {
  f.events().result(text); f.events().end(); await flush();
}
async function next(f: ReturnType<typeof fixture>) {
  f.done()(); await vi.advanceTimersByTimeAsync(VOICE_TURN_GAP_MS); await flush();
}

beforeEach(() => vi.useFakeTimers());
afterEach(() => { vi.clearAllTimers(); vi.useRealTimers(); });

describe('foreground voice conversation', () => {
  it('speaks readable prose and retains links and code in chat instead of reading raw URLs', () => {
    expect(conversationalNarration('# Results\n**One** match\n[Apply](https://example.org/job)\nhttps://example.org/job\n```js\nconst x = 1;\n```')).toBe('Results\nOne match\nApply\nLinks or code are available in the chat.');
    expect(conversationalNarration('Hello')).toBe('Hello');
  });
  it('starts with narration, then alternates multiple follow-ups without overlapping capture', async () => {
    const f = fixture();
    expect(f.conversation.start(false, 'Your briefing')).toBe(true);
    expect(f.voice.snapshot().phase).toBe('speaking');
    expect(f.device.start).not.toHaveBeenCalled();
    await next(f);
    await utter(f, 'first question');
    await next(f);
    await utter(f, 'second question');
    expect(f.send.mock.calls).toEqual([['first question', false], ['second question', false]]);
    expect(f.voice.snapshot().phase).toBe('speaking');
    f.conversation.end();
    await vi.advanceTimersByTimeAsync(VOICE_TURN_GAP_MS);
    expect(f.device.start).toHaveBeenCalledTimes(2);
  });
  it('does not start capture after losing foreground during initial narration', async () => {
    const f = fixture();
    expect(f.conversation.start(false, 'Your briefing')).toBe(true);
    f.foreground(false);
    await next(f);
    expect(f.device.start).not.toHaveBeenCalled();
    expect(f.conversation.snapshot().phase).toBe('inactive');
  });
  it('requires explicit start, final transcript, and serializes recognition, request and speech', async () => {
    const f = fixture();
    expect(f.device.start).not.toHaveBeenCalled();
    f.ready(false); expect(f.conversation.start()).toBe(false);
    f.ready(true); await begin(f);
    expect(f.conversation.start()).toBe(false);
    f.events().result('Show my calendar');
    expect(f.send).not.toHaveBeenCalled();
    const old = f.events();
    f.events().end(); await flush();
    expect(f.send).toHaveBeenCalledExactlyOnceWith('Show my calendar', false);
    expect(f.device.speak).toHaveBeenCalledExactlyOnceWith('Buddy reply', expect.any(Function), expect.any(Function));
    expect(f.conversation.snapshot().phase).toBe('speaking');
    old.result('late transcript'); old.end();
    expect(f.send).toHaveBeenCalledOnce();
    expect(f.device.start).toHaveBeenCalledOnce();
    f.done()();
    await vi.advanceTimersByTimeAsync(VOICE_TURN_GAP_MS - 1);
    expect(f.device.start).toHaveBeenCalledOnce();
    await vi.advanceTimersByTimeAsync(1); await flush();
    expect(f.device.start).toHaveBeenCalledTimes(2);
    await utter(f, 'What about tomorrow?');
    expect(f.send).toHaveBeenLastCalledWith('What about tomorrow?', false);
    expect(f.conversation.snapshot().turns).toBe(2);
  });
  it('consumes explicit action opt-in on only the current spoken turn', async () => {
    const f = fixture(); await begin(f);
    f.conversation.authorizeNextTurn(true);
    expect(f.conversation.snapshot().allowActions).toBe(true);
    await utter(f, 'Schedule OA tomorrow at 6 pm');
    expect(f.send).toHaveBeenLastCalledWith('Schedule OA tomorrow at 6 pm', true);
    expect(f.conversation.snapshot().allowActions).toBe(false);
    f.conversation.authorizeNextTurn(true); // playback cannot authorize another turn
    await next(f);
    await utter(f, 'Yes, do it');
    expect(f.send).toHaveBeenLastCalledWith('Yes, do it', false);
  });
  it('supports exact local stop phrases, not arbitrary mentions or model replies', async () => {
    expect(isVoiceStop('Hey Buddy, end voice chat!')).toBe(true);
    expect(isVoiceStop('Explain how to stop voice chat')).toBe(false);
    const f = fixture(); f.send.mockResolvedValueOnce('End voice chat');
    await begin(f); await utter(f, 'Hello'); await next(f);
    expect(f.conversation.snapshot().phase).toBe('listening');
    await utter(f, 'Buddy, stop voice conversation');
    expect(f.conversation.snapshot().phase).toBe('inactive');
    expect(f.send).toHaveBeenCalledOnce();
  });
  it('suppresses a late backend reply after ending an already submitted turn', async () => {
    const f = fixture(); let resolve!: (reply: string) => void;
    f.send.mockReturnValueOnce(new Promise(r => { resolve = r; }));
    await begin(f); await utter(f, 'Summarise my inbox');
    expect(f.conversation.snapshot().phase).toBe('processing');
    expect(f.device.speak).not.toHaveBeenCalled();
    f.conversation.end();
    resolve('private reply'); await flush(); await vi.advanceTimersByTimeAsync(1000);
    expect(f.device.speak).not.toHaveBeenCalled();
    expect(f.device.start).toHaveBeenCalledOnce();
  });
  it('stops on missing response, denied permission and native error without resending', async () => {
    const f = fixture(); f.send.mockResolvedValueOnce(null);
    await begin(f); await utter(f, 'hello');
    expect(f.conversation.snapshot().phase).toBe('inactive'); expect(f.device.speak).not.toHaveBeenCalled();
    const denied = fixture(); vi.mocked(denied.device.requestMicrophone).mockResolvedValue(false);
    denied.conversation.start(); await flush();
    expect(denied.device.start).not.toHaveBeenCalled(); expect(denied.conversation.snapshot().phase).toBe('inactive');
    const failed = fixture(); await begin(failed); failed.events().error(); failed.events().end(); await flush();
    expect(failed.send).not.toHaveBeenCalled(); expect(failed.conversation.snapshot().phase).toBe('inactive');
  });
  it('retries silence a bounded number of times without sending or carrying action consent', async () => {
    const f = fixture(); await begin(f); f.conversation.authorizeNextTurn(true);
    for (let i = 0; i < MAX_VOICE_EMPTY_RETRIES; i++) {
      f.events().error('no-speech'); f.events().end();
      expect(f.conversation.snapshot().phase).toBe('between');
      expect(f.conversation.snapshot().allowActions).toBe(false);
      await vi.advanceTimersByTimeAsync(VOICE_RECOVERY_GAP_MS); await flush();
      expect(f.conversation.snapshot().phase).toBe('listening');
    }
    f.events().end(); await flush();
    expect(f.send).not.toHaveBeenCalled(); expect(f.conversation.snapshot().phase).toBe('inactive');
    expect(f.device.start).toHaveBeenCalledTimes(MAX_VOICE_EMPTY_RETRIES + 1);
  });
  it('does not prompt again when microphone permission is revoked between turns', async () => {
    const f = fixture(); await begin(f); await utter(f, 'Hello');
    vi.mocked(f.device.microphoneGranted!).mockResolvedValue(false);
    await next(f);
    expect(f.conversation.snapshot().phase).toBe('inactive');
    expect(f.device.requestMicrophone).toHaveBeenCalledOnce();
  });
  it('uses system speech only when explicitly selected and cancels that capture', async () => {
    const f = fixture(); expect(f.conversation.start(true)).toBe(true); await flush();
    expect(f.device.start).toHaveBeenCalledExactlyOnceWith('conversation-network');
    f.conversation.end(); f.events().end(); await flush();
    expect(f.device.abort).toHaveBeenCalledOnce(); expect(f.send).not.toHaveBeenCalled();
    await begin(f); expect(f.device.start).toHaveBeenLastCalledWith('conversation');
  });
  it('interrupts only after confirmed playback stop and then listens again', async () => {
    const f = fixture(); await begin(f); await utter(f, 'hello');
    let stop!: () => void;
    vi.mocked(f.device.stopSpeaking).mockReturnValueOnce(new Promise(r => { stop = r; }));
    const work = f.conversation.interrupt();
    await vi.advanceTimersByTimeAsync(VOICE_TURN_GAP_MS * 2);
    expect(f.device.start).toHaveBeenCalledOnce();
    stop(); await work;
    await vi.advanceTimersByTimeAsync(VOICE_TURN_GAP_MS); await flush();
    expect(f.conversation.snapshot().phase).toBe('listening');
    expect(f.device.start).toHaveBeenCalledTimes(2);
  });
  it('ends on native playback error rather than automatically opening the microphone', async () => {
    const f = fixture(); await begin(f); await utter(f, 'hello');
    f.playbackError()(); await flush(); await vi.advanceTimersByTimeAsync(VOICE_TURN_GAP_MS);
    expect(f.conversation.snapshot().phase).toBe('inactive');
    expect(f.device.start).toHaveBeenCalledOnce();
  });
  it('fails closed when stopping playback cannot be confirmed', async () => {
    const f = fixture(); await begin(f); await utter(f, 'hello');
    vi.mocked(f.device.stopSpeaking).mockRejectedValue(Error('native stop failed'));
    await f.conversation.interrupt();
    expect(f.conversation.snapshot().phase).toBe('inactive');
    await vi.advanceTimersByTimeAsync(VOICE_TURN_GAP_MS * 2);
    expect(f.device.start).toHaveBeenCalledOnce();
    expect(f.voice.snapshot().phase).toBe('cancelling');
    expect(f.conversation.start()).toBe(false);
  });
  it('never opens the microphone after backgrounding or losing screen focus', async () => {
    const f = fixture(); await begin(f);
    f.foreground(false);
    f.events().result('private'); f.events().end(); await flush();
    expect(f.send).not.toHaveBeenCalled();
    expect(f.conversation.snapshot().phase).toBe('inactive');
    const between = fixture(); await begin(between); await utter(between, 'hello'); between.done()();
    between.foreground(false); await vi.advanceTimersByTimeAsync(VOICE_TURN_GAP_MS);
    expect(between.device.start).toHaveBeenCalledOnce();
    expect(between.conversation.snapshot().phase).toBe('inactive');
  });
  it('cancels pending permission and ignores old callbacks across sessions', async () => {
    const f = fixture(); let grant!: (value: boolean) => void;
    vi.mocked(f.device.requestMicrophone).mockReturnValueOnce(new Promise(r => { grant = r; }));
    f.conversation.start(); f.conversation.end(); grant(true); await flush();
    expect(f.device.start).not.toHaveBeenCalled();
    await begin(f); const old = f.events();
    f.conversation.end(); old.end(); await flush();
    await begin(f); old.result('old'); old.end(); await flush();
    expect(f.send).not.toHaveBeenCalled(); expect(f.conversation.snapshot().phase).toBe('listening');
  });
  it('does not cancel another feature or overlap audio during API processing', async () => {
    const f = fixture(); let resolve!: (reply: string) => void;
    f.send.mockReturnValueOnce(new Promise(r => { resolve = r; }));
    await begin(f); await utter(f, 'hello');
    await f.voice.speak('incoming call', 'caller');
    resolve('reply'); await flush();
    expect(f.conversation.snapshot().phase).toBe('inactive');
    expect(f.device.stopSpeaking).not.toHaveBeenCalled();
    expect(f.device.speak).toHaveBeenCalledExactlyOnceWith('incoming call', expect.any(Function), expect.any(Function));
  });
  it('ends after the bounded turn count and the explicit session deadline', async () => {
    const f = fixture(); await begin(f);
    for (let i = 0; i < MAX_VOICE_TURNS; i++) { await utter(f, 'hello'); await next(f); }
    expect(f.send).toHaveBeenCalledTimes(MAX_VOICE_TURNS);
    expect(f.device.start).toHaveBeenCalledTimes(MAX_VOICE_TURNS);
    expect(f.conversation.snapshot().phase).toBe('inactive');
    const expiring = fixture(); expiring.send.mockReturnValue(new Promise(() => {}));
    await begin(expiring); await utter(expiring, 'hello');
    await vi.advanceTimersByTimeAsync(MAX_VOICE_SESSION_MS);
    expect(expiring.conversation.snapshot().phase).toBe('inactive');
  });
});


describe('conversation startup recovery', () => {
  it('retries a timed-out startup only after native teardown, preserving consent boundaries', async () => {
    const f = fixture(); f.device.requiresReadyEvent = true;
    expect(f.conversation.start()).toBe(true); await flush();
    expect(f.voice.snapshot().phase).toBe('starting');
    await vi.advanceTimersByTimeAsync(10000);
    expect(f.device.abort).toHaveBeenCalledOnce();
    expect(f.device.start).toHaveBeenCalledOnce();
    f.events().end();
    expect(f.conversation.snapshot().phase).toBe('between');
    expect(f.conversation.snapshot().allowActions).toBe(false);
    await vi.advanceTimersByTimeAsync(VOICE_RECOVERY_GAP_MS); await flush();
    expect(f.device.start).toHaveBeenCalledTimes(2); expect(f.device.requestMicrophone).toHaveBeenCalledOnce();
    f.events().ready(); await utter(f, 'hello');
    expect(f.send).toHaveBeenCalledExactlyOnceWith('hello', false);
  });
  it('never retries a timed-out startup if the user ends the conversation', async () => {
    const f = fixture(); f.device.requiresReadyEvent = true;
    f.conversation.start(); await flush(); await vi.advanceTimersByTimeAsync(10000);
    f.conversation.end(); f.events().end();
    await vi.advanceTimersByTimeAsync(VOICE_RECOVERY_GAP_MS * 2);
    expect(f.device.start).toHaveBeenCalledOnce(); expect(f.device.abort).toHaveBeenCalledOnce();
    expect(f.send).not.toHaveBeenCalled();
  });
  it('continues through a lost native end without duplicate requests or overlapping playback', async () => {
    const f = fixture(); await begin(f);
    f.events().result('hello');
    expect(f.send).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(3000); await flush();
    expect(f.send).toHaveBeenCalledExactlyOnceWith('hello', false);
    expect(f.voice.snapshot().phase).toBe('speaking');
    await next(f); expect(f.device.start).toHaveBeenCalledTimes(2);
  });
});
