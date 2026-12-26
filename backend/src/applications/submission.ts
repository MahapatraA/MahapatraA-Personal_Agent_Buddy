import { createHash } from 'node:crypto';
import { z } from 'zod';
import { HttpError } from '../errors/http-error';
import { discoveryConfig, officialJobUrl } from '../discovery/source';
import { validJobSnapshot, type JobSnapshot } from './draft';

const name = z.string().trim().min(1).max(100).refine(s => !/[\p{Cc}\p{Cf}]/u.test(s));
export const contactSchema = z.strictObject({ firstName: name, lastName: name, email: z.email().max(254),
  phone: z.string().trim().max(40).regex(/^[+0-9 ()-]*$/).default('') });
export type Contact = z.infer<typeof contactSchema>;
const boardSchema = z.strictObject({ board: z.string().regex(/^[a-z0-9][a-z0-9_-]{0,63}$/).refine(s => s !== 'internal'),
  apiKey: z.string().min(1).max(512).regex(/^[\x21-\x39\x3b-\x7e]+$/) });
export function submissionConfig(env: NodeJS.ProcessEnv = process.env) {
  if (env.APPLICATION_SUBMISSION_ENABLED !== 'true') return [];
  try {
    const boards = z.array(boardSchema).max(5).parse(JSON.parse(env.APPLICATION_SUBMISSION_BOARDS ?? '[]'));
    const allowed = discoveryConfig(env);
    if (new Set(boards.map(b => b.board)).size !== boards.length || boards.some(b => !allowed.some(s => s.provider === 'greenhouse' && s.board === b.board))) throw Error();
    return boards;
  } catch { throw new HttpError(503, 'Application submission configuration is invalid.'); }
}
const unavailable = () => new HttpError(409, 'Automatic submission is unavailable for this job. Use the official browser handoff.');
const sha = (v: unknown) => createHash('sha256').update(JSON.stringify(v)).digest('hex');
const field = z.object({ name: z.string().min(1).max(80), type: z.string().min(1).max(80) });
const question = z.object({ label: z.string().max(300), required: z.boolean(), fields: z.array(field).min(1).max(10) });
const formSchema = z.object({
  id: z.number().int().positive(), title: z.string().min(1).max(300), company_name: z.string().min(1).max(100), internal_job_id: z.number().int().positive(),
  absolute_url: z.string().max(2048), questions: z.array(question).min(1).max(30), updated_at: z.iso.datetime({ offset: true }),
  application_deadline: z.iso.datetime({ offset: true }).nullish(), location_questions: z.array(z.unknown()).optional(), compliance: z.array(z.unknown()).optional(),
  data_compliance: z.array(z.unknown()).optional(), demographic_questions: z.unknown().optional(), include_ai_disclaimer: z.boolean().optional(),
  ai_disclaimer: z.string().nullish(), ai_opt_out_request_url: z.string().nullish()
});
const supportedTypes: Record<string, string> = {
  first_name: 'input_text', last_name: 'input_text', email: 'input_text', phone: 'input_text',
  resume_text: 'textarea', resume: 'input_file', cover_letter_text: 'textarea', cover_letter: 'input_file'
};
export type SubmissionPayload = { first_name: string; last_name: string; email: string; resume_text: string; phone?: string; cover_letter_text?: string };
export type SubmissionPlan = { payload: SubmissionPayload; binding: string; job: JobSnapshot; credentialHash: string };
function destination(job: JobSnapshot) {
  const valid = validJobSnapshot(job);
  if (!valid || valid.provider !== 'greenhouse' || valid.board === 'internal') throw unavailable();
  return 'https://boards-api.greenhouse.io/v1/boards/' + valid.board + '/jobs/' + valid.key.split(':')[2];
}
async function boundedJson(response: Response) {
  if (!response.ok || !response.body || Number(response.headers.get('content-length')) > 1024 * 1024) {
    await response.body?.cancel().catch(() => undefined); throw unavailable();
  }
  const reader = response.body.getReader(), chunks: Uint8Array[] = []; let size = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read(); if (done) break;
      size += value.byteLength; if (size > 1024 * 1024) throw unavailable(); chunks.push(value);
    }
    return JSON.parse(Buffer.concat(chunks).toString('utf8')) as unknown;
  } finally { await reader.cancel().catch(() => undefined); reader.releaseLock(); }
}
export class GreenhouseSubmission {
  constructor(private config = submissionConfig, private sources = discoveryConfig, private fetcher: typeof fetch = fetch) {}
  private credential(job: JobSnapshot) {
    destination(job);
    const key = this.config().find(b => b.board === job.board)?.apiKey;
    if (!key || !this.sources().some(s => s.provider === 'greenhouse' && s.board === job.board && s.company === job.company)) throw unavailable();
    return key;
  }
  available(job: JobSnapshot) { try { this.credential(job); return true; } catch { return false; } }
  /** Public metadata only; no contact, credentials, resume or other private data sent here. */
  async prepare(job: JobSnapshot, contact: Contact, resume: string, cover: string, now: Date): Promise<SubmissionPlan> {
    const key = this.credential(job);
    try {
      const raw = await boundedJson(await this.fetcher(destination(job) + '?questions=true', { method: 'GET', redirect: 'error',
        headers: { Accept: 'application/json' }, signal: AbortSignal.timeout(8000) }));
      const p = formSchema.safeParse(raw);
      if (!p.success) throw unavailable();
      const form = p.data, id = job.key.split(':')[2];
      // Fail closed on changed posting, unknown or consent/demographic/location questions.
      if (String(form.id) !== id || form.title !== job.title || form.company_name !== job.company ||
          officialJobUrl(job, id, form.absolute_url) !== job.url || (form.application_deadline && Date.parse(form.application_deadline) <= +now) ||
          form.location_questions?.length || form.compliance?.length || form.data_compliance?.length ||
          form.demographic_questions != null || form.include_ai_disclaimer || form.ai_disclaimer || form.ai_opt_out_request_url) throw unavailable();
      const fields = form.questions.flatMap(q => q.fields);
      const allowed = new Set(fields.map(f => f.name));
      if (allowed.size !== fields.length || fields.some(f => !Object.hasOwn(supportedTypes, f.name) || supportedTypes[f.name] !== f.type) ||
          !['first_name','last_name','email','resume_text'].every(f => allowed.has(f))) throw unavailable();
      const payload: SubmissionPayload = { first_name: contact.firstName, last_name: contact.lastName, email: contact.email, resume_text: resume };
      if (contact.phone && allowed.has('phone')) payload.phone = contact.phone;
      if (allowed.has('cover_letter_text')) payload.cover_letter_text = cover;
      if (form.questions.some(q => q.required && !q.fields.some(f => !!payload[f.name as keyof SubmissionPayload]))) throw unavailable();
      const credentialHash = sha(key);
      // Bind exact payload, posting metadata and credential generation. No key sent to client.
      const binding = sha(['greenhouse-submission-v1', job.key, job.url, form, payload, credentialHash]);
      return { job, payload, binding, credentialHash };
    } catch { throw unavailable(); }
  }
  /** Only called after durable claim + exact review approval. Never retry. */
  async send(plan: SubmissionPlan) {
    try {
      const key = this.credential(plan.job);
      if (sha(key) !== plan.credentialHash) return false;
      const response = await this.fetcher(destination(plan.job), { method: 'POST', redirect: 'error', signal: AbortSignal.timeout(10000),
        headers: { Authorization: 'Basic ' + Buffer.from(key + ':').toString('base64'), 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify(plan.payload) });
      const accepted = response.status === 200 || response.status === 201 || response.status === 202;
      await response.body?.cancel().catch(() => undefined);
      return accepted;
    } catch { return false; }
  }
}
