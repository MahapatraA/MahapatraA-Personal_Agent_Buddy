import { afterEach, describe, expect, it, vi } from 'vitest';
import { appendDictation, MAX_DRAFT, VoiceController, type VoiceDevice } from '../src/voice';

function fixture() {
  let events: Parameters<VoiceDevice['listen']>[0];
  let done: () => void;
  const off = vi.fn();
  const device: VoiceDevice = {
    canDictate: vi.fn(() => true), requestMicrophone: vi.fn(async () => true), isForeground: vi.fn(() => true),
    listen: vi.fn(callbacks => { events = callbacks; return off; }),
    start: vi.fn(), stop: vi.fn(), abort: vi.fn(), recognitionIdle: vi.fn(async () => true),
    speechLimit: vi.fn(() => 100), speak: vi.fn((_text, callback) => { done = callback; }), stopSpeaking: vi.fn(async () => {}),
  };
  const voice = new VoiceController(device);
  return { voice, device, off, events: () => events!, done: () => done!() };
}
afterEach(() => vi.useRealTimers());

describe('voice controls', () => {
  it('appends only reviewed draft text, bounded to chat limit', () => {
    expect(appendDictation('hello', ' world ')).toBe('hello world');
    expect(appendDictation('hello ', 'world')).toBe('hello world');
    expect(appendDictation('hello', '   ')).toBe('hello');
    expect(appendDictation('x'.repeat(MAX_DRAFT - 1), 'hello')).toHaveLength(MAX_DRAFT);
  });
  it('does not request microphone or start if on-device recognition is unavailable', async () => {
    const { voice, device } = fixture();
    vi.mocked(device.canDictate).mockReturnValue(false);
    await voice.dictate(vi.fn());
    expect(device.requestMicrophone).not.toHaveBeenCalled(); expect(device.start).not.toHaveBeenCalled();
    expect(voice.snapshot()).toMatchObject({ phase: 'idle', error: expect.stringContaining('unavailable') });
  });
  it('denied permission never opens microphone', async () => {
    const { voice, device } = fixture();
    vi.mocked(device.requestMicrophone).mockResolvedValue(false);
    await voice.dictate(vi.fn());
    expect(device.start).not.toHaveBeenCalled(); expect(voice.snapshot().phase).toBe('idle');
  });
  it('cancels pending permission when leaving the chat and never starts afterward', async () => {
    const { voice, device } = fixture(); const commit = vi.fn();
    let grant!: (value: boolean) => void;
    vi.mocked(device.requestMicrophone).mockReturnValue(new Promise(resolve => { grant = resolve; }));
    const work = voice.dictate(commit); await voice.cancel(); grant(true); await work;
    expect(device.start).not.toHaveBeenCalled(); expect(commit).not.toHaveBeenCalled(); expect(voice.snapshot().phase).toBe('idle');
  });
  it('returns final text only after native completion and never sends a message', async () => {
    const { voice, device, events, off } = fixture(); const commit = vi.fn();
    await voice.dictate(commit); await voice.dictate(vi.fn());
    expect(device.start).toHaveBeenCalledOnce();
    events().result('test'); expect(commit).not.toHaveBeenCalled();
    voice.stopDictation(); expect(device.stop).toHaveBeenCalledOnce(); events().end();
    expect(commit).toHaveBeenCalledExactlyOnceWith('test'); expect(off).toHaveBeenCalledOnce();
    events().result('late'); events().end(); expect(commit).toHaveBeenCalledOnce();
  });
  it('discards late result on cancellation and serializes playback until capture ends', async () => {
    const { voice, device, events } = fixture(); const commit = vi.fn();
    await voice.dictate(commit); await voice.cancel(); await voice.speak('reply');
    expect(device.abort).toHaveBeenCalledOnce(); expect(device.speak).not.toHaveBeenCalled();
    events().result('private'); events().end(); expect(commit).not.toHaveBeenCalled();
    expect(voice.snapshot().phase).toBe('idle');
  });
  it('recovers cancelled capture when end is lost only after confirmed inactivity', async () => {
    vi.useFakeTimers(); const { voice, device } = fixture();
    await voice.dictate(vi.fn()); vi.mocked(device.recognitionIdle).mockResolvedValue(false);
    await voice.cancel(); await vi.advanceTimersByTimeAsync(5000);
    expect(voice.snapshot().phase).toBe('cancelling');
    vi.mocked(device.recognitionIdle).mockResolvedValue(true);
    await voice.cancel(); await vi.advanceTimersByTimeAsync(5000);
    expect(voice.snapshot().phase).toBe('idle');
  });
  it('bounds capture to one minute, then requests stop and aborts stalled recognition', async () => {
    vi.useFakeTimers(); const { voice, device, events } = fixture(); const commit = vi.fn();
    await voice.dictate(commit); await vi.advanceTimersByTimeAsync(60000);
    expect(device.stop).toHaveBeenCalledOnce(); await vi.advanceTimersByTimeAsync(5000);
    expect(device.abort).toHaveBeenCalledOnce(); events().result('late'); events().end();
    expect(commit).not.toHaveBeenCalled();
  });
  it('reads bounded text explicitly, rejects overlap, and cancels playback', async () => {
    const { voice, device, done } = fixture();
    await voice.speak('x'.repeat(200)); expect(device.speak).toHaveBeenCalledExactlyOnceWith('x'.repeat(100), expect.any(Function), expect.any(Function));
    await voice.dictate(vi.fn()); expect(device.requestMicrophone).not.toHaveBeenCalled();
    await voice.cancel(); expect(device.stopSpeaking).toHaveBeenCalledOnce();
    done(); expect(voice.snapshot().phase).toBe('idle');
  });
  it('stops caller announcements without cancelling ordinary voice playback', async () => {
    const { voice, device, done } = fixture();
    await voice.speak('reply');
    await voice.cancelCaller();
    expect(device.stopSpeaking).not.toHaveBeenCalled();
    done();
    await voice.speak('incoming call', 'caller');
    await voice.cancelCaller();
    expect(device.stopSpeaking).toHaveBeenCalledOnce();
    expect(voice.snapshot().phase).toBe('idle');
  });
  it('ignores final text after native recognition error', async () => {
    const { voice, device, events } = fixture(); const commit = vi.fn();
    await voice.dictate(commit); events().result('partial'); events().error();
    expect(device.abort).not.toHaveBeenCalled(); events().result('late'); events().end();
    expect(commit).not.toHaveBeenCalled(); expect(voice.snapshot().error).toContain('failed');
  });
  it('shows startup until native readiness and ignores premature results', async () => {
    const { voice, device, events } = fixture(); device.requiresReadyEvent = true;
    const commit = vi.fn();
    await voice.dictate(commit);
    expect(voice.snapshot().phase).toBe('starting');
    events().result('premature'); events().ready();
    expect(voice.snapshot().phase).toBe('listening');
    events().result('verified'); events().end();
    expect(commit).toHaveBeenCalledExactlyOnceWith('verified');
  });
  it('does not open microphone when Android window never regains focus', async () => {
    const { voice, device } = fixture();
    device.waitForWindow = vi.fn(async () => false);
    await voice.dictate(vi.fn());
    expect(device.start).not.toHaveBeenCalled();
    expect(voice.snapshot().error).toContain('interrupted');
  });
  it('aborts a stalled start only after the bounded readiness watchdog', async () => {
    vi.useFakeTimers(); const { voice, device, events } = fixture();
    device.requiresReadyEvent = true; const commit = vi.fn();
    await voice.dictate(commit); await vi.advanceTimersByTimeAsync(10000);
    expect(device.abort).toHaveBeenCalledOnce(); events().ready(); events().result('stale'); events().end();
    expect(commit).not.toHaveBeenCalled(); expect(voice.snapshot().phase).toBe('idle');
  });
  it('recognizes native terminal permission error without restarting or forwarding text', async () => {
    const { voice, device, events } = fixture(); const commit = vi.fn();
    await voice.dictate(commit); events().error('service-not-allowed'); events().result('late'); events().end();
    expect(device.abort).not.toHaveBeenCalled(); expect(commit).not.toHaveBeenCalled();
    expect(voice.snapshot().error).toContain('permission denied');
  });
  it('releases terminal errors with lost end only after verified native idle', async () => {
    vi.useFakeTimers(); const { voice, device, events } = fixture();
    await voice.dictate(vi.fn()); events().error('busy');
    expect(voice.snapshot().phase).toBe('finishing');
    await vi.advanceTimersByTimeAsync(3000);
    expect(device.abort).not.toHaveBeenCalled(); expect(voice.snapshot().phase).toBe('idle');
  });
  it('refuses microphone when permission completes while backgrounded', async () => {
    const { voice, device } = fixture();
    vi.mocked(device.isForeground).mockReturnValue(false);
    await voice.dictate(vi.fn()); expect(device.start).not.toHaveBeenCalled();
  });
  it('discards a final result if the app is no longer foregrounded', async () => {
    const { voice, device, events } = fixture(); const commit = vi.fn();
    await voice.dictate(commit); events().result('private'); vi.mocked(device.isForeground).mockReturnValue(false);
    events().end(); expect(commit).not.toHaveBeenCalled(); expect(voice.snapshot().phase).toBe('idle');
  });
  it('serializes concurrent playback cancellation and late callbacks', async () => {
    const { voice, device, done } = fixture();
    await voice.speak('one'); const late = vi.mocked(device.speak).mock.calls[0][1];
    let stop!: () => void;
    vi.mocked(device.stopSpeaking).mockReturnValueOnce(new Promise(resolve => { stop = resolve; }));
    const first = voice.cancel(); await voice.cancel(); late();
    expect(device.stopSpeaking).toHaveBeenCalledOnce(); expect(voice.snapshot().phase).toBe('cancelling');
    stop(); await first; await voice.speak('two');
    late(); expect(voice.snapshot().phase).toBe('speaking'); done(); expect(voice.snapshot().phase).toBe('idle');
  });
  it('keeps playback locked when native stop fails', async () => {
    const { voice, device } = fixture();
    await voice.speak('reply'); vi.mocked(device.stopSpeaking).mockRejectedValueOnce(Error());
    await voice.cancel(); expect(voice.snapshot().phase).toBe('cancelling');
    await voice.cancel(); expect(voice.snapshot().phase).toBe('idle');
  });
});

