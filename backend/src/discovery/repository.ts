import { and, desc, eq, gt, lte, sql } from 'drizzle-orm';
import { randomUUID } from 'node:crypto';
import { getDatabase, type Database, type Transaction } from '../db/client';
import { discoveredJobs, discoveryState, users } from '../db/schema';
import { HttpError } from '../errors/http-error';
import type { Posting } from './source';

export const MAX_SAVED_JOBS = 500;
export const RETENTION_MS = 30 * 86400000;
const fields = { key: discoveredJobs.key, provider: discoveredJobs.provider, board: discoveredJobs.board, company: discoveredJobs.company,
  title: discoveredJobs.title, location: discoveredJobs.location, url: discoveredJobs.url, observedAt: discoveredJobs.observedAt, discoveredAt: discoveredJobs.discoveredAt };
async function lock(tx: Transaction, userId: string) {
  const [user] = await tx.select({ id: users.id }).from(users).where(eq(users.id, userId)).for('update');
  if (!user) throw new HttpError(401, 'Authentication required.');
}
export class DiscoveryRepository {
  constructor(private database: () => Database = getDatabase) {}
  async begin(userId: string, now: Date) {
    return this.database().transaction(async tx => {
      await lock(tx, userId);
      const [state] = await tx.select().from(discoveryState).where(eq(discoveryState.userId, userId));
      if (state?.lastSearchAt && now.getTime() - state.lastSearchAt.getTime() < 30000) throw new HttpError(429, 'Wait 30 seconds between job searches.');
      const revision = randomUUID();
      await tx.insert(discoveryState).values({ userId, revision, lastSearchAt: now }).onConflictDoUpdate({ target: discoveryState.userId, set: { revision, lastSearchAt: now } });
      return revision;
    });
  }
  async active(userId: string, revision: string) {
    const [found] = await this.database().select({ id: discoveryState.userId }).from(discoveryState).where(and(eq(discoveryState.userId, userId), eq(discoveryState.revision, revision)));
    return !!found;
  }
  async store(userId: string, revision: string, postings: Posting[], now: Date) {
    return this.database().transaction(async tx => {
      await lock(tx, userId);
      const [state] = await tx.select().from(discoveryState).where(eq(discoveryState.userId, userId));
      if (state?.revision !== revision) throw new HttpError(409, 'Search expired or history was cleared. Search again.');
      await tx.delete(discoveredJobs).where(and(eq(discoveredJobs.userId, userId), lte(discoveredJobs.observedAt, new Date(now.getTime() - RETENTION_MS))));
      const existing = new Set((await tx.select({ key: discoveredJobs.key }).from(discoveredJobs).where(eq(discoveredJobs.userId, userId))).map(row => row.key));
      const unique = [...new Map(postings.map(p => [p.key, p])).values()];
      let inserted = 0, storageFull = false;
      const accepted = unique.filter(p => {
        if (existing.has(p.key)) return true;
        if (existing.size + inserted >= MAX_SAVED_JOBS) { storageFull = true; return false; }
        inserted++; return true;
      });
      if (accepted.length) await tx.insert(discoveredJobs).values(accepted.map(p => ({ ...p, userId, discoveredAt: now })))
        .onConflictDoUpdate({ target: [discoveredJobs.userId, discoveredJobs.key], set: {
          company: sql`excluded.company`, title: sql`excluded.title`, location: sql`excluded.location`, url: sql`excluded.url`, observedAt: sql`excluded.observed_at`
        }, setWhere: sql`excluded.observed_at >= ${discoveredJobs.observedAt}` });
      return { inserted, storageFull };
    });
  }
  async list(userId: string, offset = 0, now = new Date()) {
    const rows = await this.database().select(fields).from(discoveredJobs).where(and(eq(discoveredJobs.userId, userId), gt(discoveredJobs.observedAt, new Date(now.getTime() - RETENTION_MS))))
      .orderBy(desc(discoveredJobs.observedAt), discoveredJobs.key).limit(51).offset(offset);
    return { items: rows.slice(0, 50), nextOffset: rows.length > 50 ? offset + 50 : null };
  }
  async clear(userId: string) {
    await this.database().transaction(async tx => {
      await lock(tx, userId);
      const revision = randomUUID();
      await tx.insert(discoveryState).values({ userId, revision }).onConflictDoUpdate({ target: discoveryState.userId, set: { revision } });
      await tx.delete(discoveredJobs).where(eq(discoveredJobs.userId, userId));
    });
  }
  async prune(now: Date) { await this.database().delete(discoveredJobs).where(lte(discoveredJobs.observedAt, new Date(now.getTime() - RETENTION_MS))); }
}
