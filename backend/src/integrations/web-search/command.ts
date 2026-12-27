export type WebCommand = { kind: 'web'; query: string | null };

export function publicQuery(raw: string): string | null {
  // Avoid obvious credentials, private mailbox/account requests and contact details.
  // This is not a complete PII detector; users must only send public queries.
  if (raw.length > 350 || /[\p{Cc}\p{Cf}]/u.test(raw)) return null;
  const query = raw.replace(/\s+/g, ' ').trim();
  if (!query || /[\w.+-]+@[\w.-]+\.[a-z]{2,}/i.test(query) ||
      /\b(?:api[-_ ]?key|password|access[-_ ]?token|refresh[-_ ]?token|client[-_ ]?secret|authorization)\s*[:=]\s*\S+/i.test(query) ||
      /\b(?:tvly-|sk-|gsk_|ghp_|github_pat_|AIza)[\w-]{12,}/i.test(query) ||
      /\b(?:my|our)\s+(?:[\p{L}\p{N}-]+\s+){0,5}(?:gmail|emails?|inbox|calendar|contacts?|passwords?|messages|medical records|bank account|resume|cv|applications?)\b/iu.test(query)) return null;
  return query;
}

// User-initiated search only, not generic questions, quoted instructions, model output, or history.
export function classifyWebCommand(message: string): WebCommand | null {
  const text = message.trim().replace(/^(?:hey[ ,]+)?buddy[,: ]+/i, '');
  const prefix = /^(?:(?:can|could|would) you )?(?:please )?(?:search (?:the )?web(?: for)?|search online(?: for)?|web search|browse (?:the )?(?:web|internet)(?: for)?|search (?:the )?internet(?: for)?)(?:[: ]+|$)/i;
  const match = prefix.exec(text);
  if (match) return { kind: 'web', query: publicQuery(text.slice(match[0].length)) };
  const online = /^(?:(?:can|could|would) you )?(?:please )?(?:look up|find|check) (.+?) (?:online|on the web|on the internet)[?!.]?$/i.exec(text);
  if (online) return { kind: 'web', query: publicQuery(online[1]) };
  // These phrases expressly request public lookup/current news even without
  // the magic words "search the web". General knowledge questions stay chat.
  const natural = /^(?:(?:can|could|would|will) you(?: please)?|please) +/i;
  const clean = text.replace(natural, '').replace(/[?!.,]+$/, '').trim();
  const lookup = /^look up (.+)$/i.exec(clean);
  const news = /^(?:(?:what(?:'s| is) (?:the )?|tell me (?:the )?|give me (?:the )?|show me (?:the )?)?(?:latest|current|today'?s) (?:news|updates?) (?:on|about|for) (.+)|(?:what(?:'s| is) (?:the )?|tell me (?:the )?|show me (?:the )?)(?:current|live|latest) (?:cricket |football )?score (?:of|for|in) (.+))$/i.exec(clean);
  const sports = /^(?:who won (?:the )?(.+? match) (?:today|yesterday)|(?:what(?:'s| is) (?:the )?)?(.+? (?:cricket|football) (?:score|result)))(?: today)?$/i.exec(clean);
  if (!lookup && !news && !sports) return null;
  const query = lookup?.[1] ?? clean;
  // Implicit lookup must never forward first-person/private context. The
  // explicit public-search command remains available for intentional queries.
  return { kind: 'web', query: /\b(?:gmail inbox|inbox messages|calendar events|contact list|email contents)\b/i.test(query) || /\b(?:my|our|mine|ours|me)\b/i.test(lookup?.[1] ?? news?.[1] ?? news?.[2] ?? sports?.[1] ?? sports?.[2] ?? '') ? null : publicQuery(query) };
}
