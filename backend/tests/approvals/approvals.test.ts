import { randomUUID } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import { PolicyEngine } from '../../src/tools/policy';
import { ToolRegistry } from '../../src/tools/registry';
import { ToolExecutor } from '../../src/tools/executor';
import { actionFingerprint, parseAction,legacyEquivalentFingerprint,semanticActionFingerprint } from '../../src/approvals/actions';
import { AgentOrchestrator } from '../../src/agents/orchestrator';
import { createBuiltinRegistry } from '../../src/tools/builtin';
import type { AIProvider } from '../../src/ai/types';

const userId = randomUUID(), runId = randomUUID(), context = { userId, runId, signal: new AbortController().signal };
describe('approval policy', () => {
  it('denies writes by default; explicitly granted writes can only propose, never invoke', async () => {
    const registry = new ToolRegistry(), execute = vi.fn(async () => ({})), propose = vi.fn().mockResolvedValue(randomUUID());
    registry.register({ name: 'write', description: 'write', risk: 'write', input: z.strictObject({ value: z.string() }), output: z.strictObject({}), execute });
    const call = { id: '1', name: 'write', arguments: '{"value":"x"}' };
    expect(await new ToolExecutor(registry, new PolicyEngine(['write']), propose).execute(call, context)).toEqual({ ok: false, error: 'tool_not_permitted' });
    const executor = new ToolExecutor(registry, new PolicyEngine(['write'], ['write']), propose);
    expect(await executor.execute({ ...call, arguments: '{"value":"x","userId":"attacker"}' }, context)).toMatchObject({ error: 'invalid_arguments' });
    expect(await executor.execute(call, context)).toMatchObject({ error: 'approval_required' });
    expect(propose).toHaveBeenCalledOnce(); expect(propose.mock.calls[0][1]).toEqual({ value: 'x' });
    expect(execute).not.toHaveBeenCalled();
  });
  it('denies high-risk operations even with a proposal grant', async () => {
    const registry = new ToolRegistry(), execute = vi.fn(async () => ({})), propose = vi.fn();
    registry.register({ name: 'send_email', description: 'send', risk: 'consequential', input: z.strictObject({}), output: z.strictObject({}), execute });
    expect(await new ToolExecutor(registry, new PolicyEngine(['send_email'], ['send_email']), propose).execute({ id: '1', name: 'send_email', arguments: '{}' }, context)).toEqual({ ok: false, error: 'tool_not_permitted' });
    expect(execute).not.toHaveBeenCalled(); expect(propose).not.toHaveBeenCalled();
  });
  it('binds fingerprint to identity, run and canonical exact action', () => {
    const id = randomUUID(), action = parseAction('memory_store', { title: 'Tea', content: 'Assam' });
    const digest = actionFingerprint(id, userId, runId, action);
    expect(actionFingerprint(id, userId, runId, { kind: 'memory_store', content: 'Assam', title: 'Tea' })).toBe(digest);
    expect(actionFingerprint(id, userId, runId, { kind: 'memory_store', title: 'Tea', content: 'Other' })).not.toBe(digest);
    expect(actionFingerprint(id, randomUUID(), runId, action)).not.toBe(digest);
    expect(parseAction('schedule_reminder', { scheduledAt: '2031-01-01T08:00:00+05:30' })).toEqual({ kind: 'schedule_reminder', scheduledAt: '2031-01-01T02:30:00.000Z' });
    expect(() => parseAction('send_email', {})).toThrow();
  });
  it('halts after proposal with authoritative pending response, not a model success claim', async () => {
    const generate = vi.fn<AIProvider['generate']>().mockResolvedValue({ content: 'Already saved!', toolCalls: [{ id: '1', name: 'memory_store', arguments: '{"title":"Tea","content":"Assam"}' }] });
    const propose = vi.fn().mockResolvedValue(randomUUID());
    const result = await new AgentOrchestrator({ generate }, createBuiltinRegistry(), undefined, propose).run({
      userId, runId, message: 'Propose saving my tea preference', allowedTools: ['memory_store'], proposalTools: ['memory_store']
    });
    expect(result.content).toContain('No proposed action has been executed');
    expect(result.content).not.toContain('Already saved');
    expect(generate).toHaveBeenCalledOnce();
  });
});

it('proves a bounded legacy title witness without equating differing times, owners or delivery',()=>{
  const id=randomUUID(),run=randomUUID(),owner=randomUUID();
  const original=parseAction('schedule_reminder',{scheduledAt:'2031-01-01T00:00:00Z',deviceAlarm:{title:'Interview'}});
  const proposed=parseAction('schedule_reminder',{scheduledAt:'2031-01-01T05:30:00+05:30',deviceAlarm:{title:'INTERVIEW!'}});
  const fingerprint=actionFingerprint(id,owner,run,original);
  expect(legacyEquivalentFingerprint(id,owner,run,fingerprint,proposed)).toBe(true);
  expect(semanticActionFingerprint(id,owner,proposed)).toBe(semanticActionFingerprint(id,owner,original));
  expect(legacyEquivalentFingerprint(id,randomUUID(),run,fingerprint,proposed)).toBe(false);
  expect(legacyEquivalentFingerprint(id,owner,run,fingerprint,parseAction('schedule_reminder',{scheduledAt:'2031-01-01T00:01:00Z',deviceAlarm:{title:'Interview'}}))).toBe(false);
  expect(legacyEquivalentFingerprint(id,owner,run,fingerprint,parseAction('schedule_reminder',{scheduledAt:'2031-01-01T00:00:00Z'}))).toBe(false);
});
