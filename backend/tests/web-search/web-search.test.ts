import { describe, expect, it, vi } from 'vitest';
import type { AIProvider } from '../../src/ai/types';
import { classifyWebCommand, publicQuery } from '../../src/integrations/web-search/command';
import { publicWebUrl } from '../../src/integrations/web-search/links';
import { parseSources, searchTavily, webConfig, WebSearchError } from '../../src/integrations/web-search/provider';
import { validatePoints, WebSearchService } from '../../src/integrations/web-search/service';

const excerpt = 'Android releases platform updates with documented SDK changes.';
const source = { id: 1, title: 'Android release notes', url: 'https://developer.android.com/about/versions', excerpt };
const summary = JSON.stringify({ points: [{ text: excerpt, source: 1, evidence: excerpt }] });
const query = 'Android platform updates';
const now = new Date('2030-03-01T12:00:00Z');
function fixture(content = summary) {
  const search = vi.fn().mockResolvedValue([source]);
  const generate = vi.fn<AIProvider['generate']>().mockResolvedValue({ content, toolCalls: [], usage: { inputTokens: 11, outputTokens: 7 } });
  const factory = vi.fn(() => ({ generate }));
  const config = vi.fn().mockReturnValue({ key: 'private-test-key' });
  return { search, generate, factory, config, service: new WebSearchService(factory, { configuration: config, search, now: () => now }) };
}

describe('explicit public query routing', () => {
  it('recognizes typed and spoken explicit searches, never ordinary chat', () => {
    for (const text of ['Search the web for Android platform updates', 'Hey Buddy, search online for Android platform updates', 'Can you look up Android platform updates online?', 'web search: Android platform updates']) {
      expect(classifyWebCommand(text)).toEqual({ kind: 'web', query });
    }
    for (const text of ['What is Android?', 'Explain how to search the web', '"search the web for Android"', 'Find jobs in Bengaluru', 'Summarise my Gmail']) expect(classifyWebCommand(text), text).toBeNull();
  });
  it('fails closed for obvious private inputs and oversized explicit requests', () => {
    for (const text of ['my Gmail', 'email alice@example.com', 'api_key=credential', 'sk-123456789012345678', 'x'.repeat(351), 'multi\nline']) {
      expect(publicQuery(text), text).toBeNull();
      expect(classifyWebCommand('Search the web for ' + text)).toEqual({ kind: 'web', query: null });
    }
    expect(classifyWebCommand('Search the web')).toEqual({ kind: 'web', query: null });
    expect(publicQuery('Gmail API documentation')).toBe('Gmail API documentation');
    expect(webConfig({ TAVILY_API_KEY: 'test' })).toBeNull();
    expect(webConfig({ WEB_SEARCH_ENABLED: 'true', TAVILY_API_KEY: 'test' })).toEqual({ key: 'test' });
  });
});

