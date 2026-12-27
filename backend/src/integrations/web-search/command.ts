export type WebCommand = { kind: 'web'; query: string | null };

export function publicQuery(raw: string): string | null {
  // Avoid obvious credentials, private mailbox/account requests and contact details.
  // This is not a complete PII detector; users must only send public queries.
  if (raw.length > 350 || /[\p{Cc}\p{Cf}]/u.test(raw)) return null;
  const query = raw.replace(/\s+/g, ' ').trim();
  if (!query || /[\w.+-]+@[\w.-]+\.[a-z]{2,}/i.test(query) ||
      /\b(?:api[-_ ]?key|password|access[-_ ]?token|refresh[-_ ]?token|client[-_ ]?secret|authorization)\s*[:=]\s*\S+/i.test(query) ||
      /\b(?:tvly-|sk-|gsk_|ghp_|github_pat_|AIza)[\w-]{12,}/i.test(query) ||
      /\b(?:my|our)\s+(?:gmail|emails?|inbox|calendar|contacts?|passwords?|private messages|medical records|bank account)\b/i.test(query)) return null;
  return query;
}

// User-initiated search only, not generic questions, quoted instructions, model output, or history.
export function classifyWebCommand(message: string): WebCommand | null {
  const text = message.trim().replace(/^(?:hey[ ,]+)?buddy[,: ]+/i, '');
  const prefix = /^(?:(?:can|could|would) you )?(?:please )?(?:search (?:the )?web(?: for)?|search online(?: for)?|web search|browse (?:the )?(?:web|internet)(?: for)?|search (?:the )?internet(?: for)?)(?:[: ]+|$)/i;
  const match = prefix.exec(text);
  if (match) return { kind: 'web', query: publicQuery(text.slice(match[0].length)) };
  const online = /^(?:(?:can|could|would) you )?(?:please )?(?:look up|find|check) (.+?) (?:online|on the web|on the internet)[?!.]?$/i.exec(text);
  return online ? { kind: 'web', query: publicQuery(online[1]) } : null;
}