describe('one-shot spoken reply authorization', () => {
  it('only reads a fresh completed reply in the same foreground session', async () => {
    const { mayReadVoiceReply } = await import('../src/voice');
    const ready = { authorizedGeneration: 1, currentGeneration: 1, focused: true, foreground: true,
      completed: true, replayed: false, voiceIdle: true };
    expect(mayReadVoiceReply(ready)).toBe(true);
    for (const change of [{ currentGeneration: 2 }, { focused: false }, { foreground: false },
      { completed: false }, { replayed: true }, { voiceIdle: false }]) expect(mayReadVoiceReply({ ...ready, ...change })).toBe(false);
  });
});

it('releases a cancelled pre-capture session even if the permission callback stalls', async () => {
  const { voice, device } = fixture();
  let grant!: (value: boolean) => void;
  vi.mocked(device.requestMicrophone).mockReturnValueOnce(new Promise(resolve => { grant = resolve; }));
  const complete = vi.fn();
  const first = voice.dictate(vi.fn(), 'conversation', complete);
  await voice.cancel();
  expect(voice.snapshot().phase).toBe('idle');
  await voice.dictate(vi.fn());
  grant(true); await first;
  expect(device.start).toHaveBeenCalledOnce();
  expect(complete).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ cancelled: true }));
  expect(voice.snapshot().phase).toBe('listening');
  await voice.cancel();
});

it('times out stalled setup and ignores a late microphone grant', async () => {
  vi.useFakeTimers();
  const { voice, device } = fixture();
  let grant!: (value: boolean) => void;
  vi.mocked(device.requestMicrophone).mockReturnValueOnce(new Promise(resolve => { grant = resolve; }));
  const complete = vi.fn();
  const first = voice.dictate(vi.fn(), 'conversation', complete);
  await vi.advanceTimersByTimeAsync(30000);
  expect(voice.snapshot()).toMatchObject({ phase: 'idle', error: expect.stringContaining('timed out') });
  grant(true); await first;
  expect(device.start).not.toHaveBeenCalled();
  expect(complete).toHaveBeenCalledOnce();
});