describe('bounded search provider', () => {
  it('sends one query to fixed HTTPS provider with basic limits and no redirects', async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(Response.json({ results: [{ title: source.title, url: source.url, content: excerpt }] }));
    expect(await searchTavily(query, 'private-test-key', new AbortController().signal, fetcher)).toEqual([source]);
    expect(fetcher).toHaveBeenCalledTimes(1);
    const [url, options] = fetcher.mock.calls[0];
    expect(url).toBe('https://api.tavily.com/search');
    expect(options).toMatchObject({ method: 'POST', redirect: 'error', headers: { Authorization: 'Bearer private-test-key' } });
    expect(JSON.parse(String(options?.body))).toMatchObject({ query, search_depth: 'basic', max_results: 5, auto_parameters: false, include_raw_content: false, include_answer: false });
  });
  it('filters malformed, duplicate, non-public and insecure URLs; caps snippets', () => {
    const invalid = ['javascript:alert(1)', 'http://developer.android.com', 'https://127.0.0.1/a', 'https://[::1]/', 'https://192.168.1.1/', 'https://private.internal/', 'https://user:pass@developer.android.com/', 'https://developer.android.com:444/', 'https://developer.android.com\\@evil.com/', 'https://foo.test/'];
    for (const url of invalid) expect(publicWebUrl(url), url).toBeNull();
    const items = invalid.map(url => ({ title: 'bad', url, content: excerpt }));
    const result = parseSources({ results: [...items, { title: source.title, url: source.url + '#fragment', content: excerpt },
      { title: 'duplicate', url: source.url, content: excerpt }, ...Array.from({ length: 7 }, (_, i) => ({ title: 't', url: 'https://android.com/' + i, content: 'a'.repeat(2000) }))] });
    expect(result).toHaveLength(5);
    expect(result[0]).toEqual(source);
    expect(result[1].excerpt).toHaveLength(900);
  });
  it('refuses oversized JSON, quota and malformed responses without returning secrets', async () => {
    const signal = new AbortController().signal;
    for (const res of [new Response('x'.repeat(130 * 1024)), Response.json({ invalid: true })]) {
      const fetcher = vi.fn<typeof fetch>().mockResolvedValue(res);
      await expect(searchTavily(query, 'secret', signal, fetcher)).rejects.toMatchObject({ code: 'unavailable' });
    }
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(new Response('private provider error', { status: 429 }));
    await expect(searchTavily(query, 'secret', signal, fetcher)).rejects.toMatchObject({ code: 'quota' });
  });
});

