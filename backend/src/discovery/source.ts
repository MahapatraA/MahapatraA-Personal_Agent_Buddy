import { z } from 'zod';
import { HttpError } from '../errors/http-error';

const board = z.string().regex(/^[a-z0-9][a-z0-9_-]{0,63}$/);
const clean = (value: string) => !/[\u0000-\u001f\u007f]/.test(value);
const company = z.string().trim().min(1).max(100).refine(clean);
export const sourceSchema = z.strictObject({ provider: z.enum(['greenhouse', 'lever']), board, company });
export type Source = z.infer<typeof sourceSchema>;
export type Posting = Source & { key: string; title: string; location: string; url: string; observedAt: Date };
export type SourceResult = { source: Source; status: 'available' | 'partial' | 'unavailable'; items: Posting[] };
export function discoveryConfig(env = process.env): Source[] {
  if (!env.JOB_DISCOVERY_SOURCES?.trim()) return [];
  try {
    const sources = z.array(sourceSchema).max(5).parse(JSON.parse(env.JOB_DISCOVERY_SOURCES));
    if (new Set(sources.map(s => s.provider + ':' + s.board)).size !== sources.length) throw Error();
    return sources;
  } catch { throw new HttpError(503, 'Invalid job discovery source configuration.'); }
}
const text = z.string().trim().min(1).max(300).refine(clean);
const locationText = z.string().trim().max(300).refine(clean);
const greenhouse = z.object({ id: z.number().int().positive().max(Number.MAX_SAFE_INTEGER), internal_job_id: z.number().int().positive().max(Number.MAX_SAFE_INTEGER).nullable(),
  title: text, location: z.object({ name: locationText }), absolute_url: z.string().max(2048) });
const lever = z.object({ id: z.uuid(), text, categories: z.object({ location: locationText.optional(), allLocations: z.array(locationText).max(20).optional() }), hostedUrl: z.string().max(2048) });
export function officialJobUrl(source: Source, id: string, raw: string) {
  try {
    const url = new URL(raw);
    if (url.protocol !== 'https:' || url.username || url.password || url.port) return null;
    const hosts = source.provider === 'greenhouse' ? ['boards.greenhouse.io', 'job-boards.greenhouse.io'] : ['jobs.lever.co'];
    const path = source.provider === 'greenhouse' ? '/' + source.board + '/jobs/' + id : '/' + source.board + '/' + id;
    if (!hosts.includes(url.hostname) || url.pathname.replace(/\/$/, '') !== path) return null;
    return url.origin + path; // Drop tracking parameters and fragments.
  } catch { return null; }
}
const MAX_BYTES = 2 * 1024 * 1024;
async function boundedJson(response: Response) {
  if (!response.ok || !response.body || Number(response.headers.get('content-length')) > MAX_BYTES) {
    await response.body?.cancel().catch(() => undefined); throw Error('unavailable');
  }
  const reader = response.body.getReader(); const decoder = new TextDecoder(); let size = 0, text = '';
  try {
    for (;;) {
      const { value, done } = await reader.read(); if (done) break;
      size += value.byteLength;
      if (size > MAX_BYTES) throw Error('source too large');
      text += decoder.decode(value, { stream: true });
    }
    return JSON.parse(text + decoder.decode());
  } finally { await reader.cancel().catch(() => undefined); reader.releaseLock(); }
}

export class JobSourceClient {
  // Public, user-independent feeds. Coalesce concurrent requests, cache errors briefly,
  // and never send the user's search terms, identity or credentials to the provider.
  private cache = new Map<string, { until: number; flight: Promise<SourceResult> }>();
  constructor(private fetcher: typeof fetch = fetch, private now = () => new Date()) {}
  list(source: Source): Promise<SourceResult> {
    const key = JSON.stringify(source), now = this.now().getTime();
    const cached = this.cache.get(key);
    if (cached && cached.until > now) return cached.flight;
    for (const [key, entry] of this.cache) if (entry.until <= now) this.cache.delete(key);
    if (this.cache.size >= 5) return Promise.resolve({ source, status: 'unavailable', items: [] });
    const entry = { until: now + 300000, flight: this.load(source) };
    this.cache.set(key, entry);
    void entry.flight.then(result => { if (result.status === 'unavailable') entry.until = this.now().getTime() + 30000; });
    return entry.flight;
  }
  private async load(source: Source): Promise<SourceResult> {
    try {
      const token = sourceSchema.parse(source).board;
      const url = source.provider === 'greenhouse' ? 'https://boards-api.greenhouse.io/v1/boards/' + token + '/jobs' :
        'https://api.lever.co/v0/postings/' + token + '?mode=json&limit=100';
      const raw = await boundedJson(await this.fetcher(url, { method: 'GET', redirect: 'error', headers: { Accept: 'application/json' }, signal: AbortSignal.timeout(8000) }));
      const greenhouseFeed = source.provider === 'greenhouse' ? z.object({ jobs: z.array(z.unknown()), meta: z.object({ total: z.number().int().nonnegative() }).optional() }).parse(raw) : null;
      const rows: unknown[] = greenhouseFeed ? greenhouseFeed.jobs : z.array(z.unknown()).parse(raw);
      const cap = source.provider === 'greenhouse' ? 1000 : 100;
      let partial = (greenhouseFeed?.meta?.total ?? rows.length) > rows.length || rows.length > cap || (source.provider === 'lever' && rows.length === cap);
      const items = new Map<string, Posting>(); const observedAt = this.now();
      for (const raw of rows.slice(0, cap)) {
        let id: string, title: string, location: string, rawUrl: string;
        if (source.provider === 'greenhouse') {
          const r = greenhouse.safeParse(raw); if (!r.success) { partial = true; continue; }
          if (r.data.internal_job_id === null) continue; // Prospect posts aren't vacancies.
          id = String(r.data.id); title = r.data.title; location = r.data.location.name; rawUrl = r.data.absolute_url;
        } else {
          const r = lever.safeParse(raw); if (!r.success) { partial = true; continue; }
          id = r.data.id; title = r.data.text; location = [...new Set([r.data.categories.location, ...(r.data.categories.allLocations ?? [])].filter(Boolean))].join(' / ').slice(0, 300); rawUrl = r.data.hostedUrl;
        }
        const url = officialJobUrl(source, id, rawUrl);
        if (!url) { partial = true; continue; }
        const key = source.provider + ':' + source.board + ':' + id;
        if (!items.has(key)) items.set(key, { ...source, key, title, location, url, observedAt });
      }
      return { source, status: partial ? 'partial' : 'available', items: [...items.values()] };
    } catch { return { source, status: 'unavailable', items: [] }; }
  }
}
export const searchSchema = z.strictObject({ query: z.string().trim().min(1).max(100), location: z.string().trim().max(100).default(''), notify: z.boolean().default(false), consent: z.literal(true) });
export type Search = z.infer<typeof searchSchema>;
export function matches(posting: Posting, input: Pick<Search, 'query' | 'location'>) {
  const haystack = (posting.title + ' ' + posting.company).normalize('NFKC').toLowerCase();
  return input.query.normalize('NFKC').toLowerCase().split(/\s+/).every(word => haystack.includes(word)) &&
    posting.location.normalize('NFKC').toLowerCase().includes(input.location.normalize('NFKC').toLowerCase());
}
