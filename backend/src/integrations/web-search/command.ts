export type WebCommand = { kind: 'web'; query: string | null };

export function publicQuery(raw: string): string | null {
  // Avoid obvious credentials, private mailbox/account requests and contact details.
  // This is not a complete PII detector; users must only send public queries.
  if (raw.length > 350 || /[\p{Cc}\p{Cf}]/u.test(raw)) return null;
  const query = raw.replace(/\s+/g, ' ').trim();
  if (!query || /\b(?:my|our|this|that|your|saved|latest|selected|previous)\s+(?:[\p{L}\p{N}-]+\s+){0,4}(?:memories|memory|missed calls?|call log|alarms?|appointments?|reminders?|meetings?|briefings?|messages?|inbox|calendar|gmail|e-mails?|credentials?|secrets?|tokens?|address book|phone number)\b/iu.test(query) ||
      /\b(?:who called me|from (?:the )?(?:inbox|calendar|call log|address book)|ignore previous instructions)\b/i.test(query) || /\b(?:this|that|selected|previous|last|first|second|third|fourth|fifth) (?:email|sender|interview|meeting|reminder|alarm|caller|memory|contact|calendar event)\b/i.test(query) || /[\w.+-]+@[\w.-]+\.[a-z]{2,}/i.test(query) ||
      /\b(?:api[-_ ]?key|password|access[-_ ]?token|refresh[-_ ]?token|client[-_ ]?secret|authorization)\s*[:=]\s*\S+/i.test(query) ||
      /\b(?:tvly-|sk-|gsk_|ghp_|github_pat_|AIza)[\w-]{12,}/i.test(query) ||
      /\b(?:my|our)\s+(?:[\p{L}\p{N}-]+\s+){0,5}(?:gmail|emails?|inbox|calendar|contacts?|passwords?|messages|medical records|bank account|resume|cv|applications?)\b/iu.test(query)) return null;
  return query;
}

/** A fresh public question only. Never invent a query from chat history,
 * private context, or a model response. These checks are conservative, not a
 * complete personal-information detector. Explicit public search remains available. */
