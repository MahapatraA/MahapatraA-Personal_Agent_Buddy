import { describe, expect, it, vi } from 'vitest';
import { IncomingCallController, parseCallCommand, type CallGrant, type IncomingCallDevice } from '../src/incoming-call-control';

function fixture() {
  let foreground = true, now = 1000;
  let commit: (text: string) => void = () => {};
  const grant: CallGrant = { token: 'test-token', expiresAt: 16000 };
  const device: IncomingCallDevice = {
    status: vi.fn(async () => 'ringing' as const),
    isForeground: () => foreground,
    begin: vi.fn(async () => grant),
    perform: vi.fn(async () => 'requested' as const),
    cancel: vi.fn(async () => {})
  };
  const voice = { idle: () => false, dictate: vi.fn(async (fn: typeof commit) => { commit = fn; }), cancel: vi.fn(async () => {}) };
  let idle = true;
  voice.idle = () => idle;
  voice.dictate.mockImplementation(async fn => { commit = fn; idle = false; });
  const report = vi.fn();
  const controller = new IncomingCallController(device, voice, report, () => now);
  controller.focus();
  return { controller, device, voice, report, grant, speak: (text: string) => commit(text), background: () => { foreground = false; }, expire: () => { now = 16000; }, setIdle: () => { idle = true; } };
}
describe('exact call command grammar', () => {
  it('accepts explicit final commands', () => {
    for (const phrase of ['answer', 'Buddy, answer call', 'Answer the call.']) expect(parseCallCommand(phrase)).toBe('answer');
    for (const phrase of ['reject call', 'Decline this call', 'Buddy, reject!']) expect(parseCallCommand(phrase)).toBe('reject');
  });
  it('rejects ambiguous, indirect, negative, or active-call commands', () => {
    for (const phrase of ["don't answer", 'answer or reject', 'please answer the call', 'hang up', 'reject my last call', 'answer? reject', 'the caller said answer']) expect(parseCallCommand(phrase)).toBeNull();
  });
});
describe('incoming call controller', () => {
  it('dispatches once for the captured grant', async () => {
    const f = fixture(); await f.controller.start(); f.speak('answer call'); f.speak('reject call');
    expect(f.device.perform).toHaveBeenCalledExactlyOnceWith(f.grant.token, 'answer');
    await Promise.resolve();
    expect(f.report).toHaveBeenLastCalledWith(expect.stringContaining('Request sent'));
    f.controller.blur();
  });
  it('does not listen when no eligible call is available', async () => {
    const f = fixture(); vi.mocked(f.device.begin).mockResolvedValue(null);
    await f.controller.start(); expect(f.voice.dictate).not.toHaveBeenCalled();
  });
  it('rejects expired grant', async () => {
    const f = fixture(); await f.controller.start(); f.expire(); f.speak('reject call');
    expect(f.device.perform).not.toHaveBeenCalled(); expect(f.device.cancel).toHaveBeenCalledWith(f.grant.token);
  });
  it('rejects ambiguous result and consumes the grant', async () => {
    const f = fixture(); await f.controller.start(); f.speak('answer or reject'); f.speak('answer');
    expect(f.device.perform).not.toHaveBeenCalled();
    expect(f.device.cancel).toHaveBeenCalledWith(f.grant.token);
  });
  it('cancels when screen blurred or app backgrounds', async () => {
    const f = fixture(); await f.controller.start(); f.controller.blur(); f.controller.focus(); f.speak('answer');
    expect(f.device.perform).not.toHaveBeenCalled();
    f.setIdle(); await f.controller.start(); f.background(); f.controller.blur(); f.speak('reject');
    expect(f.device.perform).not.toHaveBeenCalled();
  });
  it('revokes a grant delivered after navigation', async () => {
    const f = fixture();
    let resolve!: (value: CallGrant) => void;
    vi.mocked(f.device.begin).mockReturnValue(new Promise(r => { resolve = r; }));
    const starting = f.controller.start(); f.controller.blur(); resolve(f.grant); await starting;
    expect(f.device.cancel).toHaveBeenCalledWith(f.grant.token);
    expect(f.voice.dictate).not.toHaveBeenCalled();
  });
  it('does not retry an unknown outcome', async () => {
    const f = fixture(); vi.mocked(f.device.perform).mockRejectedValueOnce(Error('timeout'));
    await f.controller.start(); f.speak('reject'); await Promise.resolve(); f.speak('reject');
    expect(f.device.perform).toHaveBeenCalledTimes(1);
    expect(f.report).toHaveBeenLastCalledWith(expect.stringContaining('outcome unknown'));
  });
});
