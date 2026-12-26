import express from 'express';
import request from 'supertest';
import { randomUUID } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import { compareRequirements, tailorResume, createDraftSchema, draftCoverNote, reviewToken, tokenHash, tokenMatches, validJobSnapshot } from '../../src/applications/draft';
import { ApplicationRepository } from '../../src/applications/repository';
import { createApplicationsRouter } from '../../src/routes/applications.routes';
import { errorHandler } from '../../src/middleware/error.middleware';
import { signAccessToken } from '../../src/utils/jwt';

const job = { key: 'greenhouse:example:123', provider: 'greenhouse' as const, board: 'example', company: 'Example',
  title: 'Backend Engineer', location: 'Remote', url: 'https://job-boards.greenhouse.io/example/jobs/123', observedAt: '2031-01-01T00:00:00.000Z' };
const input = { jobKey: job.key, requirements: 'TypeScript\nKubernetes', facts: 'Built a TypeScript API', consent: true as const };
const id = randomUUID(), revision = randomUUID(), user = randomUUID(), now = new Date(job.observedAt);
const draft = { id, revision, job, requirements: input.requirements, facts: input.facts, coverNote: draftCoverNote(job, input.facts), status: 'draft' as const,
  tailoredResume: tailorResume(input.requirements, input.facts), submissionAvailable: false, comparison: compareRequirements(input.requirements, input.facts), createdAt: now, updatedAt: now, approvedAt: null, submittedAt: null };

