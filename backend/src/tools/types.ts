import type { z } from 'zod';
export type ToolRisk = 'read' | 'write' | 'consequential';
export interface ToolContext {
  readonly userId: string;
  readonly runId: string;
  readonly signal: AbortSignal;
}
export interface ToolDefinition<S extends z.ZodType> {
  name: string;
  description: string;
  risk: ToolRisk;
  input: S;
  output: z.ZodType;
  execute(input: z.output<S>, context: ToolContext): Promise<unknown>;
}
