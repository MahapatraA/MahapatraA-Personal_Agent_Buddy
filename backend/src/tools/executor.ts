import type { ToolCall } from '../ai/types';
import { withAbort } from '../agents/abort';
import { ToolRegistry, ToolValidationError } from './registry';
import { PolicyEngine } from './policy';
import type { ToolContext } from './types';

export type ProposalHandler = (call: ToolCall, input: unknown, context: ToolContext) => Promise<string>;
export type ToolResult = { ok: true; data: unknown } | { ok: false; error: string; approvalId?: string };
export class ToolExecutor {
  constructor(private readonly registry: ToolRegistry, private readonly policy: PolicyEngine, private readonly propose?: ProposalHandler) {}
  async execute(call: ToolCall, context: ToolContext): Promise<ToolResult> {
    context.signal.throwIfAborted();
    const tool = this.registry.get(call.name);
    if (!tool || this.policy.decision(tool) === 'deny') return { ok: false, error: 'tool_not_permitted' };
    if (call.arguments.length > 8192) return { ok: false, error: 'invalid_arguments' };
    let input: unknown;
    try { input = JSON.parse(call.arguments); }
    catch { return { ok: false, error: 'invalid_arguments' }; }
    const signal = AbortSignal.any([context.signal, AbortSignal.timeout(5000)]);
    try {
      if (this.policy.decision(tool) === 'approval') {
        if (!this.propose) return { ok: false, error: 'tool_not_permitted' };
        const validated = tool.validate(input);
        const approvalId = await withAbort(signal, () => this.propose!(call, validated, { ...context, signal }));
        return { ok: false, error: 'approval_required', approvalId };
      }
      const data = await withAbort(signal, () => tool.invoke(input, { ...context, signal }));
      const serialized = JSON.stringify(data);
      if (serialized === undefined || serialized.length > 12000) return { ok: false, error: 'invalid_result' };
      return { ok: true, data: JSON.parse(serialized) as unknown };
    } catch (error) {
      context.signal.throwIfAborted();
      return { ok: false, error: error instanceof ToolValidationError ? error.code : signal.aborted ? 'tool_timeout' : 'tool_failed' };
    }
  }
}
