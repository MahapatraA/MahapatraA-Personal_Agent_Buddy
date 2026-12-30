// Strict, local intent recognition; never accept an LLM reply as a call command.
export type ContactCommand = { kind: 'contact'; name: string } | { kind: 'invalid' } | { kind: 'chat' };
export type DialContact = { name: string; number: string };

export function validContactName(name: string): boolean {
  return name.length >= 1 && name.length <= 80 && name.trim() === name &&
    /^[\p{L}\p{N}][\p{L}\p{M}\p{N} .’'_-]*$/u.test(name) &&
    /\p{L}/u.test(name) && !/\s{2,}/.test(name);
}

export function parseContactCommand(input: string, recentName?: string): ContactCommand {
  const match = /^(?:(?:hey\s+)?buddy(?:,\s*|\s+))?(?:(?:can|could|would) you (?:please )?|please )?(?:call|dial|phone|ring|make a call to|find (?:a )?contact|look up (?:a )?contact)(?:\s+(?:contact\s+)?([\s\S]*))?$/iu.exec(input.trim());
  if (!match) return { kind: 'chat' };
  const name = (match[1] ?? '').trim().replace(/\.$/, '');
  if (/^(?:him|her|them|that person|this person|that contact|this contact)$/i.test(name))
    return recentName && validContactName(recentName) ? {kind:'contact',name:recentName} : {kind:'invalid'};
  if (/^(?:(?:the )?(?:first|second|third)(?: one)?|(?:number|option) [123])$/i.test(name)) return { kind: 'invalid' };
  if (!validContactName(name) || /\b(?:and|then) (?:then )?(?:call|dial|send|email|show|check|read|summari[sz]e|search|find|schedule|remind|apply|submit)\b/i.test(name) || /^(?:me|a|an|the)(?:\s|$)/i.test(name)) return { kind: 'invalid' };
  return { kind: 'contact', name };
}

export function isDialNumber(value: unknown): value is string {
  // Reject USSD, pauses, extensions, URI syntax, and malformed international numbers.
  return typeof value === 'string' && value.trim() === value && /^\+?[0-9]{3,15}$/.test(value);
}

// Mirror the native name policy at the trust boundary; never accept a
// name/number merely because it was returned by the Android bridge.
export function contactRank(query: string, name: string): number {
  const key = (s: string) => s.normalize('NFC').trim().toLowerCase();
  if (key(query) === key(name)) return 2;
  const words = (s: string): string[] => key(s).match(/[\p{L}\p{M}\p{N}]+/gu) ?? [];
  const requested = words(query).sort((a,b)=>b.length-a.length), available = words(name);
  if (!requested.length) return 0;
  for (const word of requested) {
    let i = available.indexOf(word);
    if (i < 0 && word.length >= 3) i = available.findIndex(w=>w.startsWith(word));
    if (i < 0) return 0;
    available.splice(i,1);
  }
  return 1;
}
export function validatedContacts(value: unknown, query: string): DialContact[] {
  if (!Array.isArray(value) || value.length > 50) throw Error('Invalid contact results');
  const results: DialContact[] = [];
  const seen = new Set<string>();
  let best = 0;
  for (const item of value) {
    if (!item || typeof item.name !== 'string' || !validContactName(item.name) || !isDialNumber(item.number))
      throw Error('Invalid contact result');
    const rank = contactRank(query,item.name);
    if (!rank) throw Error('Invalid contact result');
    if (rank < best) continue;
    if (rank > best) { best = rank; results.length = 0; seen.clear(); }
    const key = item.name.normalize('NFC').toLowerCase() + ':' + item.number;
    if (seen.has(key)) continue;
    seen.add(key);
    results.push({ name: item.name, number: item.number });
  }
  return results;
}
