import { z } from 'zod';
import type { ToolSpec } from '../ai/types';
import type { ToolContext, ToolDefinition, ToolRisk } from './types';
export interface RegisteredTool {
  spec: ToolSpec;
  risk: ToolRisk;
  validate(input: unknown): unknown;
  invoke(input: unknown, context: ToolContext): Promise<unknown>;
}
export class ToolRegistry {
  private readonly tools = new Map<string, RegisteredTool>();
  register<S extends z.ZodType>(tool: ToolDefinition<S>): void {
    if (!/^[a-zA-Z0-9_-]{1,64}$/.test(tool.name) || this.tools.has(tool.name) || this.tools.size >= 32) {
      throw new Error('Invalid or duplicate tool');
    }
    const parameters = z.toJSONSchema(tool.input, { target: 'draft-7' });
    if (parameters.type !== 'object') throw new Error('Tool input must be an object schema');
    this.tools.set(tool.name, {
      spec: { name: tool.name, description: tool.description, parameters },
      risk: tool.risk,
      validate: input => {
        const validated = tool.input.safeParse(input);
        if (!validated.success) throw new ToolValidationError('invalid_arguments');
        return validated.data;
      },
      invoke: async (input, context) => {
        const validated = tool.input.safeParse(input);
        if (!validated.success) throw new ToolValidationError('invalid_arguments');
        const result = tool.output.safeParse(await tool.execute(validated.data, context));
        if (!result.success) throw new ToolValidationError('invalid_result');
        return result.data;
      }
    });
  }
  get(name: string): RegisteredTool | undefined { return this.tools.get(name); }
  list(): readonly RegisteredTool[] { return [...this.tools.values()]; }
}
export class ToolValidationError extends Error {
  constructor(public readonly code: 'invalid_arguments' | 'invalid_result') { super(code); }
}
