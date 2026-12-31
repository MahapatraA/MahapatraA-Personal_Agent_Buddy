import { actionLabels, extractActions, type EmailAction } from './understanding';
import { senderAddress, type GmailFocus } from './filters';
import type { InboxCursor } from './scan';
import type { Mail } from '../google/client';

export const MAX_DIGEST_PAGES = 5;
export const MAX_DIGEST_MESSAGES = 25;
export const MAX_AGGREGATE_MESSAGES = 250;
export const MAX_DIGEST_HIGHLIGHTS = 10;
export const digestCategories = ['career', 'action', 'security', 'finance', 'updates', 'other'] as const;
export type DigestCategory = typeof digestCategories[number];
export type DigestHighlight = { category: DigestCategory; subject: string; excerpt: string; actionCue: boolean; actions?: EmailAction[]; messageId?: string; sender?:string; showSender?:true };
export type GmailDigest = {
  from: string; to: string; scanned: number; complete: boolean; counts: Record<DigestCategory, number>;
  highlights: DigestHighlight[]; presentationComplete?:boolean; next?: InboxCursor; bindingId?: string; actionCount?: number; matched?: number;
};
export type InboxScan = { items: (Pick<Mail, 'id' | 'subject' | 'snippet'> & {from?:string})[]; complete: boolean; next?: InboxCursor; bindingId?: string };

const normalized = (value: string, max: number) => Array.from(value.replace(/[\s\p{Cc}\p{Cf}]+/gu, ' ').trim()).slice(0, max).join('');
const redact = (value: string, max: number) => normalized(value
  .replace(/(?:https?:\/\/|www\.|mailto:)[^\s]+/gi, '[link omitted]')
  .replace(/\b\d{6,}\b/g, '[number omitted]'), max);

/** Transparent local triage, not a prediction of importance or a model-generated fact. */
export function classifyDigestMessage(mail: InboxScan['items'][number]): DigestHighlight {
  const subject = normalized(mail.subject, 500);
  const snippet = normalized(mail.snippet, 500);
  const text = subject + ' ' + snippet;
  if (/\b(?:otp|one[- ]time (?:code|password|passcode)|verification code|security code|login code|your code|[0-9]+[- ]digit code|sign[- ]in code|password reset|two[- ]factor|2fa|authentication code|recovery code|verification pin|security pin|passcode|temporary password)\b/i.test(text))
    return { category: 'security', subject: 'Security-related email (details hidden)', excerpt: '', actionCue: false };
  const safeSubject = redact(subject, 160) || '(No subject)';
  const excerpt = redact(snippet, 220);
  const actions = extractActions(safeSubject, excerpt);
  const actionCue = actions.length > 0;
  const career = /\b(?:job|jobs|recruiter|recruitment|interview|online assessment|assessment invitation|oa|job application|hiring|offer letter|coding assessment|candidate|career)\b/i.test(text);
  const finance = /\b(?:invoice|payment|transaction|bank statement|receipt|billing|salary)\b/i.test(subject);
  const updates = /\b(?:newsletter|digest|announcement|update|promotion|unsubscribe)\b/i.test(subject);
  const category: DigestCategory = career ? 'career' : actionCue ? 'action' : finance ? 'finance' : updates ? 'updates' : 'other';
  return { category, subject: safeSubject, excerpt, actionCue, ...(actions.length ? { actions } : {}) };
}
const priority = (item: DigestHighlight) => item.actions?.some(a=>a.kind==='interview'||a.kind==='assessment') ? 0 : item.actions?.some(a=>a.kind==='deadline'||/^(?:by|before|due|no later than|deadline|within)/i.test(a.timing??'')) ? 1 : item.category==='career' ? 2 : item.actionCue ? 3 : item.category==='security' ? 4 : item.category==='finance' ? 5 : 6;
export const focusMatches = (item: DigestHighlight, focus: GmailFocus) => {
  const text = item.subject + ' ' + item.excerpt;
  switch (focus) {
    case 'career': return item.category === 'career';
    case 'interview': return item.category !== 'security' && /\binterviews?\b/i.test(text);
    case 'assessment': return item.category !== 'security' && /\b(?:assessments?|coding test|oa)\b/i.test(text);
    case 'offer': return item.category !== 'security' && /\b(?:offer letter|job offer|employment offer)\b/i.test(text);
    case 'action': return item.actionCue;
    case 'reply': return item.actions?.some(action => action.kind === 'reply' || action.kind === 'confirm') === true;
    case 'deadline': return item.actions?.some(action => action.kind === 'deadline' || /^(?:by|before|due|deadline|within)\b/i.test(action.timing ?? '')) === true;
    case 'important': return item.actionCue || ['career', 'security', 'finance'].includes(item.category);
    case 'finance': return item.category !== 'security' && (item.category === 'finance' || /\b(?:invoice|payment|transaction|bank statement|receipt|billing|salary)\b/i.test(text));
  }
};
export function buildDigest(scan: InboxScan, from: Date, to: Date, focus?: GmailFocus, aggregate = false, captureSender = false, showSender = false): GmailDigest {
  const unique = [...new Map(scan.items.map(item => [item.id, item])).values()];
  const limit = aggregate ? MAX_AGGREGATE_MESSAGES : MAX_DIGEST_MESSAGES;
  const classified = unique.slice(0, limit).map(mail => {
    const item=classifyDigestMessage(mail);
    return item.category==='security'?item:{...item,messageId:mail.id,...(captureSender&&mail.from&&senderAddress(mail.from)?{sender:senderAddress(mail.from),...(showSender?{showSender:true as const}:{})}:{})};
  });
  const counts = Object.fromEntries(digestCategories.map(category => [category, 0])) as Record<DigestCategory, number>;
  for (const item of classified) counts[item.category]++;
  const matched = focus ? classified.filter(item => focusMatches(item, focus)) : classified;
  return { from: from.toISOString(), to: to.toISOString(), scanned: classified.length,
    complete: scan.complete && unique.length <= limit, presentationComplete:matched.length<=MAX_DIGEST_HIGHLIGHTS, counts,
    ...(scan.next ? { next: scan.next } : {}), ...(scan.bindingId ? { bindingId: scan.bindingId } : {}),
    actionCount: classified.filter(item => item.actionCue).length, ...(focus ? { matched: matched.length } : {}),
    highlights: matched.sort((a, b) => priority(a) - priority(b)).slice(0, MAX_DIGEST_HIGHLIGHTS) };
}

