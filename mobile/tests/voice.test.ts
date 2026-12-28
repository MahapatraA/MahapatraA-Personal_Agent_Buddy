import { afterEach, describe, expect, it, vi } from 'vitest';
import { appendDictation, MAX_DRAFT, isSystemRecognition, VoiceController, type VoiceDevice } from '../src/voice';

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
    voice.stopDictation(); expect(device.stop).toHaveBeenCalledOnce();
    events().result('test'); expect(commit).not.toHaveBeenCalled(); events().end();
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


describe('voice recovery regressions', () => {
  it('waits for permission-dialog foreground restoration, never starting while inactive', async () => {
    vi.useFakeTimers();
    const { voice, device } = fixture();
    vi.mocked(device.requestMicrophone).mockImplementation(async () => {
      vi.mocked(device.isForeground).mockReturnValue(false);
      return true;
    });
    const capture = voice.dictate(vi.fn());
    await vi.advanceTimersByTimeAsync(300);
    expect(device.start).not.toHaveBeenCalled();
    vi.mocked(device.isForeground).mockReturnValue(true);
    await vi.advanceTimersByTimeAsync(150);
    await capture;
    expect(device.start).toHaveBeenCalledOnce();
  });
  it('does not start if permission restoration is cancelled before the window returns', async () => {
    vi.useFakeTimers();
    const { voice, device } = fixture();
    vi.mocked(device.requestMicrophone).mockImplementation(async () => {
      vi.mocked(device.isForeground).mockReturnValue(false); return true;
    });
    const capture = voice.dictate(vi.fn());
    await vi.advanceTimersByTimeAsync(150);
    await voice.cancel();
    vi.mocked(device.isForeground).mockReturnValue(true);
    await vi.advanceTimersByTimeAsync(150); await capture;
    expect(device.start).not.toHaveBeenCalled();
  });
  it('allows the previous native recognition to settle before starting the next', async () => {
    vi.useFakeTimers();
    const { voice, device } = fixture();
    vi.mocked(device.recognitionIdle).mockResolvedValueOnce(false).mockResolvedValueOnce(true);
    const capture = voice.dictate(vi.fn());
    await vi.advanceTimersByTimeAsync(199);
    expect(device.start).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1); await capture;
    expect(device.start).toHaveBeenCalledOnce();
  });
  it('recovers a lost end after the final result only with confirmed native inactivity', async () => {
    vi.useFakeTimers();
    const { voice, device, events } = fixture(); const commit = vi.fn();
    await voice.dictate(commit);
    events().result('complete message'); events().result('duplicate');
    expect(voice.snapshot().phase).toBe('finishing'); expect(commit).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(3000);
    expect(commit).toHaveBeenCalledExactlyOnceWith('complete message');
    expect(voice.snapshot().phase).toBe('idle'); expect(device.abort).not.toHaveBeenCalled();
    events().end(); expect(commit).toHaveBeenCalledOnce();
  });
  it('does not forward a final transcript when the native state probe stalls', async () => {
    vi.useFakeTimers();
    const { voice, device, events } = fixture(); const commit = vi.fn();
    await voice.dictate(commit);
    vi.mocked(device.recognitionIdle).mockReturnValue(new Promise(() => {}));
    events().result('private'); await vi.advanceTimersByTimeAsync(4500);
    expect(device.abort).toHaveBeenCalledOnce(); expect(voice.snapshot().phase).toBe('cancelling');
    await vi.advanceTimersByTimeAsync(6500);
    expect(voice.snapshot().error).toContain('stop not confirmed');
    expect(commit).not.toHaveBeenCalled();
    await voice.speak('reply'); expect(device.speak).not.toHaveBeenCalled();
    vi.mocked(device.recognitionIdle).mockResolvedValue(true);
    await voice.cancel(); await vi.advanceTimersByTimeAsync(5000);
    expect(voice.snapshot().phase).toBe('idle');
  });
  it('does not send after cancellation races with the lost-end idle probe', async () => {
    vi.useFakeTimers();
    const { voice, device, events } = fixture(); const commit = vi.fn();
    await voice.dictate(commit);
    let settle!: (value: boolean) => void;
    vi.mocked(device.recognitionIdle).mockReturnValueOnce(new Promise(resolve => { settle = resolve; }));
    events().result('private'); await vi.advanceTimersByTimeAsync(3000);
    await voice.cancel(); settle(true); await vi.advanceTimersByTimeAsync(0);
    expect(voice.snapshot().phase).toBe('cancelling'); expect(commit).not.toHaveBeenCalled();
    events().end(); expect(voice.snapshot().phase).toBe('idle');
  });
  it('does not issue duplicate aborts while native cancellation is pending', async () => {
    vi.useFakeTimers();
    const { voice, device, events } = fixture();
    await voice.dictate(vi.fn()); await voice.cancel(); await voice.cancel();
    expect(device.abort).toHaveBeenCalledOnce();
    events().end(); expect(voice.snapshot().phase).toBe('idle');
  });
  it('reports stalled playback stop while preserving the voice lock until actual completion', async () => {
    vi.useFakeTimers();
    const { voice, device } = fixture(); let settle!: () => void;
    vi.mocked(device.stopSpeaking).mockReturnValue(new Promise(resolve => { settle = resolve; }));
    await voice.speak('reply'); const work = voice.cancel();
    await vi.advanceTimersByTimeAsync(5000); await work;
    expect(voice.snapshot().phase).toBe('cancelling');
    expect(voice.snapshot().error).toContain('not responding');
    await voice.cancel(); await voice.dictate(vi.fn()); expect(device.start).not.toHaveBeenCalled();
    expect(device.stopSpeaking).toHaveBeenCalledOnce();
    settle(); await vi.advanceTimersByTimeAsync(0); expect(voice.snapshot().phase).toBe('idle');
  });
  it('bounds an unresponsive native state probe before capture', async () => {
    vi.useFakeTimers();
    const { voice, device } = fixture();
    vi.mocked(device.recognitionIdle).mockReturnValue(new Promise(() => {}));
    const work = voice.dictate(vi.fn()); await vi.advanceTimersByTimeAsync(1500); await work;
    expect(device.start).not.toHaveBeenCalled(); expect(voice.snapshot().error).toContain('did not report');
  });
  it('does not abort or restart native capture when cancelled before native startup', async () => {
    const { voice, device } = fixture(); device.requiresReadyEvent = true;
    voice.subscribe(state => { if (state.phase === 'starting') void voice.cancel(); });
    await voice.dictate(vi.fn());
    expect(device.start).not.toHaveBeenCalled(); expect(device.abort).not.toHaveBeenCalled();
    expect(voice.snapshot().phase).toBe('idle');
  });
});


