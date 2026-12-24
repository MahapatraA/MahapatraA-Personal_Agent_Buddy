import { randomUUID } from 'node:crypto';
import { eq, inArray } from 'drizzle-orm';
import { afterAll, afterEach, describe, expect, it } from 'vitest';
import { closeDatabase, getDatabase } from '../../src/db/client';
import { emailAnalysisRequests, users } from '../../src/db/schema';
import { DatabaseAnalysisPreviewStore, cleanupEmailAnalysisRequests } from '../../src/integrations/email-intelligence/repository';

const ids: string[] = [];
async function account() {
  const id = randomUUID(); ids.push(id);
  await getDatabase().insert(users).values({ id, email: id + '@example.org', passwordHash: 'test' });
  return id;
}
describe('email intelligence consent persistence', () => {
  afterEach(async () => { if (ids.length) await getDatabase().delete(users).where(inArray(users.id, ids.splice(0))); });
  afterAll(closeDatabase);
  it('atomically consumes only the owning user’s matching live preview', async () => {
    const userId = await account(), other = await account(), store = new DatabaseAnalysisPreviewStore();
    const now = new Date(), id = randomUUID();
    const record = { id, userId, fingerprint: 'a'.repeat(64), destination: 'https://model.example', model: 'test', expiresAt: new Date(now.getTime() + 60000) };
    await store.create(record);
    expect(await store.pending(other, id, now)).toBeNull();
    expect(await store.consume(other, id, record.fingerprint, now)).toBe(false);
    expect(await store.consume(userId, id, 'wrong', now)).toBe(false);
    expect(await store.pending(userId, id, now)).toMatchObject(record);
    const calls = await Promise.all([store.consume(userId, id, record.fingerprint, now), store.consume(userId, id, record.fingerprint, now)]);
    expect(calls.sort()).toEqual([false, true]);
    expect(await store.pending(userId, id, now)).toBeNull();
    const [stored] = await getDatabase().select().from(emailAnalysisRequests).where(eq(emailAnalysisRequests.id, id));
    expect(stored.consentedAt).toEqual(now);
  });
  it('purges expired unapproved previews and 30-day-old consent records, retaining recent consent', async () => {
    const userId = await account(), store = new DatabaseAnalysisPreviewStore(), now = new Date();
    const base = { userId, fingerprint: 'b'.repeat(64), destination: 'https://model.example', model: 'test' };
    const expired = randomUUID(), old = randomUUID(), recent = randomUUID();
    const past = new Date(now.getTime() - 31 * 86400000), then = new Date(past.getTime() + 10000);
    await store.create({ ...base, id: expired, expiresAt: past });
    await store.create({ ...base, id: old, expiresAt: then });
    expect(await store.consume(userId, old, base.fingerprint, past)).toBe(true);
    await store.create({ ...base, id: recent, expiresAt: new Date(now.getTime() + 10000) });
    expect(await store.consume(userId, recent, base.fingerprint, now)).toBe(true);
    await cleanupEmailAnalysisRequests(getDatabase(), now);
    const records = await getDatabase().select().from(emailAnalysisRequests).where(eq(emailAnalysisRequests.userId, userId));
    expect(records.map(r => r.id)).toEqual([recent]);
  });
});
