import { z } from 'zod';
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { officialJobUrl, sourceSchema, type Posting } from '../discovery/source';

const plain = (max: number) => z.string().trim().min(1).max(max).refine(text => !/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(text));
const lines = (value: string) => value.split(/\r\n|\r|\n/).map(line => line.trim()).filter(Boolean);
const factLines = plain(2500).refine(value => lines(value).length <= 20);
const keySchema = z.string().max(150).regex(/^(greenhouse|lever):[a-z0-9][a-z0-9_-]{0,63}:[a-zA-Z0-9-]{1,64}$/);
export const createDraftSchema = z.strictObject({ jobKey: keySchema, requirements: factLines, facts: factLines, consent: z.literal(true) });
export const editDraftSchema = z.strictObject({ revision: z.uuid(), requirements: factLines, facts: factLines, coverNote: plain(4000), consent: z.literal(true) });
export const reviewSchema = z.strictObject({ revision: z.uuid() });
export const approveSchema = z.strictObject({ revision: z.uuid(), token: z.string().regex(/^[A-Za-z0-9_-]{43}$/), consent: z.literal(true) });
export const submittedSchema = z.strictObject({ revision: z.uuid(), consent: z.literal(true) });
export type CreateDraft = z.infer<typeof createDraftSchema>;
export type EditDraft = z.infer<typeof editDraftSchema>;
export type JobSnapshot = Omit<Posting, 'observedAt'> & { observedAt: string };
const snapshotSchema = sourceSchema.extend({ key: keySchema, title: plain(300), location: z.string().max(300), url: z.string().max(2048), observedAt: z.iso.datetime({ offset: true }) });
export function validJobSnapshot(value: unknown): JobSnapshot | null {
  const p = snapshotSchema.safeParse(value);
  if (!p.success) return null;
  const { provider, board, key, url } = p.data, [kind, slug, id] = key.split(':');
  if (provider !== kind || board !== slug || !(provider === 'greenhouse' ? /^[1-9]\d{0,15}$/.test(id) && Number.isSafeInteger(Number(id)) : z.uuid().safeParse(id).success)) return null;
  if (officialJobUrl(p.data, id, url) !== url) return null;
  return p.data;
}
const tokens = (value: string) => new Set(value.normalize('NFKC').toLowerCase().match(/[\p{L}\p{N}][\p{L}\p{N}+#.\-]*/gu)?.filter(w => w.length > 1 && !['the','of','and','to','in','with','for','is','are','or','on','be','at','a','an','you','your','we','our','experience','required','requirements','years'].includes(w)) ?? []);
export function compareRequirements(requirements: string, facts: string) {
  const examples = lines(facts).slice(0, 20);
  return lines(requirements).slice(0, 20).map(requirement => {
    const keywords = tokens(requirement);
    const overlap = examples.map(evidence => ({ evidence, hits: [...tokens(evidence)].filter(t => keywords.has(t)).length })).sort((a, b) => b.hits - a.hits)[0];
    return { requirement, evidence: overlap && overlap.hits > 0 ? overlap.evidence : null, status: overlap && overlap.hits > 0 ? 'possible_overlap' as const : 'review_needed' as const };
  });
}
export function tailorResume(requirements: string, facts: string) {
  const requested = lines(requirements).slice(0, 20).map(tokens);
  const ranked = lines(facts).slice(0, 20).map((fact, index) => {
    const evidence = tokens(fact);
    const score = requested.reduce((sum, req) => sum + [...evidence].filter(term => req.has(term)).length, 0);
    return { fact, index, score };
  }).sort((a, b) => b.score - a.score || a.index - b.index);
  // Preserve every verified fact verbatim (apart from surrounding whitespace). No inferred claims.
  return ranked.map(x => '- ' + x.fact).join('\n');
}
export function draftCoverNote(job: JobSnapshot, facts: string, requirements?: string) {
  return ['Dear hiring team,', '', 'I am interested in the ' + job.title + ' role at ' + job.company + '.', '',
    'Relevant experience and skills:', ...(requirements ? tailorResume(requirements, facts).split('\n') : lines(facts).map(line => '- ' + line)), '', 'I would welcome the opportunity to discuss how my experience relates to this role.', '', 'Thank you for your consideration.'].join('\n');
}
export function reviewToken() { return randomBytes(32).toString('base64url'); }
export function tokenHash(token: string, binding = '') { return createHash('sha256').update(JSON.stringify(['buddy-application-review-v1', token, binding])).digest('hex'); }
export function tokenMatches(stored: string | null, token: string, binding = '') {
  return !!stored && /^[a-f0-9]{64}$/.test(stored) && timingSafeEqual(Buffer.from(stored, 'hex'), Buffer.from(tokenHash(token, binding), 'hex'));
}
