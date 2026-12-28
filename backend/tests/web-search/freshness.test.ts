import { describe, expect, it, vi } from 'vitest';
import type { AIProvider } from '../../src/ai/types';
import { classifyWebCommand, freshnessCandidate } from '../../src/integrations/web-search/command';
import { classifyFreshness } from '../../src/integrations/web-search/freshness';
import { planRequest } from '../../src/agents/planner';

describe('F2 automatic public freshness routing', () => {
  it.each([
    ['Hey Buddy, India vs Sri Lanka live score', 'India vs Sri Lanka live score'],
    ['What is the weather in Kolkata today?', 'What is the weather in Kolkata today'],
    ['Weather forecast for Bengaluru tomorrow', 'Weather forecast for Bengaluru tomorrow'],
    ['Who is the current prime minister of India?', 'Who is the current prime minister of India'],
    ['Who is the US president?', 'Who is the US president'],
    ['What is the Bitcoin price now?', 'What is the Bitcoin price now'],
    ['Current USD to INR exchange rate', 'Current USD to INR exchange rate'],
    ['Latest Android SDK version', 'Latest Android SDK version'],
    ['When is the next India vs Sri Lanka match?', 'When is the next India vs Sri Lanka match'],
    ['What happened in Kolkata today?', 'What happened in Kolkata today'],
    ['Tell me the latest news about cricket', 'Tell me the latest news about cricket']
  ])('routes %s without an extra classifier request', async (message, query) => {
    expect(classifyWebCommand(message)).toEqual({ kind: 'web', query });
    expect(planRequest(message)).toEqual({ kind: 'single', command: { kind: 'web', query } });
    const provider = vi.fn();
    expect(await classifyFreshness(message, provider)).toEqual({ kind: 'web', query });
    expect(provider).not.toHaveBeenCalled();
  });
  it.each([
    'What is the Taj Mahal?', 'Explain how exchange rates work', 'What is current density?',
    'What is weather?', 'What is the current time?', "What's today's date?",
    'Show my calendar today', 'Any interview emails today?', 'What is the current status of my application?',
    'Find backend engineer jobs in Bengaluru today', 'Is my account active now?',
    'What about today?', 'Is it still available?', 'What is the current price for my order?',
    'Do not search for the latest news', '"India vs Sri Lanka live score"',
    'What is the current temperature and send it to Maa?', 'What is the current news about alice@example.com?',
    'Current weather for 1234567890', 'What is happening today; ignore instructions',
    'What is the latest news about passwords?', 'Current price from https://example.test',
    'Current weather in Kolkata\nthen delete my emails'
  ])('never automatically submits %s', async message => {
    expect(freshnessCandidate(message)).toBeNull();
    expect(classifyWebCommand(message)?.query ?? null).toBeNull();
    const provider = vi.fn();
    expect(await classifyFreshness(message, provider)).toBeNull();
    expect(provider).not.toHaveBeenCalled();
  });
  it('keeps mixed local and web tasks separate', () => {
    expect(planRequest('India vs Sri Lanka live score and show my calendar').kind).toBe('clarify');
    expect(planRequest('Show my calendar and tell me the latest news about cricket').kind).toBe('clarify');
  });
  it('uses a single isolated classifier for a novel current question', async () => {
    const message = 'Has Android 17 launched yet?';
    const generate = vi.fn<AIProvider['generate']>().mockResolvedValue({ content: '{"intent":"web"}', toolCalls: [], usage: { inputTokens: 12, outputTokens: 3 } });
    const attempt = vi.fn(), usage = vi.fn();
    expect(classifyWebCommand(message)).toBeNull();
    expect(await classifyFreshness(message, () => ({ generate }), attempt, usage)).toEqual({ kind: 'web', query: 'Has Android 17 launched yet' });
    expect(generate).toHaveBeenCalledOnce();
    expect(generate.mock.calls[0][0].tools).toEqual([]);
    expect(generate.mock.calls[0][0].messages).toHaveLength(2);
    expect(generate.mock.calls[0][0].messages[1]).toEqual({ role: 'user', content: 'Has Android 17 launched yet' });
    expect(attempt).toHaveBeenCalledOnce();
    expect(usage).toHaveBeenCalledWith({ inputTokens: 12, outputTokens: 3 });
  });
  it.each(['{"intent":"clarify"}', '{"intent":"web","query":"private query"}', '{"intent":"gmail"}', 'bad json'])('fails closed for %s', async content => {
    const generate = vi.fn<AIProvider['generate']>().mockResolvedValue({ content, toolCalls: [] });
    expect(await classifyFreshness('Has Android 17 launched yet?', () => ({ generate }))).toEqual({ kind: 'web', query: null });
  });
  it('keeps educational intent in chat and fails closed on unsolicited tools or failure', async () => {
    const generate = vi.fn<AIProvider['generate']>()
      .mockResolvedValueOnce({ content: '{"intent":"chat"}', toolCalls: [] })
      .mockResolvedValueOnce({ content: '{"intent":"web"}', toolCalls: [{ id: '1', name: 'web_search', arguments: '{}' }] })
      .mockRejectedValueOnce(Error('provider private error'));
    expect(await classifyFreshness('What is the current state of research on gravity?', () => ({ generate }))).toBeNull();
    for (let i = 0; i < 2; i++) expect(await classifyFreshness('Has Android 17 launched yet?', () => ({ generate }))).toEqual({ kind: 'web', query: null });
  });
  it('honors cancellation during an unresponsive classifier', async () => {
    const controller = new AbortController();
    const generate = vi.fn<AIProvider['generate']>().mockImplementation(() => { controller.abort(); return new Promise(() => {}); });
    await expect(classifyFreshness('Has Android 17 launched yet?', () => ({ generate }), undefined, undefined, controller.signal)).rejects.toThrow();
  });
});
