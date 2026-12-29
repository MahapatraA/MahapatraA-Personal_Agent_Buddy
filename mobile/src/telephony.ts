// Strict, local intent recognition; never accept an LLM reply as a call command.
export type ContactCommand = { kind: 'contact'; name: string } | { kind: 'invalid' } | { kind: 'chat' };
export type DialContact = { name: string; number: string };

export function validContactName(name: string): boolean {
  return name.length >= 1 && name.length <= 80 && name.trim() === name &&
    /^[\p{L}\p{N}][\p{L}\p{M}\p{N} .’'_-]*$/u.test(name) &&
    /\p{L}/u.test(name) && !/\s{2,}/.test(name);
}

export function parseContactCommand(input: string): ContactCommand {
  const match = /^(?:(?:hey\s+)?buddy(?:,\s*|\s+))?(?:(?:can|could|would) you (?:please )?|please )?(?:call|dial|make a call to)(?:\s+(?:contact\s+)?([\s\S]*))?$/iu.exec(input.trim());
  if (!match) return { kind: 'chat' };
  const name = (match[1] ?? '').trim().replace(/\.$/, '');
  if (!validContactName(name) || /\b(?:and|then) (?:then )?(?:call|dial|send|email|show|check|read|summari[sz]e|search|find|schedule|remind|apply|submit)\b/i.test(name) || /^(?:me|a|an|the)(?:\s|$)/i.test(name)) return { kind: 'invalid' };
  return { kind: 'contact', name };
}

export function isDialNumber(value: unknown): value is string {
  // Reject USSD, pauses, extensions, URI syntax, and malformed international numbers.
  return typeof value === 'string' && value.trim() === value && /^\+?[0-9]{3,15}$/.test(value);
}

export function validatedContacts(value: unknown, query: string): DialContact[] {
  if (!Array.isArray(value) || value.length > 50) throw Error('Invalid contact results');
  const results: DialContact[] = [];
  const seen = new Set<string>();
  for (const item of value) {
    if (!item || typeof item.name !== 'string' || item.name.trim() !== item.name || item.name.normalize('NFC').toLowerCase() !== query.normalize('NFC').toLowerCase() || !isDialNumber(item.number))
      throw Error('Invalid contact result');
    if (seen.has(item.number)) continue;
    seen.add(item.number);
    results.push({ name: item.name, number: item.number });
  }
  return results;
}
