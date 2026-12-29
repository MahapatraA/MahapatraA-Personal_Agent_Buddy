import { describe, expect, it, vi } from 'vitest';
import { AlarmReconciliation } from '../src/alarm-reconciliation';

describe('alarm settings reconciliation', () => {
  it('ignores old server reads after newer settings are retrieved', async () => {
    const gate = new AlarmReconciliation();
    const old = gate.readTicket(), latest = gate.readTicket();
    const apply = vi.fn(async () => 'applied'), stale = vi.fn(async () => 'unchanged');
    expect(await gate.read(latest, apply, stale)).toBe('applied');
    expect(await gate.read(old, apply, stale)).toBe('unchanged');
    expect(apply).toHaveBeenCalledOnce();
  });
  it('invalidates old reads and prevents background changes during a user settings write', async () => {
    const gate = new AlarmReconciliation(), old = gate.readTicket();
    const finish = gate.beginUpdate(), during = gate.readTicket();
    const apply = vi.fn(async () => 1), stale = vi.fn(async () => 0);
    expect(during).toBeNull();
    expect(await gate.read(old, apply, stale)).toBe(0);
    finish(); finish(); // cleanup is idempotent
    expect(await gate.read(during, apply, stale)).toBe(0);
    expect(await gate.read(gate.readTicket(), apply, stale)).toBe(1);
    expect(apply).toHaveBeenCalledOnce();
  });
  it('serializes an in-progress native write before clearing an alarm and fences delayed reads', async () => {
    const gate = new AlarmReconciliation();
    let release!: () => void; const actions: string[] = [];
    const applying = gate.read(gate.readTicket(), async () => {
      actions.push('begin');
      await new Promise<void>(resolve => { release = resolve; });
      actions.push('configured');
    }, async () => {});
    await vi.waitFor(() => expect(actions).toEqual(['begin']));
    const old = gate.readTicket();
    const clearing = gate.write(async () => { actions.push('cleared'); });
    const delayed = gate.read(old, async () => { actions.push('stale config'); }, async () => {});
    release();
    await Promise.all([applying, clearing, delayed]);
    expect(actions).toEqual(['begin', 'configured', 'cleared']);
  });
  it('continues reconciliation after failed native operation', async () => {
    const gate = new AlarmReconciliation();
    await expect(gate.write(async () => { throw Error('native error'); })).rejects.toThrow('native error');
    expect(await gate.write(async () => 'cleared')).toBe('cleared');
  });
});
