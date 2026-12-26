import type { Posting, Search } from './source';

/** Version is part of recurring-search consent: changed matching must not silently broaden a schedule. */
export const MATCHER_VERSION = 'role-token-v2';
const normal = (value: string) => value.normalize('NFKC').toLowerCase().replace(/[\p{Cc}\p{Cf}]/gu, ' ').trim();
function tokens(value: string, location = false): string[] {
  let s = normal(value);
  if (location) {
    s = s.replace(/\bbangalore\b/g, 'bengaluru').replace(/\bgurgaon\b/g, 'gurugram').replace(/\bcalcutta\b/g, 'kolkata');
  } else {
    s = s.replace(/\b(?:back[ -]end)\b/g, 'backend').replace(/\b(?:front[ -]end)\b/g, 'frontend')
      .replace(/\bfull[ -]stack\b/g, 'fullstack').replace(/\b(?:sde|swe)[ -]?(?:1|i)\b/g, 'software engineer junior')
      .replace(/\b(?:sde|swe)[ -]?(?:2|ii)\b/g, 'software engineer midlevel')
      .replace(/\b(?:sde|swe)[ -]?(?:3|iii)\b/g, 'software engineer senior')
      .replace(/\b(?:sde|swe)\b/g, 'software engineer').replace(/\b(?:developer|developers|engineers)\b/g, 'engineer')
      .replace(/\bentry[ -]level\b|\b(?:fresher|freshers|graduate)\b|\b(?:engineer|analyst) (?:i|1)\b/g, m => /^(?:engineer|analyst)/.test(m) ? m.split(' ')[0] + ' junior' : 'junior')
      .replace(/\b(?:internship|internships|interns)\b/g, 'intern').replace(/\b(?:sr|senior)\.?\b/g, 'senior')
      .replace(/\b(?:jr|associate)\.?\b/g, 'junior');
  }
  return s.match(/[\p{L}\p{N}]+(?:\+\+|#)?|\.net\b/gu) ?? [];
}
const senior = new Set(['senior','staff','principal','lead','director','manager','head','midlevel']);
const junior = new Set(['junior','intern']);
const forbiddenRemote = /\b(?:non[- ]remote|not remote|no remote)\b/i;

export function matchScore(posting: Posting, input: Pick<Search, 'query' | 'location'>): number | null {
  const query = [...new Set(tokens(input.query))], where = [...new Set(tokens(input.location, true))];
  if (!query.length || (input.location.trim() && !where.length)) return null;
  const title = tokens(posting.title), company = tokens(posting.company), loc = new Set(tokens(posting.location, true));
  const role = new Set(title), employer = new Set(company);
  if (where.includes('remote') && forbiddenRemote.test(normal(posting.location))) return null;
  if (!where.every(word => loc.has(word))) return null;
  if (query.some(word => junior.has(word)) && title.some(word => senior.has(word))) return null;
  // Explicit seniority must appear in the title, not just the company name.
  if (!query.every(word => (role.has(word) || (!junior.has(word) && !senior.has(word) && employer.has(word))))) return null;
  const exactTitle = title.join(' ') === tokens(input.query).join(' ');
  const phrase = (' ' + title.join(' ') + ' ').includes(' ' + tokens(input.query).join(' ') + ' ');
  const roleMatches = query.filter(word => role.has(word)).length;
  return roleMatches * 10 + (exactTitle ? 30 : phrase ? 15 : 0) + (where.length && tokens(posting.location, true).join(' ') === tokens(input.location, true).join(' ') ? 5 : 0);
}
export function rankPostings(items: Posting[], query: Pick<Search, 'query' | 'location'>) {
  const unique = new Map<string, { posting: Posting; score: number }>();
  for (const posting of items) {
    const score = matchScore(posting, query);
    if (score === null) continue;
    const previous = unique.get(posting.key);
    if (!previous || posting.observedAt > previous.posting.observedAt) unique.set(posting.key, { posting, score });
  }
  return [...unique.values()].sort((a, b) => b.score - a.score || b.posting.observedAt.getTime() - a.posting.observedAt.getTime() || a.posting.key.localeCompare(b.posting.key)).map(x => x.posting);
}