it('ignores queued events delivered during listener registration before native startup', async () => {
  const { voice, device } = fixture(); device.requiresReadyEvent = true;
  const listen = vi.mocked(device.listen).getMockImplementation()!;
  vi.mocked(device.listen).mockImplementation(callbacks => {
    callbacks.ready(); callbacks.result('stale'); callbacks.end();
    return listen(callbacks);
  });
  const commit = vi.fn(); await voice.dictate(commit);
  expect(voice.snapshot().phase).toBe('starting');
  expect(device.start).toHaveBeenCalledOnce(); expect(commit).not.toHaveBeenCalled();
});

it('scopes consented system speech for briefing follow-ups separately from other voice sessions', async () => {
  const { voice, device, events } = fixture();
  expect(isSystemRecognition('briefing-network')).toBe(true);
  expect(isSystemRecognition('briefing')).toBe(false);
  const commit = vi.fn(); await voice.dictate(commit, 'briefing-network');
  expect(device.start).toHaveBeenCalledExactlyOnceWith('briefing-network');
  await voice.cancelConversation(); expect(device.abort).not.toHaveBeenCalled();
  await voice.cancelBriefing(); expect(device.abort).toHaveBeenCalledOnce();
  events().result('private'); events().end(); expect(commit).not.toHaveBeenCalled();
});
