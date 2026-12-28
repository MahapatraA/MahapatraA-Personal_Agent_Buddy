import type { Mail } from '../google/client';

export const MAX_DIGEST_PAGES = 5;
export const MAX_DIGEST_MESSAGES = 25;
export const MAX_DIGEST_HIGHLIGHTS = 10;
export const digestCategories = ['career', 'action', 'security', 'finance', 'updates', 'other'] as const;
export type DigestCategory = typeof digestCategories[number];
export type DigestHighlight = { category: DigestCategory; subject: string; excerpt: string; actionCue: boolean };
export type GmailDigest = {
  from: string; to: string; scanned: number; complete: boolean; counts: Record<DigestCategory, number>;
  highlights: DigestHighlight[];
};
export type InboxScan = { items: Pick<Mail, 'id' | 'subject' | 'snippet'>[]; complete: boolean };

const normalized = (value: string, max: number) => Array.from(value.replace(/[\s\p{Cc}\p{Cf}]+/gu, ' ').trim()).slice(0, max).join('');
const redact = (value: string, max: number) => normalized(value
  .replace(/https?:\/\/[^\s]+/gi, '[link omitted]')
  .replace(/\b\d{6,}\b/g, '[number omitted]'), max);

/** Transparent local triage, not a prediction of importance or a model-generated fact. */
export function classifyDigestMessage(mail: InboxScan['items'][number]): DigestHighlight {
  const subject = normalized(mail.subject, 500);
  const snippet = normalized(mail.snippet, 500);
  const text = subject + ' ' + snippet;
  if (/\b(?:otp|one[- ]time (?:code|password|passcode)|verification code|security code|login code|your code|[0-9]+[- ]digit code|sign[- ]in code|password reset|two[- ]factor|2fa|authentication code|recovery code)\b/i.test(text))
    return { category: 'security', subject: 'Security-related email (details hidden)', excerpt: '', actionCue: false };
  const actionCue = /\b(?:action required|respond by|reply by|deadline|due by|please confirm|please reply|complete by|assessment invitation|online assessment|interview invitation|rsvp)\b/i.test(text);
  const career = /\b(?:job|jobs|recruiter|recruitment|interview|online assessment|assessment invitation|oa|job application|hiring|offer letter|coding assessment|candidate|career)\b/i.test(text);
  const finance = /\b(?:invoice|payment|transaction|bank statement|receipt|billing|salary)\b/i.test(subject);
  const updates = /\b(?:newsletter|digest|announcement|update|promotion|unsubscribe)\b/i.test(subject);
  const category: DigestCategory = career ? 'career' : actionCue ? 'action' : finance ? 'finance' : updates ? 'updates' : 'other';
  return { category, subject: redact(subject, 160) || '(No subject)', excerpt: redact(snippet, 220), actionCue };
}
const priority = (item: DigestHighlight) => item.actionCue ? 0 : item.category === 'career' ? 1 : item.category === 'security' ? 2 : item.category === 'finance' ? 3 : 4;
export function buildDigest(scan: InboxScan, from: Date, to: Date): GmailDigest {
  const unique = [...new Map(scan.items.map(item => [item.id, item])).values()];
  const classified = unique.slice(0, MAX_DIGEST_MESSAGES).map(classifyDigestMessage);
  const counts = Object.fromEntries(digestCategories.map(category => [category, 0])) as Record<DigestCategory, number>;
  for (const item of classified) counts[item.category]++;
  return { from: from.toISOString(), to: to.toISOString(), scanned: classified.length,
    complete: scan.complete && unique.length <= MAX_DIGEST_MESSAGES, counts,
    highlights: classified.sort((a, b) => priority(a) - priority(b)).slice(0, MAX_DIGEST_HIGHLIGHTS) };
}

export function formatDigest(digest: GmailDigest): string {
  const groups = digestCategories.filter(category => digest.counts[category] > 0).map(category => category + ': ' + digest.counts[category]).join(', ');
  return [
    'Inbox digest: ' + digest.scanned + ' message' + (digest.scanned === 1 ? '' : 's') + ' reviewed.',
    ...(digest.complete ? [] : ['Partial scan: additional messages may exist or a page was unavailable.']),
    ...(groups ? ['Categories (local keyword estimates): ' + groups + '.'] : []),
    ...(digest.highlights.length ? ['Highlights (subject and Gmail snippet):', ...digest.highlights.map(item =>
      '- ' + (item.actionCue ? 'Possible action: ' : '') + item.subject + (item.excerpt ? ' — ' + item.excerpt : ''))] : ['No messages returned in this window.']),
    ...(digest.scanned > digest.highlights.length ? ['Showing ' + digest.highlights.length + ' highlights; other reviewed messages are counted above.'] : []),
    'Check the original emails before acting. No content was sent to an AI provider.'
  ].join('\n');
}

/** A local topic estimate over the bounded scan, not a sender search. */
export function formatCareerDigest(digest: GmailDigest): string {
  const career = digest.highlights.filter(item => item.category === 'career');
  return [
    'Possible career-related emails: ' + digest.counts.career + ' of ' + digest.scanned + ' reviewed (local keyword estimates, not verified recruiter identities or interview status).',
    ...(digest.complete ? [] : ['Partial scan: additional messages may exist or a page was unavailable.']),
    ...career.map(item => '- ' + item.subject + (item.excerpt ? ' — ' + item.excerpt : '')),
    ...(digest.counts.career > career.length ? ['Some matching highlights were omitted by the digest limit.'] : []),
    'Check the original emails before acting. No email content was sent to an AI provider.'
  ].join('\n');
}
