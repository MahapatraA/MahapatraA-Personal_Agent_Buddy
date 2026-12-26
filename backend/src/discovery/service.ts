import { HttpError } from '../errors/http-error';
import { NotificationService } from '../integrations/notifications/service';
import { DiscoveryRepository } from './repository';
import { rankPostings } from './ranking';
import { discoveryConfig, JobSourceClient, sharedJobSourceClient, type Search } from './source';

export class DiscoveryService {
  constructor(private repository = new DiscoveryRepository(), private sources: JobSourceClient = sharedJobSourceClient,
    private notifications: Pick<NotificationService, 'sendUpdate'> = new NotificationService(), private config = discoveryConfig, private now = () => new Date()) {}
  status() { const sources = this.config(); return { configured: sources.length > 0, sources }; }
  async search(userId: string, input: Search) {
    const sources = this.config();
    if (!sources.length) throw new HttpError(503, 'Job discovery is not configured.');
    const revision = await this.repository.begin(userId, this.now());
    const { items, sources: results, truncated } = await this.find(sources, input);
    const { inserted, storageFull } = await this.repository.store(userId, revision, items, this.now());
    let notification: 'not_requested' | 'no_new_jobs' | 'accepted' | 'unconfirmed' = input.notify ? 'no_new_jobs' : 'not_requested';
    if (input.notify && inserted > 0) {
      notification = 'unconfirmed';
      try {
        if (await this.repository.active(userId, revision)) {
          const result = await this.notifications.sendUpdate(userId);
          if (result.attempted > 0 && result.accepted === result.attempted) notification = 'accepted';
        }
      } catch { /* never retry ambiguous push; jobs remain available */ }
    }
    return { items, sources: results, truncated,
      newCount: inserted, storageFull, notification };
  }
  // Preview is a read-only search: no saved history, push, identity or user query sent upstream.
  async preview(input: Pick<Search, 'query' | 'location'>) {
    const sources = this.config();
    if (!sources.length) throw new HttpError(503, 'Job discovery is not configured.');
    return this.find(sources, input);
  }
  async previewNew(userId: string, input: Pick<Search, 'query' | 'location'>) {
    const sources = this.config();
    if (!sources.length) throw new HttpError(503, 'Job discovery is not configured.');
    return this.find(sources, input, await this.repository.knownKeys(userId, this.now()));
  }
  // Check a saved owner-scoped listing only against its configured, validated provider feed.
  // Absence in incomplete/unavailable feeds is never interpreted as closure.
  async verify(userId: string, key: string) {
    const saved = await this.repository.findSaved(userId, key, this.now());
    if (!saved) throw new HttpError(404, 'Saved job not found.');
    const source = this.config().find(s => s.provider === saved.provider && s.board === saved.board);
    if (!source) return { status: 'unknown' as const, observedAt: null };
    const result = await this.sources.list(source);
    const found = result.items.find(item => item.key === key);
    if (found) return { status: 'observed' as const, observedAt: found.observedAt.toISOString() };
    return { status: result.status === 'available' ? 'not_listed' as const : 'unknown' as const, observedAt: null };
  }
  private async find(sources: ReturnType<typeof discoveryConfig>, input: Pick<Search, 'query' | 'location'>, known?: Set<string>) {
    const results = await Promise.all(sources.map(s => this.sources.list(s)));
    const candidates = rankPostings(results.flatMap(result => result.items), input).filter(p => !known?.has(p.key));
    const items = candidates.slice(0, 50);
    return { items, sources: results.map(({ source, status }) => ({ ...source, status })), truncated: candidates.length > items.length };
  }
  list(userId: string, offset: number) { return this.repository.list(userId, offset, this.now()); }
  clear(userId: string) { return this.repository.clear(userId); }
}