const formatHighlight = (item: DigestHighlight) => [
  '- ' + (item.actionCue ? 'Possible action: ' : '') + item.subject + (item.showSender&&item.sender?' (From: '+item.sender+')':'') + (item.excerpt ? ' — ' + item.excerpt : ''),
  ...(item.actions?.length ? ['  Possible requests: ' + item.actions.map(action => actionLabels[action.kind]).join('; ') + '.'] : []),
  ...[...new Set((item.actions ?? []).flatMap(action => action.timing ? [action.timing] : []))].map(timing =>
    '  Email mentions “' + timing + '” (verify the date/time).')
].join('\n');

export function formatDigest(digest: GmailDigest,numbered=false): string {
  const groups = digestCategories.filter(category => digest.counts[category] > 0).map(category => category + ': ' + digest.counts[category]).join(', ');
  return [
    'Inbox digest: ' + digest.scanned + ' message' + (digest.scanned === 1 ? '' : 's') + ' reviewed.',
    ...(digest.complete ? [] : ['Partial scan: additional messages may exist or a page was unavailable.']),
    ...(groups ? ['Categories (local keyword estimates): ' + groups + '.'] : []),
    ...(digest.actionCount !== undefined && digest.actionCount > 0 ? [digest.actionCount + ' reviewed messages contain possible action requests.'] : []),
    ...(digest.highlights.length ? ['Highlights (subject and Gmail snippet):', ...digest.highlights.map((h,index)=>numbered?formatHighlight(h).replace(/^- /,(index+1)+'. '):formatHighlight(h))] : [digest.scanned ? 'No matching highlights in this batch.' : 'No messages returned in this batch.']),
    ...(digest.presentationComplete===false||digest.presentationComplete===undefined&&digest.scanned > digest.highlights.length ? ['Showing ' + digest.highlights.length + ' highlights; other reviewed messages are counted above. Presentation is incomplete.'] : []),
    'Check the original emails before acting. No content was sent to an AI provider.'
  ].join('\n');
}

/** A local topic estimate over the bounded scan, not a sender search. */
export function formatCareerDigest(digest: GmailDigest,numbered=false): string {
  const career = digest.highlights.filter(item => item.category === 'career');
  return [
    'Possible career-related emails: ' + digest.counts.career + ' of ' + digest.scanned + ' reviewed (local keyword estimates, not verified recruiter identities or interview status).',
    ...(digest.complete ? [] : ['Partial scan: additional messages may exist or a page was unavailable.']),
    ...career.map((h,index)=>numbered?formatHighlight(h).replace(/^- /,(index+1)+'. '):formatHighlight(h)),
    ...(digest.counts.career > career.length ? ['Some matching highlights were omitted by the digest limit.'] : []),
    'Check the original emails before acting. No email content was sent to an AI provider.'
  ].join('\n');
}


const focusLabels: Record<GmailFocus, string> = {
  career: 'career-related', interview: 'interview-related', assessment: 'assessment-related', offer: 'job offer-related',
  action: 'possibly actionable', reply: 'possibly needing a reply or confirmation', deadline: 'mentioning a possible deadline',
  important: 'potentially important', finance: 'finance-related'
};
export function formatFocusedDigest(digest: GmailDigest, focus: GmailFocus,numbered=false): string {
  if (focus === 'career' && !numbered) return formatCareerDigest(digest);
  const count = digest.matched ?? digest.highlights.filter(item => focusMatches(item, focus)).length;
  return [
    'Messages ' + focusLabels[focus] + ': ' + count + ' of ' + digest.scanned + ' reviewed (local estimates from subjects and snippets).',
    ...(digest.complete ? [] : ['Partial scan: additional messages may exist or a page was unavailable.']),
    ...digest.highlights.filter(item => focusMatches(item, focus)).map((h,index)=>numbered?formatHighlight(h).replace(/^- /,(index+1)+'. '):formatHighlight(h)),
    ...(count > digest.highlights.length ? ['Some matching highlights were omitted by the digest limit.'] : []),
    ...(count === 0 ? ['No matching cues in the reviewed messages; this does not establish that there are none in Gmail.'] : []),
    'Check the original emails before acting. No email content was sent to an AI provider.'
  ].join('\n');
}
