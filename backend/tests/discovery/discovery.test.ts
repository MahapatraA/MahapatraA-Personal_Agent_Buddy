import { describe, expect, it, vi } from 'vitest';
import express from 'express';
import request from 'supertest';
import { randomUUID } from 'node:crypto';
import { discoveryConfig, JobSourceClient, matches, officialJobUrl, type Source, type Posting } from '../../src/discovery/source';
import { DiscoveryRepository } from '../../src/discovery/repository';
import { DiscoveryService } from '../../src/discovery/service';
import { createDiscoveryRouter } from '../../src/routes/discovery.routes';
import { errorHandler } from '../../src/middleware/error.middleware';
import { signAccessToken } from '../../src/utils/jwt';

const source: Source = { provider: 'greenhouse', board: 'example', company: 'Example' };
const lever: Source = { provider: 'lever', board: 'company', company: 'Company' };
const id = '00000000-0000-4000-8000-000000000001', now = new Date('2031-01-01T00:00:00Z'), user = randomUUID();
const raw = { id: 123, internal_job_id: 1, title: 'Backend Engineer', location: { name: 'Bengaluru' }, absolute_url: 'https://job-boards.greenhouse.io/example/jobs/123?gh_src=tracking', content: 'private-like fixture' };
const posting: Posting = { ...source, key: 'greenhouse:example:123', title: raw.title, location: raw.location.name, url: 'https://job-boards.greenhouse.io/example/jobs/123', observedAt: now };
const json = (data: unknown, status = 200) => new Response(JSON.stringify(data), { status });
const query = { query: 'backend engineer', location: 'bengaluru', notify: true, consent: true as const };
describe('public job discovery', () => {
  it('is disabled by default and rejects arbitrary URLs, duplicate boards and excess sources', () => {
    expect(discoveryConfig({})).toEqual([]);
    const config = (value: unknown) => discoveryConfig({ JOB_DISCOVERY_SOURCES: JSON.stringify(value) });
    expect(config([source, lever])).toEqual([source, lever]);
    for (const v of [[{ ...source, board: '../private' }], [{ ...source, url: 'https://example.org' }], [source, source], Array.from({ length: 6 }, (_, i) => ({ ...source, board: 'board' + i }))]) expect(() => config(v)).toThrow();
  });
  it('normalizes real Greenhouse posts, skips prospects, duplicate and unsafe postings, caches and coalesces fetches', async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(json({ jobs: [raw, raw, { ...raw, id: 456, internal_job_id: null }, { ...raw, id: 789, absolute_url: 'https://evil.example/jobs/789' }, { id: 999 }] }));
    const client = new JobSourceClient(fetcher, () => now);
    const [a, b] = await Promise.all([client.list(source), client.list(source)]);
    expect(a).toEqual(b); expect(a.status).toBe('partial'); expect(a.items).toEqual([posting]);
    expect(fetcher).toHaveBeenCalledExactlyOnceWith('https://boards-api.greenhouse.io/v1/boards/example/jobs', expect.objectContaining({ method: 'GET', redirect: 'error', headers: { Accept: 'application/json' }, signal: expect.any(AbortSignal) }));
    expect(matches(posting, query)).toBe(true); expect(matches(posting, { query: 'frontend', location: '' })).toBe(false);
    expect(matches(posting, { query: 'backend', location: 'Kolkata' })).toBe(false);
  });
  it('marks omitted provider rows and unsafe control characters as partial', async () => {
    const client = new JobSourceClient(vi.fn<typeof fetch>().mockResolvedValue(json({ jobs: [raw, { ...raw, id: 456, title: 'Bad\u0000title' }], meta: { total: 3 } })), () => now);
    const found = await client.list(source);
    expect(found.status).toBe('partial'); expect(found.items).toEqual([posting]);
  });
  it('normalizes Lever fields and canonical public link, never application URLs or description HTML', async () => {
    const client = new JobSourceClient(vi.fn<typeof fetch>().mockResolvedValue(json([{ id, text: 'Developer', categories: { location: 'Remote', allLocations: ['Remote', 'India'] },
      hostedUrl: 'https://jobs.lever.co/company/' + id + '?source=example', applyUrl: 'https://jobs.lever.co/company/' + id + '/apply', description: '<script>unsafe</script>' }])), () => now);
    const r = await client.list(lever);
    expect(r.status).toBe('available');
    expect(r.items).toEqual([{ ...lever, key: 'lever:company:' + id, title: 'Developer', location: 'Remote / India', url: 'https://jobs.lever.co/company/' + id, observedAt: now }]);
  });
  it('rejects unsafe links including deceptive hosts, credentials, alternate board and redirects', () => {
    for (const url of ['http://boards.greenhouse.io/example/jobs/123','https://boards.greenhouse.io.evil.org/example/jobs/123','https://x@boards.greenhouse.io/example/jobs/123','https://boards.greenhouse.io:8443/example/jobs/123','https://boards.greenhouse.io/other/jobs/123','https://boards.greenhouse.io/example/jobs/456']) expect(officialJobUrl(source, '123', url)).toBeNull();
  });
  it('marks failures and oversized responses unavailable without exposing provider errors', async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValueOnce(json({ secret: 'private' }, 429)).mockResolvedValueOnce(new Response('x'.repeat(2 * 1024 * 1024 + 1)));
    const client = new JobSourceClient(fetcher, () => now);
    expect(await client.list(source)).toEqual({ source, status: 'unavailable', items: [] });
    expect(await client.list(lever)).toEqual({ source: lever, status: 'unavailable', items: [] });
    expect(fetcher).toHaveBeenCalledTimes(2);
  });
  it('previews matches using configured feeds without storage writes or notifications', async () => {
    const repo = new DiscoveryRepository(), client = new JobSourceClient();
    const begin = vi.spyOn(repo, 'begin');
    const store = vi.spyOn(repo, 'store');
    const list = vi.spyOn(client, 'list').mockResolvedValue({ source, status: 'available', items: [posting] });
    const notifications = { sendUpdate: vi.fn() };
    const service = new DiscoveryService(repo, client, notifications, () => [source], () => now);
    const result = await service.preview({ query: 'backend', location: 'Bengaluru' });
    expect(result.items).toEqual([posting]);
    expect(list).toHaveBeenCalledExactlyOnceWith(source);
    expect(begin).not.toHaveBeenCalled();
    expect(store).not.toHaveBeenCalled();
    expect(notifications.sendUpdate).not.toHaveBeenCalled();
  });
  it('sends generic push only after new jobs are persisted and consented, marks partial source explicitly', async () => {
    const repo = new DiscoveryRepository(), client = new JobSourceClient(), revision = randomUUID();
    vi.spyOn(repo, 'begin').mockResolvedValue(revision);
    const store = vi.spyOn(repo, 'store').mockResolvedValue({ inserted: 1, storageFull: false });
    vi.spyOn(repo, 'active').mockResolvedValue(true);
    const list = vi.spyOn(client, 'list').mockImplementation(async s => s.provider === 'greenhouse' ? { source: s, status: 'available', items: [posting] } : { source: s, status: 'unavailable', items: [] });
    const notifications = { sendUpdate: vi.fn().mockResolvedValue({ attempted: 1, accepted: 1 }) };
    const service = new DiscoveryService(repo, client, notifications, () => [source, lever], () => now);
    expect(await service.search(user, query)).toMatchObject({ items: [posting], newCount: 1, notification: 'accepted', sources: [{ status: 'available' }, { status: 'unavailable' }] });
    expect(store).toHaveBeenCalledWith(user, revision, [posting], now); expect(notifications.sendUpdate).toHaveBeenCalledExactlyOnceWith(user);
    store.mockResolvedValue({ inserted: 0, storageFull: false });
    expect((await service.search(user, query)).notification).toBe('no_new_jobs');
    store.mockResolvedValue({ inserted: 1, storageFull: false });
    expect((await service.search(user, { ...query, notify: false })).notification).toBe('not_requested');
    expect(notifications.sendUpdate).toHaveBeenCalledOnce(); expect(list).toHaveBeenCalledTimes(6);
  });
  it('does not push after clear or duplicate search; reports ambiguous FCM failure safely', async () => {
    const repo = new DiscoveryRepository(), client = new JobSourceClient();
    vi.spyOn(repo, 'begin').mockResolvedValue(randomUUID()); vi.spyOn(repo, 'store').mockResolvedValue({ inserted: 1, storageFull: false });
    const active = vi.spyOn(repo, 'active').mockResolvedValue(false);
    vi.spyOn(client, 'list').mockResolvedValue({ source, status: 'available', items: [posting] });
    const notify = { sendUpdate: vi.fn().mockRejectedValue(Error('secret')) };
    const service = new DiscoveryService(repo, client, notify, () => [source], () => now);
    expect((await service.search(user, query)).notification).toBe('unconfirmed'); expect(notify.sendUpdate).not.toHaveBeenCalled();
    active.mockResolvedValue(true);
    expect((await service.search(user, query)).notification).toBe('unconfirmed'); expect(notify.sendUpdate).toHaveBeenCalledOnce();
  });
  it('authorizes requests, rejects unconsented search and arbitrary source or identity, marks no-store', async () => {
    const service = new DiscoveryService();
    const search = vi.spyOn(service, 'search').mockResolvedValue({ items: [], sources: [], truncated: false, newCount: 0, storageFull: false, notification: 'not_requested' });
    const app = express(); app.use(express.json()); app.use('/discovery', createDiscoveryRouter(service)); app.use(errorHandler);
    const auth = 'Bearer ' + signAccessToken(user, randomUUID());
    expect((await request(app).post('/discovery/search').send(query)).status).toBe(401);
    expect((await request(app).post('/discovery/search').set('Authorization', auth).send({ ...query, consent: false })).status).toBe(400);
    expect((await request(app).post('/discovery/search').set('Authorization', auth).send({ ...query, url: 'http://localhost' })).status).toBe(400);
    expect((await request(app).post('/discovery/search').set('Authorization', auth).send({ ...query, userId: randomUUID() })).status).toBe(400);
    const response = await request(app).post('/discovery/search').set('Authorization', auth).send(query);
    expect(response.status).toBe(200); expect(response.headers['cache-control']).toBe('no-store');
    expect(search).toHaveBeenCalledExactlyOnceWith(user, query);
  });
  it('requires owner authentication and rejects arbitrary verification URLs or identities', async () => {
    const service = new DiscoveryService(), verify = vi.spyOn(service, 'verify').mockResolvedValue({ status: 'observed', observedAt: now.toISOString() });
    const app = express(); app.use(express.json()); app.use('/discovery', createDiscoveryRouter(service)); app.use(errorHandler);
    const auth = 'Bearer ' + signAccessToken(user, randomUUID());
    expect((await request(app).post('/discovery/verify').send({ key: posting.key })).status).toBe(401);
    expect((await request(app).post('/discovery/verify').set('Authorization', auth).send({ key: posting.key, url: 'https://evil.example' })).status).toBe(400);
    expect((await request(app).post('/discovery/verify').set('Authorization', auth).send({ key: posting.key, userId: randomUUID() })).status).toBe(400);
    const response = await request(app).post('/discovery/verify').set('Authorization', auth).send({ key: posting.key });
    expect(response.status).toBe(200); expect(response.headers['cache-control']).toBe('no-store');
    expect(verify).toHaveBeenCalledExactlyOnceWith(user, posting.key);
  });

});
