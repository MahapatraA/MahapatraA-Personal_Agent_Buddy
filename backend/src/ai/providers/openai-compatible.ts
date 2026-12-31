import { telemetry } from '../../observability/telemetry';
import { MODEL_CALL_BYTES } from '../budget';
import { z } from 'zod';
import { AIProviderError, type AIProvider, type AIRequest, type AIResponse, type AIMessage } from '../types';

const MAX_RESPONSE_BYTES = 256 * 1024;
const responseSchema = z.object({
  usage: z.object({ prompt_tokens: z.number().int().min(0).max(10000000), completion_tokens: z.number().int().min(0).max(10000000) }).nullish(),
  choices: z.array(z.object({
    finish_reason: z.enum(['stop', 'tool_calls']).optional(),
    message: z.object({
      content: z.string().max(16000).nullish(),
      tool_calls: z.array(z.object({
        id: z.string().min(1).max(128),
        type: z.literal('function'),
        function: z.object({ name: z.string().min(1).max(64), arguments: z.string().max(8192) })
      })).max(8).optional()
    })
  })).min(1)
});

function wireMessage(message: AIMessage): Record<string, unknown> {
  if (message.role === 'assistant') {
    return {
      role: message.role, content: message.content || null,
      ...(message.toolCalls.length ? { tool_calls: message.toolCalls.map(call => ({
        id: call.id, type: 'function', function: { name: call.name, arguments: call.arguments }
      })) } : {})
    };
  }
  if (message.role === 'tool') return { role: 'tool', tool_call_id: message.callId, content: message.content };
  return { role: message.role, content: message.content };
}

async function readBoundedJson(response: Response): Promise<unknown> {
  if (!response.body) throw new AIProviderError('response');
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let size = 0;
  let body = '';
  try {
    while (true) {
      const next = await reader.read();
      if (next.done) break;
      size += next.value.byteLength;
      if (size > MAX_RESPONSE_BYTES) throw new AIProviderError('response');
      body += decoder.decode(next.value, { stream: true });
    }
    return JSON.parse(body + decoder.decode()) as unknown;
  } finally {
    await reader.cancel().catch(() => undefined);
    reader.releaseLock();
  }
}

export interface CompatibleConfig { baseUrl: string; apiKey: string; model: string; maxOutputTokens?: number }
export class OpenAICompatibleProvider implements AIProvider {
  private readonly endpoint: string;
  constructor(private readonly config: CompatibleConfig, private readonly fetcher: typeof fetch = fetch) {
    let url: URL;
    try { url = new URL(config.baseUrl); } catch { throw new AIProviderError('configuration'); }
    if (url.protocol !== 'https:' || url.username || url.password || url.search || url.hash ||
        !config.apiKey.trim() || !config.model.trim() ||
        (config.maxOutputTokens !== undefined && (!Number.isInteger(config.maxOutputTokens) || config.maxOutputTokens < 1 || config.maxOutputTokens > 4096))) {
      throw new AIProviderError('configuration');
    }
    url.pathname = url.pathname.replace(/\/$/, '') + '/chat/completions';
    this.endpoint = url.toString();
  }

  async generate(request: AIRequest): Promise<AIResponse> {
    const messages=request.messages.map(wireMessage);
    const tools=request.tools.map(tool=>({type:'function',function:tool}));
    if(Buffer.byteLength(JSON.stringify({messages,tools}))>MODEL_CALL_BYTES)throw new AIProviderError('request');
    let response: Response;
    try {
      response = await this.fetcher(this.endpoint, {
        method: 'POST', redirect: 'error', signal: request.signal,
        headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + this.config.apiKey },
        body: JSON.stringify({
          model: this.config.model, messages,
          max_tokens: this.config.maxOutputTokens ?? 1024,
          ...(request.tools.length ? { tools, tool_choice: 'auto' } : {})
        })
      });
    } catch { throw new AIProviderError('request'); }
    if (!response.ok) {
      await response.body?.cancel().catch(() => undefined);
      throw new AIProviderError(response.status === 429 ? 'rate_limit' : 'request');
    }
    let parsed: ReturnType<typeof responseSchema.safeParse>;
    try { parsed = responseSchema.safeParse(await readBoundedJson(response)); }
    catch { throw new AIProviderError('response'); }
    if (!parsed.success) throw new AIProviderError('response');
    const message = parsed.data.choices[0].message;
    const usage=parsed.data.usage;
    telemetry.record('model_usage',usage?'reported':'unavailable','ok',{providerCalls:1,...(usage?{inputTokens:usage.prompt_tokens,outputTokens:usage.completion_tokens}:{})});
    return {
      content: message.content ?? '',
      ...(parsed.data.usage ? { usage: { inputTokens: parsed.data.usage.prompt_tokens, outputTokens: parsed.data.usage.completion_tokens } } : {}),
      toolCalls: (message.tool_calls ?? []).map(call => ({
        id: call.id, name: call.function.name, arguments: call.function.arguments
      }))
    };
  }
}
