import { telemetry } from '../../src/observability/telemetry';
import { describe, expect, it, vi } from 'vitest';
import { OpenAICompatibleProvider } from '../../src/ai/providers/openai-compatible';
import { createAIProvider } from '../../src/ai/provider.factory';

const config = { baseUrl: 'https://example.test/v1', apiKey: 'test-only-key', model: 'test-model' };
const request = { messages: [{ role: 'user' as const, content: 'hello' }], tools: [], signal: new AbortController().signal };
const json = (value: unknown, status = 200) => new Response(JSON.stringify(value), { status });

describe('AI provider', () => {
  it('requires explicit runtime configuration', () => {
    expect(() => createAIProvider({})).toThrow('configuration');
    expect(() => createAIProvider({ AI_PROVIDER: 'openai-compatible', AI_BASE_URL: config.baseUrl, AI_API_KEY: config.apiKey, AI_MODEL: config.model })).not.toThrow();
    expect(() => new OpenAICompatibleProvider({ ...config, baseUrl: 'http://example.test' })).toThrow('configuration');
  });
  it('normalizes provider function calls and bounds output tokens', async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(json({ choices: [{ finish_reason: 'tool_calls', message: {
      content: null, tool_calls: [{ id: 'abc', type: 'function', function: { name: 'current_time', arguments: '{}' } }]
    } }] }));
    const result = await new OpenAICompatibleProvider(config, fetcher).generate(request);
    expect(result).toEqual({ content: '', toolCalls: [{ id: 'abc', name: 'current_time', arguments: '{}' }] });
    expect(fetcher.mock.calls[0][0]).toBe('https://example.test/v1/chat/completions');
    const init = fetcher.mock.calls[0][1]!;
    expect(init.signal).toBe(request.signal);
    expect(init.redirect).toBe('error');
    expect(JSON.parse(String(init.body)).max_tokens).toBe(1024);
  });
  it('normalizes provider-reported token usage when available', async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(json({
      choices: [{ message: { content: 'done' } }],
      usage: { prompt_tokens: 25, completion_tokens: 4 }
    }));
    expect((await new OpenAICompatibleProvider(config, fetcher).generate(request)).usage)
      .toEqual({ inputTokens: 25, outputTokens: 4 });
  });

  it('maps tool-result messages and tool specs to wire format', async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(json({ choices: [{ message: { content: 'done' } }] }));
    const tool = { name: 'read', description: 'read', parameters: { type: 'object' } };
    await new OpenAICompatibleProvider(config, fetcher).generate({ ...request, tools: [tool], messages: [
      { role: 'assistant', content: '', toolCalls: [{ id: 'id', name: 'read', arguments: '{}' }] },
      { role: 'tool', callId: 'id', content: '{"ok":true}' }
    ] });
    const body = JSON.parse(String(fetcher.mock.calls[0][1]!.body));
    expect(body.messages[0].tool_calls[0].function.name).toBe('read');
    expect(body.messages[1].tool_call_id).toBe('id');
    expect(body.tools[0].function).toEqual(tool);
  });
  it('rejects invalid payloads and truncated generations without leaking content', async () => {
    for (const payload of [{ choices: [] }, { choices: [{ finish_reason: 'length', message: { content: 'partial' } }] }]) {
      const provider = new OpenAICompatibleProvider(config, vi.fn<typeof fetch>().mockResolvedValue(json(payload)));
      await expect(provider.generate(request)).rejects.toThrow('response');
    }
  });
  it('does not leak provider error bodies', async () => {
    const provider = new OpenAICompatibleProvider(config, vi.fn<typeof fetch>().mockResolvedValue(json({ secret: 'private' }, 429)));
    await expect(provider.generate(request)).rejects.toThrow('rate_limit');
  });
  it('rejects oversized provider responses', async () => {
    const provider = new OpenAICompatibleProvider(config, vi.fn<typeof fetch>().mockResolvedValue(new Response('x'.repeat(300000))));
    await expect(provider.generate(request)).rejects.toThrow('response');
  });
});

it('records known zero usage separately from unavailable usage without logging the request',async()=>{
 const record=vi.spyOn(telemetry,'record');
 try {
   const fetcher=vi.fn<typeof fetch>().mockResolvedValueOnce(json({choices:[{message:{content:'ok'}}],usage:{prompt_tokens:0,completion_tokens:0}})).mockResolvedValueOnce(json({choices:[{message:{content:'ok'}}]}));
   const provider=new OpenAICompatibleProvider(config,fetcher);
   await provider.generate(request);await provider.generate(request);
   expect(record).toHaveBeenCalledWith('model_usage','reported','ok',{providerCalls:1,inputTokens:0,outputTokens:0});
   expect(record).toHaveBeenCalledWith('model_usage','unavailable','ok',{providerCalls:1});
   expect(JSON.stringify(record.mock.calls)).not.toContain('test-only-key');
 }finally{record.mockRestore();}
});