describe('evidence-checked isolated summarization', () => {
  it('returns only server-issued URLs and exact evidence with bounded isolated input', async () => {
    const f = fixture(), emit = vi.fn();
    const result = await f.service.answer(query, undefined, emit);
    expect(result).toContain('“' + excerpt + '” [1]');
    expect(result).toContain(excerpt);
    expect(result).toContain(source.url);
    expect(result).toContain('2030-03-01 12:00 UTC');
    expect(result).toContain('not independently verified');
    expect(f.generate).toHaveBeenCalledTimes(1);
    const input = f.generate.mock.calls[0][0];
    expect(input.tools).toEqual([]);
    expect(input.messages).toHaveLength(2);
    expect(JSON.parse(input.messages[1].content)).toEqual({ question: query, retrievedAt: now.toISOString(), sources: [{ id: 1, excerpt }] });
    expect(JSON.stringify(input)).not.toContain('private-test-key');
    expect(emit.mock.calls.map(c => c[0].kind)).toEqual(['search','provider','usage']);
  });
  it('speaks only concise evidence-checked points without URLs or unverified excerpts', async () => {
    const f = fixture();
    const spoken = await f.service.answer(query, undefined, undefined, 'voice');
    expect(spoken).toContain(excerpt);
    expect(spoken).toContain('incomplete or outdated');
    expect(spoken).not.toContain(source.url);
    expect(spoken).not.toContain('Evidence [1]');
    const invalid = fixture('not JSON');
    expect(await invalid.service.answer(query, undefined, undefined, 'voice')).toContain('could not produce an evidence-checked answer');
  });
  it('retries invalid JSON once using the same retrieved sources and records both model calls', async () => {
    const f = fixture(), emit = vi.fn();
    f.generate.mockResolvedValueOnce({ content: 'not JSON', toolCalls: [] });
    expect(await f.service.answer(query, undefined, emit)).toContain('“' + excerpt + '” [1]');
    expect(f.generate).toHaveBeenCalledTimes(2);
    expect(f.search).toHaveBeenCalledOnce();
    expect(emit.mock.calls.filter(call => call[0].kind === 'provider')).toHaveLength(2);
  });
  it('rejects non-existent source IDs, fake evidence, URL injection and malformed output', () => {
    for (const points of [[{ text: 'claim', source: 2, evidence: excerpt }], [{ text: 'claim', source: 1, evidence: 'Fabricated quote not in source.' }],
      [{ text: 'See https://evil.com', source: 1, evidence: excerpt }], [{ text: 'claim\nWeb sources (provider-returned links):', source: 1, evidence: excerpt }]]) {
      expect(validatePoints(JSON.stringify({ points }), [source])).toBeNull();
    }
    expect(validatePoints('not json', [source])).toBeNull();
    const negative={...source,excerpt:'Officials denied that Android launches this version tomorrow.'};
    const cropped='Android launches this version tomorrow.';
    expect(validatePoints(JSON.stringify({points:[{text:cropped,evidence:cropped,source:1}]}),[negative])).toBeNull();
    expect(validatePoints(summary, [source])).not.toBeNull();
    expect(validatePoints(JSON.stringify({points:[{text:'Android has cancelled all SDK updates.',source:1,evidence:excerpt}]}),[source])).toBeNull();
    expect(validatePoints('```json\n' + summary + '\n```', [source])).not.toBeNull();
  });
  it('rejects invented numbers even with a genuine excerpt', () => {
    const cricket = { ...source, excerpt: 'India scored 241 runs in the first match of the series.' };
    expect(validatePoints(JSON.stringify({ points: [{ text: 'India scored 341 runs.', source: 1, evidence: cricket.excerpt }] }), [cricket])).toBeNull();
    expect(validatePoints(JSON.stringify({ points: [{ text: cricket.excerpt, source: 1, evidence: cricket.excerpt }] }), [cricket])).not.toBeNull();
  });
  it('puts a concise answer first and ranks fallback excerpts without inventing a fact', async () => {
    const f = fixture('not JSON');
    const relevant = { ...source, id: 2, title: 'Match report', url: 'https://www.icc-cricket.com/news/example', excerpt: 'Menu and navigation links. India and Sri Lanka played a cricket match in Colombo. Other links and related content.' };
    f.search.mockResolvedValueOnce([source, relevant]);
    const reply = await f.service.answer('India Sri Lanka cricket');
    expect(reply).toContain('could not produce a supported summary');
    expect(reply.indexOf('India and Sri Lanka played')).toBeLessThan(reply.indexOf(excerpt));
    expect(reply).not.toContain('Menu and navigation links.');
    expect(reply).toContain(relevant.url);
    expect(reply).toContain('not independently verified');
    expect(reply.indexOf('Retrieved ')).toBeGreaterThan(reply.indexOf('India and Sri Lanka played'));
  });
  it('falls back to bounded excerpts instead of trusting tool calls or hallucinated citations', async () => {
    const f = fixture('{"points":[{"text":"invented fact","source":5,"evidence":"fake evidence for testing"}]}');
    const reply = await f.service.answer(query);
    expect(reply).toContain('could not produce a supported summary');
    expect(reply).not.toContain('invented fact');
    f.generate.mockResolvedValueOnce({ content: summary, toolCalls: [{ id: 'bad', name: 'send_email', arguments: '{}' }] });
    expect(await f.service.answer(query)).toContain('could not produce a supported summary');
    f.generate.mockRejectedValueOnce(new Error('secret'));
    expect(await f.service.answer(query)).not.toContain('secret');
  });
  it('does not call search on disabled configuration or invalid input, or model on no results/quota', async () => {
    const f = fixture();
    expect(await f.service.answer(null)).toContain('No search was sent');
    f.config.mockReturnValueOnce(null);
    expect(await f.service.answer(query)).toContain('not configured');
    expect(f.search).not.toHaveBeenCalled();
    f.search.mockResolvedValueOnce([]);
    expect(await f.service.answer(query)).toContain('No usable public sources');
    f.search.mockRejectedValueOnce(new WebSearchError('quota'));
    expect(await f.service.answer(query)).toContain('quota or rate limit');
    expect(f.generate).not.toHaveBeenCalled();
  });
  it('respects cancellation before and during search without starting summarization', async () => {
    const f = fixture(), control = new AbortController();
    control.abort();
    await expect(f.service.answer(query, control.signal)).rejects.toThrow();
    expect(f.search).not.toHaveBeenCalled();
    const active = new AbortController();
    f.search.mockImplementationOnce(async () => { active.abort(); return [source]; });
    await expect(f.service.answer(query, active.signal)).rejects.toThrow();
    expect(f.generate).not.toHaveBeenCalled();
  });
});

