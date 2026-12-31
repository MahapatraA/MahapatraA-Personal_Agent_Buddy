/** Extractive local triage. These are possible requests mentioned by a sender,
 * not instructions for Buddy, verified deadlines, or evidence of user obligations. */
export const actionKinds = ['reply', 'confirm', 'assessment', 'interview', 'submit', 'payment', 'review', 'deadline'] as const;
export type ActionKind = typeof actionKinds[number];
export type EmailAction = { kind: ActionKind; evidence: string; timing?: string };
export const actionLabels: Record<ActionKind, string> = {
  reply: 'Reply', confirm: 'Confirm attendance or details', assessment: 'Assessment', interview: 'Interview',
  submit: 'Submit information', payment: 'Payment', review: 'Review', deadline: 'Deadline'
};
const rules: [ActionKind, RegExp][] = [
  ['reply', /\b(?:please (?:reply|respond)|kindly (?:reply|respond)|(?:reply|respond) (?:by|before|within)|response (?:required|requested)|let us know)\b/i],
  ['confirm', /\b(?:please confirm|confirm (?:your|attendance|availability|by|before)|rsvp)\b/i],
  ['assessment', /\b(?:assessment invitation|online assessment|coding assessment|coding challenge|assessment (?:due|deadline|scheduled|starts? (?:on|at)|begins? (?:on|at))|complete (?:the|your|this) (?:assessment|test))\b/i],
  ['interview', /\b(?:interview invitation|invited (?:you )?to (?:an? |the )?interview|interview (?:is |will be |has been )?(?:scheduled|held|at|on)|interview (?:details|confirmation|appointment|starts? (?:on|at)|begins? (?:on|at)|takes place (?:on|at))|(?:technical|phone|video) interview)\b/i],
  ['submit', /\b(?:please (?:submit|complete|fill out|provide)|submit (?:by|before)|complete by)\b/i],
  ['payment', /\b(?:payment (?:due|required)|please pay|pay (?:by|before)|invoice due)\b/i],
  ['review', /\b(?:action required|please (?:review|check|sign|read)|signature required)\b/i],
  ['deadline', /\b(?:deadline|due (?:by|on)|due date|complete by|no later than|expires (?:on|at)|submission closes)\b/i]
];
// Recognize a bounded literal timing expression only. Do not resolve it against
// today's date or time zone: mail can be old, forwarded, incomplete or deceptive.
const day = '(?:today|tomorrow|(?:next )?(?:monday|tuesday|wednesday|thursday|friday|saturday|sunday)|\\d{4}-\\d{2}-\\d{2}|\\d{1,2}(?:st|nd|rd|th)? (?:jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|jun(?:e)?|jul(?:y)?|aug(?:ust)?|sep(?:tember)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)(?: \\d{4})?|(?:jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|jun(?:e)?|jul(?:y)?|aug(?:ust)?|sep(?:tember)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?) \\d{1,2}(?:st|nd|rd|th)?(?:,? \\d{4})?)';
const time = '(?:[01]?\\d|2[0-3]):[0-5]\\d(?: ?(?:am|pm))?|(?:0?[1-9]|1[0-2]) ?(?:am|pm)';
const timing = new RegExp('\\b(?:no later than|by|before|on|for|at|until|due(?: date)?(?: is)?(?: on| by)?[: ]|deadline(?: is)?[: ]|within|expires on|submission closes)\\s*(?:' + day + '(?:,? (?:at )?(?:' + time + '))?|(?:' + time + ')(?: on '+day+')?|\\d{1,3} (?:hours?|days?))(?:\\s*(?:UTC|GMT|IST|PST|PDT|EST|EDT|CET|CEST|BST|JST|SGT|AEST|AEDT|[A-Za-z_]+(?:/[A-Za-z_+-]+)+|[+-]\\d{2}:?\\d{2}))?\\b', 'i');

export function extractActions(subject: string, excerpt: string): EmailAction[] {
  const parts = [subject, ...excerpt.split(/(?<=[.!?])\s+|[;\n]/)].filter(Boolean);
  const actions: EmailAction[] = [];
  const combined = subject + ' ' + excerpt;
  if (/\bno (?:further )?action (?:is )?(?:required|needed)\b/i.test(combined)) return actions;
  for (const [kind, rule] of rules) {
    if (kind === 'reply' && /\b(?:no (?:reply|response) (?:is )?(?:needed|required)|(?:do not|don't) reply)\b/i.test(combined)) continue;
    if (kind === 'interview' && /\binterview (?:is |has been )?(?:cancelled|canceled|withdrawn)\b/i.test(combined)) continue;
    const part = [...parts].reverse().find(p => rule.test(p) && !/\b(?:no (?:action|reply|response|payment) (?:is )?(?:required|needed)|(?:do not|don't|need not) (?:reply|respond|pay|submit)|(?:cancelled|canceled|withdrawn|already (?:completed|paid|submitted)))\b/i.test(p));
    if (!part) continue;
    // An adjacent clause explicitly introducing the same event may carry
    // the literal date. Do not attach arbitrary unrelated dates or guess a year.
    const index=parts.lastIndexOf(part);
    const next=parts[index+1];
    const related=next&&/^(?:it|the interview|the assessment|the test|the deadline|this event|this assessment) (?:is |will be |takes place |falls |starts |begins |has been scheduled )(?:(?:held|scheduled) )?(?:on|for|at|due|by|before)\b/i.test(next)&&
      (kind==='interview'||kind==='assessment'||kind==='deadline')?part+' '+next:part;
    const evidence = related.slice(0, 180);
    // Only quote a timing expression that is also present in bounded evidence.
    const dates=[...evidence.matchAll(new RegExp(timing.source,'gi'))].map(m=>m[0]);
    const stated = dates.length===1?dates[0]:undefined;
    actions.push({ kind, evidence, ...(stated ? { timing: stated } : {}) });
    if (actions.length === 3) break;
  }
  return actions;
}