describe('application preparation', () => {
  it('uses only user facts and distinguishes lexical overlap from unverified requirements', () => {
    expect(draft.comparison).toEqual([{ requirement: 'TypeScript', evidence: 'Built a TypeScript API', status: 'possible_overlap' }, { requirement: 'Kubernetes', evidence: null, status: 'review_needed' }]);
    expect(draft.coverNote).toContain(input.facts); expect(draft.coverNote).not.toContain('Kubernetes');
    expect(draft.coverNote).toContain(job.title); expect(draft.coverNote).toContain(job.company);
    expect(compareRequirements('5 years of experience', 'One year of experience')[0].status).toBe('review_needed');
  });
  it('requires explicit consent and bounded clean inputs and rejects extra data', () => {
    expect(createDraftSchema.safeParse(input).success).toBe(true);
    for (const value of [{ ...input, consent: false }, { ...input, userId: user }, { ...input, url: job.url }, { ...input, facts: 'x'.repeat(2501) },
      { ...input, facts: 'x\u0000' }, { ...input, requirements: Array(21).fill('requirement').join('\n') }]) expect(createDraftSchema.safeParse(value).success).toBe(false);
  });
  it('revalidates authoritative saved job identifiers and exact official URL', () => {
    expect(validJobSnapshot(job)).toEqual(job);
    for (const value of [{ ...job, url: 'https://evil.invalid/example/jobs/123' }, { ...job, url: job.url + '?q=1' },
      { ...job, key: 'greenhouse:other:123' }, { ...job, key: 'greenhouse:example:456' }, { ...job, url: 'http://job-boards.greenhouse.io/example/jobs/123' }]) expect(validJobSnapshot(value)).toBeNull();
  });
  it('uses random opaque proof and stores only its digest', () => {
    const token = reviewToken();
    expect(token).toMatch(/^[A-Za-z0-9_-]{43}$/); expect(reviewToken()).not.toBe(token);
    expect(tokenMatches(tokenHash(token), token)).toBe(true);
    expect(tokenMatches(tokenHash(token), reviewToken())).toBe(false);
    expect(tokenMatches('bad', token)).toBe(false); expect(tokenMatches(null, token)).toBe(false);
  });
  it('requires separate submission approval and rejects external URL or missing prior-submission confirmation', async () => {
    const repo = new ApplicationRepository();
    const contact = { firstName: 'A', lastName: 'Tester', email: 'test@example.org', phone: '' };
    const preview = vi.spyOn(repo, 'submissionReview').mockResolvedValue({ draft, token: reviewToken(), expiresAt: now,
      payload: { first_name: 'A', last_name: 'Tester', email: contact.email, resume_text: draft.tailoredResume } });
    const submit = vi.spyOn(repo, 'submit').mockResolvedValue({ ...draft, status: 'submission_accepted' });
    const app = express(); app.use(express.json()); app.use('/applications', createApplicationsRouter(repo)); app.use(errorHandler);
    const auth = 'Bearer ' + signAccessToken(user, randomUUID());
    const base = '/applications/' + id;
    const r = await request(app).post(base + '/submission-review').set('Authorization', auth).send({ revision, contact, consent: true });
    expect(r.status).toBe(200);
    expect(preview).toHaveBeenCalledExactlyOnceWith(user,id,revision,contact);
    const body = { revision, contact, token: r.body.token, consent: true, notPreviouslySubmitted: true };
    expect((await request(app).post(base + '/submit').set('Authorization',auth).send({...body,notPreviouslySubmitted:false})).status).toBe(400);
    expect((await request(app).post(base + '/submit').set('Authorization',auth).send({...body,url:job.url})).status).toBe(400);
    expect(submit).not.toHaveBeenCalled();
    expect((await request(app).post(base + '/submit').set('Authorization',auth).send(body)).status).toBe(200);
    expect(submit).toHaveBeenCalledExactlyOnceWith(user,id,revision,body.token,contact);
  });
  it('authenticates routes, requires confirmation, rejects caller supplied URL and account identity', async () => {
    const repo = new ApplicationRepository();
    const create = vi.spyOn(repo, 'create').mockResolvedValue(draft);
    const review = vi.spyOn(repo, 'review').mockResolvedValue({ draft, token: reviewToken(), expiresAt: now });
    const approve = vi.spyOn(repo, 'approve').mockResolvedValue({ draft: { ...draft, status: 'handoff_approved' }, url: job.url });
    const submit = vi.spyOn(repo, 'submitted').mockResolvedValue({ ...draft, status: 'submitted_reported' });
    const app = express(); app.use(express.json()); app.use('/applications', createApplicationsRouter(repo)); app.use(errorHandler);
    const auth = 'Bearer ' + signAccessToken(user, randomUUID());
    expect((await request(app).post('/applications').send(input)).status).toBe(401);
    expect((await request(app).post('/applications').set('Authorization', auth).send({ ...input, consent: false })).status).toBe(400);
    expect((await request(app).post('/applications').set('Authorization', auth).send({ ...input, userId: randomUUID() })).status).toBe(400);
    const created = await request(app).post('/applications').set('Authorization', auth).send(input);
    expect(created.status).toBe(201); expect(created.headers['cache-control']).toBe('no-store'); expect(create).toHaveBeenCalledExactlyOnceWith(user, input);
    const r = await request(app).post('/applications/' + id + '/review').set('Authorization', auth).send({ revision });
    expect(r.status).toBe(200); expect(review).toHaveBeenCalledExactlyOnceWith(user, id, revision);
    const consent = { revision, token: r.body.token, consent: true };
    expect((await request(app).post('/applications/' + id + '/approve').set('Authorization', auth).send({ ...consent, url: job.url })).status).toBe(400);
    expect((await request(app).post('/applications/' + id + '/approve').set('Authorization', auth).send({ ...consent, consent: false })).status).toBe(400);
    expect((await request(app).post('/applications/' + id + '/approve').set('Authorization', auth).send(consent)).status).toBe(200);
    expect(approve).toHaveBeenCalledExactlyOnceWith(user, id, revision, consent.token);
    expect((await request(app).post('/applications/' + id + '/submitted').set('Authorization', auth).send({ revision, consent: false })).status).toBe(400);
    expect(submit).not.toHaveBeenCalled();
  });
});
