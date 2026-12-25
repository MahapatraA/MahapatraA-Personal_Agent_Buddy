import { randomUUID } from 'node:crypto';
import { eq, inArray } from 'drizzle-orm';
import { afterAll, afterEach, describe, expect, it } from 'vitest';
import { closeDatabase, getDatabase } from '../../src/db/client';
import { discoveredJobs, discoveryState, users } from '../../src/db/schema';
import { DiscoveryRepository, MAX_SAVED_JOBS, RETENTION_MS } from '../../src/discovery/repository';
import type { Posting } from '../../src/discovery/source';
const ids: string[] = [], repo = new DiscoveryRepository(), now = new Date('2031-01-01T00:00:00Z'), later = new Date(now.getTime() + 31000);
async function account() {
  const id = randomUUID(); ids.push(id);
  await getDatabase().insert(users).values({ id, email: id + '@example.org', passwordHash: 'test' }); return id;
}
function job(i = 1, observedAt = now): Posting { return { provider: 'greenhouse', board: 'example', company: 'Example', key: 'greenhouse:example:' + i, title: 'Engineer', location: 'Remote', url: 'https://job-boards.greenhouse.io/example/jobs/' + i, observedAt }; }
describe('persistent job discovery', () => {
  afterEach(async () => { if (ids.length) await getDatabase().delete(users).where(inArray(users.id, ids.splice(0))); });
  afterAll(closeDatabase);
  it('deduplicates by owner/source/id, updates observation without duplicate notifications, preserves ownership', async () => {
    const a = await account(), b = await account();
    const rev = await repo.begin(a, now);
    expect(await repo.store(a, rev, [job(), job()], now)).toEqual({ inserted: 1, storageFull: false });
    expect((await repo.list(b, 0, now)).items).toEqual([]);
    const rev2 = await repo.begin(a, later);
    expect(await repo.store(a, rev2, [{ ...job(1, later), title: 'Updated' }], later)).toEqual({ inserted: 0, storageFull: false });
    const stored = (await repo.list(a, 0, later)).items;
    expect(stored).toHaveLength(1); expect(stored[0]).toMatchObject({ title: 'Updated', observedAt: later, discoveredAt: now });
    const other = await repo.begin(b, later);
    expect(await repo.store(b, other, [job()], later)).toMatchObject({ inserted: 1 });
    await repo.clear(b); expect((await repo.list(a, 0, later)).items).toHaveLength(1);
  });
  it('serializes cooldown and fences in-flight writes after clear or newer searches', async () => {
    const a = await account();
    const results = await Promise.allSettled([repo.begin(a, now), repo.begin(a, now)]);
    expect(results.filter(r => r.status === 'fulfilled')).toHaveLength(1);
    const first = results.find(r => r.status === 'fulfilled') as PromiseFulfilledResult<string>;
    const rev = await repo.begin(a, later);
    await expect(repo.store(a, first.value, [job()], later)).rejects.toMatchObject({ status: 409 });
    await repo.clear(a);
    expect(await repo.active(a, rev)).toBe(false);
    await expect(repo.store(a, rev, [job()], later)).rejects.toMatchObject({ status: 409 });
    await expect(repo.begin(a, later)).rejects.toMatchObject({ status: 429 });
    expect((await repo.list(a, 0, later)).items).toEqual([]);
  });
  it('bounds storage under concurrent stores, paginates, expires and cascades', async () => {
    const a = await account(), rev = await repo.begin(a, now);
    await getDatabase().insert(discoveredJobs).values(Array.from({ length: MAX_SAVED_JOBS - 1 }, (_, i) => ({ ...job(i + 1), userId: a, discoveredAt: now })));
    const results = await Promise.all([repo.store(a, rev, [job(600)], now), repo.store(a, rev, [job(601)], now)]);
    expect(results.map(r => r.inserted).sort()).toEqual([0, 1]); expect(results.some(r => r.storageFull)).toBe(true);
    expect((await repo.list(a, 0, now)).nextOffset).toBe(50);
    expect((await repo.list(a, 450, now)).nextOffset).toBeNull();
    const expired = new Date(now.getTime() + RETENTION_MS);
    expect((await repo.list(a, 0, expired)).items).toEqual([]);
    await repo.prune(expired); expect(await getDatabase().select().from(discoveredJobs).where(eq(discoveredJobs.userId, a))).toEqual([]);
    await getDatabase().delete(users).where(eq(users.id, a));
    expect(await getDatabase().select().from(discoveryState).where(eq(discoveryState.userId, a))).toEqual([]);
  });
});
