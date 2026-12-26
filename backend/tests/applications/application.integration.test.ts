import { randomUUID } from 'node:crypto';
import { eq, inArray } from 'drizzle-orm';
import { afterAll, afterEach, describe, expect, it, vi } from 'vitest';
import { closeDatabase, getDatabase } from '../../src/db/client';
import { discoveredJobs, jobApplications, applicationDispatches, users } from '../../src/db/schema';
import { ApplicationRepository, APPLICATION_RETENTION, MAX_APPLICATIONS } from '../../src/applications/repository';
import { GreenhouseSubmission } from '../../src/applications/submission';
import { reviewToken } from '../../src/applications/draft';

const ids: string[] = [], now = new Date('2031-01-01T00:00:00Z');
let clock = now; const repo = new ApplicationRepository(getDatabase, () => clock);
const posting = (i = 1) => ({ provider: 'greenhouse' as const, board: 'example', company: 'Example', key: 'greenhouse:example:' + i, title: 'Engineer', location: 'Remote', url: 'https://job-boards.greenhouse.io/example/jobs/' + i, observedAt: now, discoveredAt: now });
const input = { jobKey: posting().key, requirements: 'TypeScript\nKubernetes', facts: 'Built a TypeScript API', consent: true as const };
async function account() {
  const id = randomUUID(); ids.push(id);
  await getDatabase().insert(users).values({ id, email: id + '@example.org', passwordHash: 'test' }); return id;
}
async function save(userId: string, i = 1) { await getDatabase().insert(discoveredJobs).values({ ...posting(i), userId }); }
async function create(userId: string) { await save(userId); return repo.create(userId, input); }
describe('M17 persistent application assistant', () => {
  afterEach(async () => { clock = now; if (ids.length) await getDatabase().delete(users).where(inArray(users.id, ids.splice(0))); });
  afterAll(closeDatabase);
  it('creates only from a recent owner-saved posting, deduplicates concurrent retries, and isolates all operations', async () => {
    const a = await account(), b = await account(); await save(a);
    await expect(repo.create(b, input)).rejects.toMatchObject({ status: 404 });
    const [first, second] = await Promise.all([repo.create(a, input), repo.create(a, input)]);
    expect(first.id).toBe(second.id);
    expect(first).not.toHaveProperty('userId'); expect(first).not.toHaveProperty('reviewHash');
    expect(await repo.list(b)).toEqual([]);
    await expect(repo.create(a, { ...input, facts: 'different' })).rejects.toMatchObject({ status: 409 });
    await expect(repo.edit(b, first.id, { ...input, revision: first.revision, coverNote: first.coverNote })).rejects.toMatchObject({ status: 404 });
    await expect(repo.review(b, first.id, first.revision)).rejects.toMatchObject({ status: 404 });
    await expect(repo.approve(b, first.id, first.revision, reviewToken())).rejects.toMatchObject({ status: 404 });
    await expect(repo.submitted(b, first.id, first.revision)).rejects.toMatchObject({ status: 404 });
    await expect(repo.remove(b, first.id)).rejects.toMatchObject({ status: 404 });
    await repo.remove(b); expect(await repo.list(a)).toHaveLength(1);
  });
  it('rejects unreviewed, incorrect, expired, replaced, and stale-edit proofs', async () => {
    const user = await account(), draft = await create(user);
    await expect(repo.approve(user, draft.id, draft.revision, reviewToken())).rejects.toMatchObject({ status: 409 });
    await expect(repo.submitted(user, draft.id, draft.revision)).rejects.toMatchObject({ status: 409 });
    const first = await repo.review(user, draft.id, draft.revision);
    const next = await repo.review(user, draft.id, draft.revision);
    await expect(repo.approve(user, draft.id, draft.revision, first.token)).rejects.toMatchObject({ status: 409 });
    clock = new Date(now.getTime() + 600000);
    await expect(repo.approve(user, draft.id, draft.revision, next.token)).rejects.toMatchObject({ status: 409 });
    const latest = await repo.review(user, draft.id, draft.revision);
    const edited = await repo.edit(user, draft.id, { revision: draft.revision, requirements: input.requirements, facts: input.facts, coverNote: 'Reviewed note', consent: true });
    await expect(repo.approve(user, draft.id, draft.revision, latest.token)).rejects.toMatchObject({ status: 409 });
    await expect(repo.approve(user, draft.id, edited.revision, latest.token)).rejects.toMatchObject({ status: 409 });
    expect(edited.status).toBe('draft');
  });
  it('binds the token to exact saved contents, even if a stored field changes without revision', async () => {
    const user = await account(), draft = await create(user);
    const preview = await repo.review(user, draft.id, draft.revision);
    await getDatabase().update(jobApplications).set({ coverNote: 'Different note' }).where(eq(jobApplications.id, draft.id));
    await expect(repo.approve(user, draft.id, draft.revision, preview.token)).rejects.toMatchObject({ status: 409 });
  });
  it('consumes approval once under concurrency and never marks submission automatically', async () => {
    const user = await account(), draft = await create(user);
    const proof = await repo.review(user, draft.id, draft.revision);
    const stored = (await getDatabase().select().from(jobApplications).where(eq(jobApplications.id, draft.id)))[0];
    expect(stored.reviewHash).not.toBe(proof.token); expect(stored.reviewHash).toMatch(/^[a-f0-9]{64}$/);
    const results = await Promise.allSettled([repo.approve(user, draft.id, draft.revision, proof.token), repo.approve(user, draft.id, draft.revision, proof.token)]);
    const ok = results.filter(r => r.status === 'fulfilled') as PromiseFulfilledResult<Awaited<ReturnType<typeof repo.approve>>>[];
    expect(ok).toHaveLength(1);
    expect(ok[0].value).toMatchObject({ url: posting().url, draft: { status: 'handoff_approved', submittedAt: null } });
    const approved = ok[0].value.draft;
    await expect(repo.submitted(user, draft.id, draft.revision)).rejects.toMatchObject({ status: 409 });
    const submitted = await repo.submitted(user, draft.id, approved.revision);
    expect(submitted.status).toBe('submitted_reported'); expect(submitted.submittedAt).toEqual(now);
    await expect(repo.review(user, draft.id, submitted.revision)).rejects.toMatchObject({ status: 409 });
    await expect(repo.edit(user, draft.id, { revision: submitted.revision, requirements: input.requirements, facts: input.facts, coverNote: 'edit', consent: true })).rejects.toMatchObject({ status: 409 });
  });
  it('invalidation, independent discovery history and bounded retention/cascade', async () => {
    const user = await account(), draft = await create(user);
    const preview = await repo.review(user, draft.id, draft.revision);
    await getDatabase().delete(discoveredJobs).where(eq(discoveredJobs.userId, user));
    expect(await repo.list(user)).toHaveLength(1);
    await repo.remove(user, draft.id);
    await expect(repo.approve(user, draft.id, draft.revision, preview.token)).rejects.toMatchObject({ status: 404 });
    await save(user); const again = await repo.create(user, input);
    clock = new Date(now.getTime() + APPLICATION_RETENTION);
    expect(await repo.list(user)).toEqual([]);
    await expect(repo.review(user, again.id, again.revision)).rejects.toMatchObject({ status: 404 });
    await repo.prune(clock);
    expect(await getDatabase().select().from(jobApplications).where(eq(jobApplications.userId, user))).toEqual([]);
    clock = now; await repo.create(user, input);
    await getDatabase().delete(users).where(eq(users.id, user));
    expect(await getDatabase().select().from(jobApplications).where(eq(jobApplications.userId, user))).toEqual([]);
  });
  it.each([true, false])('claims exactly once, binds contact and mode, retains duplicate guard (accepted=%s)', async accepted => {
    const user = await account(), other = await account(), draft = await create(user);
    const adapter = new GreenhouseSubmission();
    vi.spyOn(adapter, 'available').mockReturnValue(true);
    vi.spyOn(adapter, 'prepare').mockImplementation(async (job, contact, resume) => ({
      job, payload: { first_name: contact.firstName, last_name: contact.lastName, email: contact.email, resume_text: resume },
      binding: JSON.stringify([job, contact, resume]), credentialHash: 'fixture'
    }));
    const send = vi.spyOn(adapter, 'send').mockResolvedValue(accepted);
    const guarded = new ApplicationRepository(getDatabase, () => clock, adapter);
    const contact = { firstName: 'A', lastName: 'Tester', email: 'test@example.org', phone: '' };
    const manual = await guarded.review(user, draft.id, draft.revision);
    await expect(guarded.submit(user, draft.id, draft.revision, manual.token, contact)).rejects.toMatchObject({ status:409 });
    await expect(guarded.submissionReview(other, draft.id, draft.revision, contact)).rejects.toMatchObject({ status:404 });
    const proof = await guarded.submissionReview(user, draft.id, draft.revision, contact);
    expect(send).not.toHaveBeenCalled();
    await expect(guarded.submit(user, draft.id, draft.revision, proof.token, {...contact,email:'wrong@example.org'})).rejects.toMatchObject({status:409});
    await Promise.all([guarded.submit(user, draft.id, draft.revision, proof.token, contact), guarded.submit(user, draft.id, draft.revision, proof.token, contact)]);
    expect(send).toHaveBeenCalledTimes(1);
    expect((await guarded.list(user))[0].status).toBe(accepted ? 'submission_accepted' : 'submission_unknown');
    const ledger = await getDatabase().select().from(applicationDispatches).where(eq(applicationDispatches.userId,user));
    expect(ledger).toEqual([{userId:user,jobKey:draft.job.key,claimedAt:now,status:accepted?'accepted':'unknown'}]);
    await guarded.remove(user, draft.id);
    const again = await guarded.create(user,input);
    await expect(guarded.submissionReview(user,again.id,again.revision,contact)).rejects.toMatchObject({status:409});
    expect(send).toHaveBeenCalledTimes(1);
  });
  it('enforces per-user cap under concurrent creation', async () => {
    const user = await account(); const first = await create(user);
    await getDatabase().insert(jobApplications).values(Array.from({ length: MAX_APPLICATIONS - 2 }, (_, i) => {
      const p = posting(i + 10); const { discoveredAt, observedAt, ...job } = p;
      return { userId: user, jobKey: p.key, job: { ...job, observedAt: observedAt.toISOString() }, requirements: first.requirements, facts: first.facts,
        coverNote: first.coverNote, createdAt: discoveredAt, updatedAt: now };
    }));
    await save(user, 100); await save(user, 101);
    const results = await Promise.allSettled([repo.create(user, { ...input, jobKey: posting(100).key }), repo.create(user, { ...input, jobKey: posting(101).key })]);
    expect(results.filter(r => r.status === 'fulfilled')).toHaveLength(1);
    expect(await repo.list(user)).toHaveLength(MAX_APPLICATIONS);
  });
});
