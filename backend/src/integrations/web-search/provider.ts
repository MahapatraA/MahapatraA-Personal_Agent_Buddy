import { publicWebUrl } from './links';

export interface WebSource { id: number; title: string; url: string; excerpt: string }
export class WebSearchError extends Error {
  constructor(readonly code: 'unconfigured' | 'quota' | 'unavailable') { super('Web search ' + code); }
}
const ENDPOINT = 'https://api.tavily.com/search';
const MAX_BYTES = 128 * 1024;
const MAX_SOURCES = 5;

export function webConfig(env: NodeJS.ProcessEnv = process.env) {
  const key = env.TAVILY_API_KEY?.trim();
  return env.WEB_SEARCH_ENABLED === 'true' && key && !/[\s\p{Cc}\p{Cf}]/u.test(key) ? { key } : null;
}

export function cleanSource(value: string, max: number): string {
  return value.replace(/[\s\p{Cc}\p{Cf}]+/gu, ' ').trim().slice(0, max);
}

export function parseSources(value: unknown): WebSource[] {
  if (typeof value !== 'object' || !value || !('results' in value) || !Array.isArray(value.results)) throw new WebSearchError('unavailable');
  const sources: WebSource[] = [];
  const seen = new Set<string>();
  for (const item of value.results.slice(0, 20)) {
    if (!item || typeof item !== 'object' || typeof item.url !== 'string' || typeof item.title !== 'string' || typeof item.content !== 'string') continue;
    const url = publicWebUrl(item.url);
    const title = cleanSource(item.title, 140);
    const excerpt = cleanSource(item.content, 900);
    if (!url || !title || excerpt.length < 20 || seen.has(url)) continue;
    seen.add(url);
    sources.push({ id: sources.length + 1, title, url, excerpt });
    if (sources.length === MAX_SOURCES) break;
  }
  return sources;
}

async function boundedJson(response: Response): Promise<unknown> {
  if (!response.body) throw new WebSearchError('unavailable');
  const reader = response.body.getReader(), decoder = new TextDecoder();
  let count = 0, body = '';
  try {
    while (true) {
      const next = await reader.read();
      if (next.done) break;
      count += next.value.byteLength;
      if (count > MAX_BYTES) throw new WebSearchError('unavailable');
      body += decoder.decode(next.value, { stream: true });
    }
    return JSON.parse(body + decoder.decode());
  } finally {
    await reader.cancel().catch(() => undefined);
    reader.releaseLock();
  }
}

export async function searchTavily(query: string, key: string, signal: AbortSignal, fetcher: typeof fetch = fetch): Promise<WebSource[]> {
  signal.throwIfAborted();
  try {
    const response = await fetcher(ENDPOINT, {
      method: 'POST', redirect: 'error', signal,
      headers: { Authorization: 'Bearer ' + key, 'Content-Type': 'application/json' },
      body: JSON.stringify({ query, search_depth: 'basic', topic: 'general', auto_parameters: false, max_results: MAX_SOURCES,
        include_answer: false, include_raw_content: false, include_images: false })
    });
    if (!response.ok) {
      await response.body?.cancel().catch(() => undefined);
      throw new WebSearchError([402, 429, 432, 433].includes(response.status) ? 'quota' : 'unavailable');
    }
    const results = parseSources(await boundedJson(response));
    signal.throwIfAborted();
    return results;
  } catch (error) {
    if (error instanceof WebSearchError) throw error;
    throw new WebSearchError('unavailable');
  }
}
