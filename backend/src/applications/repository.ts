import { randomUUID } from 'node:crypto';
import { and, count, desc, eq, gt, lte } from 'drizzle-orm';
import { getDatabase, type Transaction, type Database } from '../db/client';
import { discoveredJobs, jobApplications, users } from '../db/schema';
import { RETENTION_MS as DISCOVERY_RETENTION } from '../discovery/repository';
import { HttpError } from '../errors/http-error';
import { compareRequirements, draftCoverNote, reviewToken, tokenHash, tokenMatches, validJobSnapshot, type CreateDraft, type EditDraft } from './draft';

export const MAX_APPLICATIONS = 40;
export const APPLICATION_RETENTION = 30 * 86400000;
const REVIEW_TTL = 10 * 60000;
type Row = typeof jobApplications.$inferSelect;
function reviewBinding(row: Row) {
  const job = row.job;
  return JSON.stringify([row.userId, row.id, row.revision, job.key, job.provider, job.board, job.company, job.title, job.location,
    job.url, job.observedAt, row.requirements, row.facts, row.coverNote]);
}
const missing = () => new HttpError(404, 'Application draft not found or expired.');
const conflict = () => new HttpError(409, 'Application changed or review expired. Review the latest draft.');
function view(row: Row) {
  const { id, job, requirements, facts, coverNote, revision, status, approvedAt, submittedAt, createdAt, updatedAt } = row;
  return { id, job, requirements, facts, coverNote, revision, status, approvedAt, submittedAt, createdAt, updatedAt,
    comparison: compareRequirements(requirements, facts) };
}
async function lock(tx: Transaction, userId: string) {
  const [user] = await tx.select({ id: users.id }).from(users).where(eq(users.id, userId)).for('update');
  if (!user) throw new HttpError(401, 'Authentication required.');
}
const cutoff = (now: Date) => new Date(now.getTime() - APPLICATION_RETENTION);
async function current(tx: Transaction, userId: string, id: string, now: Date) {
  const [row] = await tx.select().from(jobApplications).where(and(eq(jobApplications.userId, userId), eq(jobApplications.id, id), gt(jobApplications.updatedAt, cutoff(now)))).for('update');
  if (!row) throw missing();
  return row;
}
function ensureEditable(row: Row, revision: string) {
  if (row.revision !== revision || row.status === 'submitted_reported') throw conflict();
}
export class ApplicationRepository {
  constructor(private database: () => Database = getDatabase, private now = () => new Date()) {}
  async create(userId: string, input: CreateDraft) {
    return this.database().transaction(async tx => {
      await lock(tx, userId);
      const now = this.now();
      await tx.delete(jobApplications).where(and(eq(jobApplications.userId, userId), lte(jobApplications.updatedAt, cutoff(now))));
      const [existing] = await tx.select().from(jobApplications).where(and(eq(jobApplications.userId, userId), eq(jobApplications.jobKey, input.jobKey)));
      if (existing) {
        if (existing.requirements !== input.requirements || existing.facts !== input.facts) throw conflict();
        return view(existing);
      }
      const [posting] = await tx.select().from(discoveredJobs).where(and(eq(discoveredJobs.userId, userId), eq(discoveredJobs.key, input.jobKey), gt(discoveredJobs.observedAt, new Date(now.getTime() - DISCOVERY_RETENTION)))).for('update');
      if (!posting) throw new HttpError(404, 'Save a job from discovery first.');
      const { provider, board, key, company, title, location, url, observedAt } = posting;
      const job = validJobSnapshot({ provider, board, key, company, title, location, url, observedAt: observedAt.toISOString() });
      if (!job) throw new HttpError(409, 'Job link is no longer valid.');
      const [total] = await tx.select({ n: count() }).from(jobApplications).where(eq(jobApplications.userId, userId));
      if (total.n >= MAX_APPLICATIONS) throw new HttpError(409, 'Application draft limit reached. Delete a draft first.');
      const [row] = await tx.insert(jobApplications).values({ userId, jobKey: job.key, job, requirements: input.requirements, facts: input.facts,
        coverNote: draftCoverNote(job, input.facts), createdAt: now, updatedAt: now }).returning();
      return view(row);
    });
  }
  async list(userId: string) {
    const rows = await this.database().select().from(jobApplications).where(and(eq(jobApplications.userId, userId), gt(jobApplications.updatedAt, cutoff(this.now()))))
      .orderBy(desc(jobApplications.updatedAt), desc(jobApplications.id)).limit(MAX_APPLICATIONS);
    return rows.map(view);
  }
  async edit(userId: string, id: string, input: EditDraft) {
    return this.database().transaction(async tx => {
      await lock(tx, userId);
      const now = this.now(), row = await current(tx, userId, id, now); ensureEditable(row, input.revision);
      const [updated] = await tx.update(jobApplications).set({ requirements: input.requirements, facts: input.facts, coverNote: input.coverNote,
        revision: randomUUID(), status: 'draft', approvedAt: null, reviewHash: null, reviewExpiresAt: null, updatedAt: now }).where(eq(jobApplications.id, id)).returning();
      return view(updated);
    });
  }
  async review(userId: string, id: string, revision: string) {
    return this.database().transaction(async tx => {
      await lock(tx, userId);
      const now = this.now(), row = await current(tx, userId, id, now); ensureEditable(row, revision);
      if (!validJobSnapshot(row.job)) throw conflict();
      const token = reviewToken(), expiresAt = new Date(now.getTime() + REVIEW_TTL);
      // Only the current exact revision may be approved. New review or edit invalidates the previous token.
      await tx.update(jobApplications).set({ reviewHash: tokenHash(token, reviewBinding(row)), reviewExpiresAt: expiresAt }).where(eq(jobApplications.id, id));
      return { draft: view(row), token, expiresAt };
    });
  }
  async approve(userId: string, id: string, revision: string, token: string) {
    return this.database().transaction(async tx => {
      await lock(tx, userId);
      const now = this.now(), row = await current(tx, userId, id, now); ensureEditable(row, revision);
      if (!row.reviewExpiresAt || row.reviewExpiresAt <= now || !tokenMatches(row.reviewHash, token, reviewBinding(row))) throw conflict();
      const job = validJobSnapshot(row.job); if (!job) throw conflict();
      const [updated] = await tx.update(jobApplications).set({ status: 'handoff_approved', revision: randomUUID(), approvedAt: now,
        reviewHash: null, reviewExpiresAt: null, updatedAt: now }).where(eq(jobApplications.id, id)).returning();
      // This authorizes a local browser handoff only. It never fills or submits a form.
      return { draft: view(updated), url: job.url };
    });
  }
  async submitted(userId: string, id: string, revision: string) {
    return this.database().transaction(async tx => {
      await lock(tx, userId);
      const now = this.now(), row = await current(tx, userId, id, now);
      if (row.status !== 'handoff_approved' || row.revision !== revision) throw conflict();
      const [updated] = await tx.update(jobApplications).set({ status: 'submitted_reported', revision: randomUUID(), submittedAt: now,
        reviewHash: null, reviewExpiresAt: null, updatedAt: now }).where(eq(jobApplications.id, id)).returning();
      return view(updated);
    });
  }
  async remove(userId: string, id?: string) {
    await this.database().transaction(async tx => {
      await lock(tx, userId);
      const removed = await tx.delete(jobApplications).where(and(eq(jobApplications.userId, userId), id ? eq(jobApplications.id, id) : undefined)).returning({ id: jobApplications.id });
      if (id && !removed.length) throw missing();
    });
  }
  async prune(now: Date) {
    await this.database().update(jobApplications).set({ reviewHash: null, reviewExpiresAt: null }).where(lte(jobApplications.reviewExpiresAt, now));
    await this.database().delete(jobApplications).where(lte(jobApplications.updatedAt, cutoff(now)));
  }
}