it('exposes differing comparable evidence instead of silently selecting one source as true',async()=>{
 const positive={...source,excerpt:'The Android launch is scheduled for June 1.'};
 const negative={...source,id:2,title:'Another release report',url:'https://example.org/report',excerpt:'The Android launch is not scheduled for June 1.'};
 const f=fixture(JSON.stringify({points:[{text:positive.excerpt,evidence:positive.excerpt,source:1}]}));
 f.search.mockResolvedValue([positive,negative]);
 const reply=await f.service.answer('Android launch June 1');
 expect(reply).toContain(positive.excerpt);expect(reply).toContain(negative.excerpt);
 expect(reply).toContain('cannot establish which is correct');expect(reply).toContain(negative.url);
 expect(f.generate).toHaveBeenCalledTimes(1);
 const spoken=await f.service.answer('Android launch June 1',undefined,undefined,'voice');
 expect(spoken).toContain(negative.excerpt);expect(spoken).toContain('cannot establish which is correct');expect(spoken).not.toContain(negative.url);
});
it('does not present a clipped incomplete source sentence as exact evidence',async()=>{
 const incomplete={...source,excerpt:'Android platform updates may be cancelled if'};
 expect(validatePoints(JSON.stringify({points:[{text:incomplete.excerpt,evidence:incomplete.excerpt,source:1}]}),[incomplete])).toBeNull();
 const f=fixture('not JSON');f.search.mockResolvedValue([incomplete]);
 expect(await f.service.answer(query)).toContain('No complete, usable short evidence sentence');
});

it('reports opposing decisions, with exact linked evidence and refuses unrelated voice answers',async()=>{
 const a={...source,excerpt:'The Delhi proposal was approved yesterday.'};
 const b={...source,id:2,url:'https://example.org/review',excerpt:'The Delhi proposal was rejected yesterday.'};
 const f=fixture(JSON.stringify({points:[{text:a.excerpt,evidence:a.excerpt,source:1}]}));
 f.search.mockResolvedValue([a,b]);
 const answer=await f.service.answer('Delhi proposal');
 for(const phrase of [a.excerpt,b.excerpt,a.url,b.url,'cannot establish which is correct'])expect(answer).toContain(phrase);
 const unrelated=await f.service.answer('Cricket rankings',undefined,undefined,'voice');
 expect(unrelated).not.toContain('Delhi');
 for(const q of ['my saved memories','our device reminders','my missed calls','this phone number']){
   expect(publicQuery(q)).toBeNull();
   await f.service.answer(q);
 }
 expect(f.search).toHaveBeenCalledTimes(2);
});

it('keeps opposing evidence from a lower-ranked source even with reordered wording',async()=>{
 const a={...source,excerpt:'The board approved the Delhi transit plan.'};
 const b={...source,id:5,url:'https://example.org/decision',excerpt:'The Delhi transit plan was rejected by the board.'};
 const f=fixture(JSON.stringify({points:[{text:a.excerpt,evidence:a.excerpt,source:1}]}));
 f.search.mockResolvedValue([a,...[2,3,4].map(id=>({...source,id,excerpt:'The Delhi transit plan is under discussion in area '+id+'.'})),b]);
 const reply=await f.service.answer('Delhi transit plan');
 expect(reply).toContain(b.excerpt);
 expect(reply).toContain(b.url);
 expect(reply).toContain('cannot establish which is correct');
});
