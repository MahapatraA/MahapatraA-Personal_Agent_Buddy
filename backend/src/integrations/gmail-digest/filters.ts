/** Only bounded, user-authored filters. No raw Gmail search syntax or account
 * selection. Gmail is queried for candidates; returned headers are checked
 * again locally before any message contributes to the digest. */
export type GmailFocus = 'career' | 'interview' | 'assessment' | 'offer' | 'action' | 'reply' | 'deadline' | 'important' | 'finance';
export type GmailPeriod = 'yesterday' | 'week';
export type GmailFilters = { sender?: string; subject?: string };

export const exactSender = (value: string) => value.length <= 254 &&
  /^[a-z0-9_+.-]{1,64}@[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)+$/i.test(value) &&
  !value.includes('..') && !value.startsWith('.') && !value.includes('.@');
export const subjectPhrase = (value: string) => /^[\p{L}\p{N}][\p{L}\p{N} _-]{0,79}$/u.test(value) && value.trim() === value;

export function validFilters(filters: GmailFilters): boolean {
  return (filters.sender === undefined || exactSender(filters.sender)) &&
    (filters.subject === undefined || subjectPhrase(filters.subject));
}

export function matchesHeaders(mail: { from: string; subject: string }, filters: GmailFilters) {
  if (!validFilters(filters)) return false;
  // Reject malformed/multiple address headers, including display-name matches.
  if (filters.sender) {
    const header = mail.from.trim();
    const angle = /^(?:"[^"\r\n]*"|[^<>,;\r\n"]*)\s*<([^<>]+)>$/.exec(header);
    const address = (angle?.[1] ?? header).trim();
    if (!exactSender(address) || address.toLowerCase() !== filters.sender.toLowerCase()) return false;
  }
  if (filters.subject && !mail.subject.toLowerCase().includes(filters.subject.toLowerCase())) return false;
  return true;
}
