import { describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import type { AIProvider, AIResponse } from '../../src/ai/types';
import { AgentOrchestrator } from '../../src/agents/orchestrator';
import { ToolRegistry } from '../../src/tools/registry';
import { createBuiltinRegistry } from '../../src/tools/builtin';

const userId = '11111111-1111-4111-8111-111111111111';
const input = { userId, message: 'What time is it?', allowedTools: ['current_time'] };
const call = (id: string, name = 'current_time', args = '{}'): AIResponse => ({
  content: '', toolCalls: [{ id, name, arguments: args }]
});
const final = { content: 'The time is known.', toolCalls: [] };
const registry = () => createBuiltinRegistry(() => new Date('2026-01-01T00:00:00Z'));

describe('AgentOrchestrator', () => {
  it('returns a direct response without tools', async () => {
    const generate = vi.fn<AIProvider['generate']>().mockResolvedValue(final);
    const result = await new AgentOrchestrator({ generate }, registry()).run(input);
    expect(result).toMatchObject({ content: final.content, steps: 1, toolCalls: 0 });
  });

  it('executes a read tool and feeds its validated output to the model', async () => {
    const generate = vi.fn<AIProvider['generate']>().mockResolvedValueOnce(call('1')).mockResolvedValueOnce(final);
    const emit = vi.fn();
    const result = await new AgentOrchestrator({ generate }, registry(), emit).run(input);
    const last = generate.mock.calls[1][0].messages.at(-1);
    expect(last).toMatchObject({ role: 'tool', callId: '1', content: '{"ok":true,"data":{"utc":"2026-01-01T00:00:00.000Z"}}' });
    expect(result).toMatchObject({ steps: 2, toolCalls: 1 });
    expect(emit).toHaveBeenCalledWith(expect.objectContaining({ kind: 'tool', ok: true }));
  });

  it('rejects unknown tools and blocks unapproved writes even if requested by the model', async () => {
    const tools = new ToolRegistry();
    const execute = vi.fn(async () => ({}));
    tools.register({ name: 'write', description: 'write', risk: 'write', input: z.strictObject({}), output: z.strictObject({}), execute });
    const generate = vi.fn<AIProvider['generate']>().mockResolvedValueOnce(call('1','write')).mockResolvedValueOnce(call('2','unknown')).mockResolvedValueOnce(final);
    await new AgentOrchestrator({ generate }, tools).run({ ...input, allowedTools: ['write'] });
    expect(generate.mock.calls[0][0].tools).toEqual([]);
    expect(generate.mock.calls[1][0].messages.at(-1)).toMatchObject({ content: '{"ok":false,"error":"tool_not_permitted"}' });
    expect(generate.mock.calls[2][0].messages.at(-1)).toMatchObject({ content: '{"ok":false,"error":"tool_not_permitted"}' });
    expect(execute).not.toHaveBeenCalled();
  });

  it('rejects arguments outside the schema and preserves backend identity', async () => {
    const tools = new ToolRegistry();
    const execute = vi.fn(async (_: { value: string }, ctx: { userId: string }) => ({ owner: ctx.userId }));
    tools.register({ name: 'read', description: 'read', risk: 'read', input: z.strictObject({ value: z.string() }), output: z.strictObject({ owner: z.string() }), execute });
    const generate = vi.fn<AIProvider['generate']>()
      .mockResolvedValueOnce(call('1','read','{"value":"x","userId":"attacker"}'))
      .mockResolvedValueOnce(call('2','read','{"value":"x"}')).mockResolvedValueOnce(final);
    await new AgentOrchestrator({ generate }, tools).run({ ...input, allowedTools: ['read'] });
    expect(execute).toHaveBeenCalledTimes(1);
    expect(execute.mock.calls[0][1].userId).toBe(userId);
    expect(generate.mock.calls[1][0].messages.at(-1)).toMatchObject({ content: '{"ok":false,"error":"invalid_arguments"}' });
  });

  it('rejects malformed JSON and invalid tool output', async () => {
    const tools = new ToolRegistry();
    tools.register({ name: 'read', description: 'read', risk: 'read', input: z.strictObject({}), output: z.strictObject({ data: z.string() }), execute: async () => ({ data: 42 }) });
    const generate = vi.fn<AIProvider['generate']>().mockResolvedValueOnce(call('1','read','{')).mockResolvedValueOnce(call('2','read')).mockResolvedValueOnce(final);
    await new AgentOrchestrator({ generate }, tools).run({ ...input, allowedTools: ['read'] });
    expect(generate.mock.calls[1][0].messages.at(-1)).toMatchObject({ content: '{"ok":false,"error":"invalid_arguments"}' });
    expect(generate.mock.calls[2][0].messages.at(-1)).toMatchObject({ content: '{"ok":false,"error":"invalid_result"}' });
  });

  it('stops loops at the provider step limit', async () => {
    let i = 0;
    const generate = vi.fn<AIProvider['generate']>().mockImplementation(async () => call(String(++i)));
    await expect(new AgentOrchestrator({ generate }, registry()).run(input)).rejects.toMatchObject({ code: 'limit' });
    expect(generate).toHaveBeenCalledTimes(6);
  });

  it('rejects duplicate call IDs before executing again', async () => {
    const generate = vi.fn<AIProvider['generate']>().mockResolvedValue(call('same'));
    await expect(new AgentOrchestrator({ generate }, registry()).run(input)).rejects.toMatchObject({ code: 'invalid_response' });
    expect(generate).toHaveBeenCalledTimes(2);
  });

  it('enforces cancellation even if the provider does not cooperate', async () => {
    const controller = new AbortController();
    const generate = vi.fn<AIProvider['generate']>().mockImplementation(async () => {
      controller.abort();
      return new Promise(() => undefined);
    });
    await expect(new AgentOrchestrator({ generate }, registry()).run({ ...input, signal: controller.signal })).rejects.toMatchObject({ code: 'cancelled' });
  });

  it('fails closed on a malformed response', async () => {
    const generate = vi.fn<AIProvider['generate']>().mockResolvedValue({ content: '', toolCalls: [] });
    await expect(new AgentOrchestrator({ generate }, registry()).run(input)).rejects.toMatchObject({ code: 'invalid_response' });
  });
});