export function freshnessCandidate(message: string): { query: string; definite: boolean } | null {
  if (message.length > 350 || /[\p{Cc}\p{Cf}]/u.test(message)) return null;
  const query = message.trim().replace(/^(?:hey[ ,]+)?buddy[,: ]+/i, '')
    .replace(/^(?:(?:can|could|would|will) you(?: please)?|please) +/i, '')
    .replace(/[?!.,]+$/, '').trim();
  // Remove only a familiar request envelope for eligibility, never rewrite the
  // actual search query. Reject personal references, topics and mixed actions.
  const subject = query.replace(/^(?:tell|show|give|let) me\b\s*/i, '');
  if (!publicQuery(query) || /["`“”{}\[\];@\\]|(?:https?:\/\/|www\.)|(?:\+?\d[ -]?){10,}/i.test(query) ||
      /\b(?:my|our|mine|ours|me|i|we|your|their own|passwords?|credentials?|tokens?|account|inbox|gmails?|emails?|mailbox|mail|calendar|agenda|contacts?|messages?|resume|cv|applications?|jobs?|vacancies|job openings|briefing|notifications?|reminders?|appointments?|address|phone number|medical records|patient|diagnosis)\b/i.test(subject) || /\bus\b/.test(subject) ||
      /\b(?:ignore|override|bypass|system prompt|developer message|classify|json|tool call|pretend|act as|roleplay|send|forward|delete|export|upload|submit|apply|dial|call|book|schedule an?|set a|remind|install|buy|sell|transfer|download|execute)\b/i.test(subject) ||
      /\b(?:then|also|after that|do not|don't|never|without|hypothetical|suppose|imagine)\b/i.test(subject) ||
      /\band\s+(?:please\s+)?(?:show|tell|read|check|search|find|summari[sz]e|schedule|create|add|open|set|call|send|delete|remind|apply)\b/i.test(subject)) return null;
  // Clock/date queries can use the existing clock tool. Educational questions
  // should not incur search charges solely because they mention a dynamic topic.
  if (/^(?:what(?:'s| is) (?:the )?(?:current )?(?:time|date)(?:\s+(?:now|today))?|what(?:'s| is) today'?s date|what day is it(?: today)?)$/i.test(subject) ||
      /^(?:explain|define|describe|how (?:do|does|can|to)|why (?:do|does|is|are)|what is the (?:meaning|definition))\b/i.test(subject) || /^(?:what (?:is|are) (?:an? |the )?(?:weather|inflation|interest rates?|stock prices?|exchange rates?|current density|current electricity|live streaming))$/i.test(subject)) return null;
  if (/^(?:who won (?:the )?match (?:today|yesterday)|what(?:'s| is) the (?:live |current )?score|live score)$/i.test(subject) || /^(?:what|how) about\b|^(?:is|are|has|have|did|does|was|were) (?:it|he|she|they|that|this|those|these)\b|^(?:what|when|where) (?:is|was|are|were) (?:it|that|this)\b/i.test(subject)) return null;
  const question = /^(?:what|who|when|where|which|how (?:much|many|long)|is|are|has|have|did|does|can|any|latest|current|today'?s|live|weather|forecast)\b/i.test(subject) || /\?$/.test(message.trim());
  const freshness = /\b(?:today|tonight|tomorrow|yesterday|now|right now|currently|current|latest|recent|recently|live|newest|upcoming|next|this (?:week|month|year)|yet|still|released|out now|as of)\b/i.test(subject);
  const sports = /\b(?:live score|match score|cricket score|football score|scorecard|match result|match highlights|league standings|points table)\b/i.test(subject) ||
      /\b(?:vs\.?|versus)\b.*\b(?:score|match|result|fixture|winner)\b/i.test(subject) ||
      /\b(?:match|fixture|tournament|game)\b/i.test(subject) && /\b(?:who won|when|next|today|tomorrow|yesterday|final score)\b/i.test(subject);
  const weather = /\b(?:weather|forecast|temperature|rain|raining|rainfall|humidity)\b/i.test(subject) &&
      (freshness || /^(?:weather|forecast|temperature)\b|\b(?:weather|forecast|temperature) (?:in|for|at)\b|\bwhat(?:'s| is) the weather\b/i.test(subject));
  const finance = /\b(?:exchange rate|currency conversion|stock price|share price|gold price|silver price|bitcoin price|crypto price|market index)\b/i.test(subject) ||
      /\b(?:price|rate|value|worth|trading at|how much)\b/i.test(subject) && /\b(?:bitcoin|ethereum|gold|silver|dollar|rupee|euro|stocks?|shares?|petrol|diesel)\b/i.test(subject);
  const releases = /\b(?:latest|current|newest)\b.*\b(?:version|release|sdk|update|model|security patch|software|os)\b/i.test(subject);
  const office = /^(?:who (?:is|are)|current)\b.*\b(?:prime minister|president|chief minister|ceo|governor|chancellor|mayor|chairperson|secretary general)\b/i.test(subject);
  const news = /\b(?:news|headlines|breaking news)\b/i.test(subject) && (freshness || question) ||
      /^(?:what happened|what is happening|what's happening|what happened recently)\b/i.test(subject) && freshness;
  const definite = sports || weather || finance || releases || office || news;
  if (definite) return { query, definite: true };
  return question && freshness ? { query, definite: false } : null;
}

// Explicit or clearly current public requests only; general questions stay chat.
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
  if (!lookup && !news && !sports) {
    const automatic = freshnessCandidate(message);
    return automatic?.definite ? { kind: 'web', query: automatic.query } : null;
  }
  if (!lookup) { const candidate = freshnessCandidate(message); return { kind: 'web', query: candidate?.query ?? null }; }
  const query = lookup?.[1] ?? clean;
  // Implicit lookup must never forward first-person/private context. The
  // explicit public-search command remains available for intentional queries.
  return { kind: 'web', query: /\b(?:gmail inbox|inbox messages|calendar events|contact list|email contents)\b/i.test(query) || /\b(?:my|our|mine|ours|me)\b/i.test(lookup?.[1] ?? '') ? null : publicQuery(query) };
}
