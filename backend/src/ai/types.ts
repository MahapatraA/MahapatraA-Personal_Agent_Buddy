export interface ToolCall { id: string; name: string; arguments: string }
export interface ToolSpec { name: string; description: string; parameters: Record<string, unknown> }
export type AIMessage =
  | { role: 'system' | 'user'; content: string }
  | { role: 'assistant'; content: string; toolCalls: ToolCall[] }
  | { role: 'tool'; callId: string; content: string };
export interface AIUsage { inputTokens: number; outputTokens: number }
export interface AIResponse { content: string; toolCalls: ToolCall[]; usage?: AIUsage }
export interface AIRequest {
  messages: readonly AIMessage[];
  tools: readonly ToolSpec[];
  signal: AbortSignal;
}
export interface AIProvider { generate(request: AIRequest): Promise<AIResponse> }

export class AIProviderError extends Error {
  constructor(public readonly code: 'configuration' | 'request' | 'response' | 'rate_limit') {
    super('AI provider ' + code + ' error');
    this.name = 'AIProviderError';
  }
}
