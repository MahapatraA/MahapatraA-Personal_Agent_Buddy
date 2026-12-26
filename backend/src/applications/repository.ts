import { randomUUID } from 'node:crypto';
import { and, count, desc, eq, gt, lte } from 'drizzle-orm';
import { getDatabase, type Transaction, type Database } from '../db/client';
import { discoveredJobs, jobApplications, applicationDispatches, users } from '../db/schema';
import { RETENTION_MS as DISCOVERY_RETENTION } from '../discovery/repository';
import { HttpError } from '../errors/http-error';
import { compareRequirements, draftCoverNote, tailorResume, reviewToken, tokenHash, tokenMatches, validJobSnapshot, type CreateDraft, type EditDraft } from './draft';

import { GreenhouseSubmission, type Contact } from './submission';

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
function view(row: Row, submitter?: GreenhouseSubmission) {
  const { id, job, requirements, facts, coverNote, revision, status, approvedAt, submittedAt, createdAt, updatedAt } = row;
  return { id, job, requirements, facts, coverNote, revision, status, approvedAt, submittedAt, createdAt, updatedAt,
    comparison: compareRequirements(requirements, facts), tailoredResume: tailorResume(requirements, facts),
    submissionAvailable: status === 'draft' && !!submitter?.available(job) };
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
  if (row.revision !== revision || !['draft', 'handoff_approved'].includes(row.status)) throw conflict();
}
export class ApplicationRepository {
  constructor(private database: () => Database = getDatabase, private now = () => new Date(), private submitter = new GreenhouseSubmission()) {}
  async create(userId: string, input: CreateDraft) {
    return this.database().transaction(async tx => {
      await lock(tx, userId);
      const now = this.now();
      await tx.delete(jobApplications).where(and(eq(jobApplications.userId, userId), lte(jobApplications.updatedAt, cutoff(now))));
      const [existing] = await tx.select().from(jobApplications).where(and(eq(jobApplications.userId, userId), eq(jobApplications.jobKey, input.jobKey)));
      if (existing) {
        if (existing.requirements !== input.requirements || existing.facts !== input.facts) throw conflict();
        return view(existing, this.submitter);
      }
      const [posting] = await tx.select().from(discoveredJobs).where(and(eq(discoveredJobs.userId, userId), eq(discoveredJobs.key, input.jobKey), gt(discoveredJobs.observedAt, new Date(now.getTime() - DISCOVERY_RETENTION)))).for('update');
      if (!posting) throw new HttpError(404, 'Save a job from discovery first.');
      const { provider, board, key, company, title, location, url, observedAt } = posting;
      const job = validJobSnapshot({ provider, board, key, company, title, location, url, observedAt: observedAt.toISOString() });
      if (!job) throw new HttpError(409, 'Job link is no longer valid.');
      const [total] = await tx.select({ n: count() }).from(jobApplications).where(eq(jobApplications.userId, userId));
      if (total.n >= MAX_APPLICATIONS) throw new HttpError(409, 'Application draft limit reached. Delete a draft first.');
      const [row] = await tx.insert(jobApplications).values({ userId, jobKey: job.key, job, requirements: input.requirements, facts: input.facts,
        coverNote: draftCoverNote(job, input.facts, input.requirements), createdAt: now, updatedAt: now }).returning();
      return view(row, this.submitter);
    });
  }
  async list(userId: string) {
    const rows = await this.database().select().from(jobApplications).where(and(eq(jobApplications.userId, userId), gt(jobApplications.updatedAt, cutoff(this.now()))))
      .orderBy(desc(jobApplications.updatedAt), desc(jobApplications.id)).limit(MAX_APPLICATIONS);
    return rows.map(row => view(row, this.submitter));
  }
  async edit(userId: string, id: string, input: EditDraft) {
    return this.database().transaction(async tx => {
      await lock(tx, userId);
      const now = this.now(), row = await current(tx, userId, id, now); ensureEditable(row, input.revision);
      const [updated] = await tx.update(jobApplications).set({ requirements: input.requirements, facts: input.facts, coverNote: input.coverNote,
        revision: randomUUID(), status: 'draft', approvedAt: null, reviewHash: null, reviewExpiresAt: null, updatedAt: now }).where(eq(jobApplications.id, id)).returning();
      return view(updated, this.submitter);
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
      return { draft: view(row, this.submitter), token, expiresAt };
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
      return { draft: view(updated, this.submitter), url: job.url };
    });
  }
  private async checkDispatch(tx: Transaction, userId: string, jobKey: string, now: Date) {
    await tx.delete(applicationDispatches).where(and(eq(applicationDispatches.userId, userId), lte(applicationDispatches.claimedAt, cutoff(now))));
    const [existing] = await tx.select({ status: applicationDispatches.status }).from(applicationDispatches)
      .where(and(eq(applicationDispatches.userId, userId), eq(applicationDispatches.jobKey, jobKey)));
    if (existing) throw new HttpError(409, 'A submission was already attempted for this job. Check with the employer before proceeding.');
    const [daily] = await tx.select({ n: count() }).from(applicationDispatches).where(and(eq(applicationDispatches.userId, userId),
      gt(applicationDispatches.claimedAt, new Date(now.getTime() - 86400000))));
    if (daily.n >= 5) throw new HttpError(429, 'Daily application submission limit reached.');
  }
  async submissionReview(userId: string, id: string, revision: string, contact: Contact) {
    return this.database().transaction(async tx => {
      await lock(tx, userId);
      const row = await current(tx, userId, id, this.now());
      if (row.status !== 'draft' || row.revision !== revision) throw conflict();
      await this.checkDispatch(tx, userId, row.jobKey, this.now());
      const plan = await this.submitter.prepare(row.job, contact, tailorResume(row.requirements, row.facts), row.coverNote, this.now());
      const token = reviewToken(), expiresAt = new Date(this.now().getTime() + REVIEW_TTL);
      // Separate mode binding protects browser review from being used for external submission.
      await tx.update(jobApplications).set({ reviewHash: tokenHash(token, JSON.stringify(['api-submit-v1', reviewBinding(row), plan.binding])), reviewExpiresAt: expiresAt })
        .where(eq(jobApplications.id, id));
      return { draft: view(row, this.submitter), token, expiresAt, payload: plan.payload };
    });
  }
  async submit(userId: string, id: string, revision: string, token: string, contact: Contact) {
    const claim = await this.database().transaction(async tx => {
      await lock(tx, userId);
      const row = await current(tx, userId, id, this.now());
      // Repeated requests cannot dispatch again, including after accepted/unknown provider outcome.
      if (['submission_unknown', 'submission_accepted'].includes(row.status)) return { draft: view(row, this.submitter), plan: null };
      if (row.status !== 'draft' || row.revision !== revision || !row.reviewExpiresAt || row.reviewExpiresAt <= this.now()) throw conflict();
      await this.checkDispatch(tx, userId, row.jobKey, this.now());
      // Fetch current form again; changed metadata or contact invalidates the original exact review.
      const plan = await this.submitter.prepare(row.job, contact, tailorResume(row.requirements, row.facts), row.coverNote, this.now());
      const now = this.now();
      if (row.reviewExpiresAt <= now || !tokenMatches(row.reviewHash, token, JSON.stringify(['api-submit-v1', reviewBinding(row), plan.binding]))) throw conflict();
      const [dispatch] = await tx.insert(applicationDispatches).values({ userId, jobKey: row.jobKey, claimedAt: now })
        .onConflictDoNothing().returning();
      if (!dispatch) throw conflict();
      const [claimed] = await tx.update(jobApplications).set({ status: 'submission_unknown', revision: randomUUID(),
        approvedAt: now, reviewHash: null, reviewExpiresAt: null, updatedAt: now }).where(eq(jobApplications.id, id)).returning();
      return { draft: view(claimed, this.submitter), plan };
    });
    if (!claim.plan) return claim.draft;
    const plan = claim.plan;
    // The irreversible claim commits before the POST. A crash, timeout, or ambiguous response
    // remains unknown; no request, worker, or recreated draft automatically repeats the send.
    try {
      return await this.database().transaction(async tx => {
        await lock(tx, userId);
        const row = await current(tx, userId, id, this.now());
        if (row.status !== 'submission_unknown' || row.revision !== claim.draft.revision) return claim.draft;
        if (!await this.submitter.send(plan)) return claim.draft;
        const now = this.now();
        await tx.update(applicationDispatches).set({ status: 'accepted' })
          .where(and(eq(applicationDispatches.userId, userId), eq(applicationDispatches.jobKey, row.jobKey)));
        const [updated] = await tx.update(jobApplications).set({ status: 'submission_accepted', submittedAt: now, updatedAt: now,
          revision: randomUUID() }).where(eq(jobApplications.id, id)).returning();
        return view(updated, this.submitter);
      });
    } catch { return claim.draft; }
  }
  async submitted(userId: string, id: string, revision: string) {
    return this.database().transaction(async tx => {
      await lock(tx, userId);
      const now = this.now(), row = await current(tx, userId, id, now);
      if (row.status !== 'handoff_approved' || row.revision !== revision) throw conflict();
      const [updated] = await tx.update(jobApplications).set({ status: 'submitted_reported', revision: randomUUID(), submittedAt: now,
        reviewHash: null, reviewExpiresAt: null, updatedAt: now }).where(eq(jobApplications.id, id)).returning();
      return view(updated, this.submitter);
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
    await this.database().delete(applicationDispatches).where(lte(applicationDispatches.claimedAt, cutoff(now)));
  }
}
