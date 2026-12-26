import { describe, expect, it, vi } from 'vitest';
import { GreenhouseSubmission, submissionConfig, contactSchema } from '../../src/applications/submission';
import { tailorResume } from '../../src/applications/draft';

const job = { provider: 'greenhouse' as const, board: 'example', company: 'Example', key: 'greenhouse:example:123', title: 'Engineer',
  url: 'https://job-boards.greenhouse.io/example/jobs/123', location: 'Remote', observedAt: '2031-01-01T00:00:00.000Z' };
const contact = contactSchema.parse({ firstName: 'A', lastName: 'Tester', email: 'test@example.org' });
const now = new Date(job.observedAt);
const q = (name: string, type = 'input_text', required = true) => ({ label: name, required, fields: [{ name, type }] });
const form = { id: 123, title: job.title, company_name: job.company, internal_job_id: 10, absolute_url: job.url, updated_at: job.observedAt,
  questions: [q('first_name'), q('last_name'), q('email'), { label: 'Resume', required: true, fields: [{ name: 'resume', type: 'input_file' }, { name: 'resume_text', type: 'textarea' }] }, q('cover_letter_text', 'textarea', false)] };
const source = { provider: job.provider, board: job.board, company: job.company };
const config = () => [{ board: job.board, apiKey: 'fixture-key' }];
const response = (body: unknown) => new Response(JSON.stringify(body), { status: 200 });

describe('M27.6 tailored resume and authorized submission', () => {
  it('ranks exact facts without inventing or dropping experience', () => {
    expect(tailorResume('TypeScript\nRedis', 'Volunteer work\nTypeScript Redis API\nDocker deployment')).toBe('- TypeScript Redis API\n- Volunteer work\n- Docker deployment');
  });
  it('requires explicit configured board and safe contact', () => {
    expect(submissionConfig({})).toEqual([]);
    const env = { APPLICATION_SUBMISSION_ENABLED: 'true', APPLICATION_SUBMISSION_BOARDS: JSON.stringify(config()), JOB_DISCOVERY_SOURCES: JSON.stringify([source]) };
    expect(submissionConfig(env)).toEqual(config());
    expect(() => submissionConfig({ ...env, JOB_DISCOVERY_SOURCES: '[]' })).toThrow();
    expect(() => submissionConfig({ ...env, APPLICATION_SUBMISSION_BOARDS: JSON.stringify([{board:'example',apiKey:'a:b'}]) })).toThrow();
    expect(contactSchema.safeParse({ ...contact, email: 'wrong' }).success).toBe(false);
    expect(contactSchema.safeParse({ ...contact, firstName: 'A\nB' }).success).toBe(false);
  });
  it('previews only public metadata, binds exact contact and form, and POSTs only reviewed fields', async () => {
    const fetcher = vi.fn<typeof fetch>().mockImplementation(async (_url, init) => init?.method === 'POST' ? new Response(null, {status:201}) : response(form));
    const adapter = new GreenhouseSubmission(config, () => [source], fetcher);
    const plan = await adapter.prepare(job, contact, '- Verified fact', 'Letter', now);
    expect(plan.payload).toEqual({ first_name:'A',last_name:'Tester',email:'test@example.org',resume_text:'- Verified fact',cover_letter_text:'Letter' });
    expect(fetcher.mock.calls[0]).toEqual(['https://boards-api.greenhouse.io/v1/boards/example/jobs/123?questions=true', expect.objectContaining({method:'GET',redirect:'error',headers:{Accept:'application/json'}})]);
    expect(fetcher.mock.calls[0][1]).not.toHaveProperty('body');
    expect((await adapter.prepare(job, {...contact,email:'other@example.org'}, '- Verified fact','Letter',now)).binding).not.toBe(plan.binding);
    expect(await adapter.send(plan)).toBe(true);
    expect(fetcher.mock.calls[2][1]).toMatchObject({method:'POST',redirect:'error',body:JSON.stringify(plan.payload),headers:{Authorization:'Basic '+Buffer.from('fixture-key:').toString('base64')}});
    expect(fetcher.mock.calls.filter(c => c[1]?.method === 'POST')).toHaveLength(1);
  });
  it.each([
    { title: 'Changed title' }, { company_name:'Other company' }, { absolute_url:'https://evil.invalid/jobs/123' },
    { questions:[...form.questions,q('custom_question')] }, { questions:[...form.questions,q('phone')] },
    { questions: form.questions.slice(0,3) }, { data_compliance:[{type:'consent'}] }, { include_ai_disclaimer:true },
    { application_deadline:'2030-01-01T00:00:00Z' }
  ])('rejects unsupported or stale forms without POST: %j', async patch => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(response({...form,...patch}));
    const adapter = new GreenhouseSubmission(config, () => [source], fetcher);
    await expect(adapter.prepare(job,contact,'Resume','Letter',now)).rejects.toMatchObject({status:409});
    expect(fetcher).toHaveBeenCalledTimes(1);
  });
  it('never retries ambiguous POST and refuses rotated credentials or disabled boards', async () => {
    let boards = config();
    const fetcher = vi.fn<typeof fetch>().mockImplementation(async (_url, init) => {
      if (init?.method === 'POST') throw Error('network failure');
      return response(form);
    });
    const adapter = new GreenhouseSubmission(() => boards, () => [source], fetcher);
    const plan = await adapter.prepare(job, contact, 'Resume', 'Letter', now);
    expect(await adapter.send(plan)).toBe(false);
    expect(fetcher).toHaveBeenCalledTimes(2);
    boards = [{board:'example',apiKey:'rotated-key'}];
    expect(await adapter.send(plan)).toBe(false); expect(fetcher).toHaveBeenCalledTimes(2);
    boards = [];
    expect(adapter.available(job)).toBe(false);
    await expect(adapter.prepare(job, contact, 'Resume', 'Letter', now)).rejects.toMatchObject({status:409});
  });
});
