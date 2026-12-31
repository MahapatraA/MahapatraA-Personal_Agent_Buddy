import { stepReminderDraft } from './reminder-draft';
import { classifyCommand, type LocalCommand, type LocalCommandKind } from './commands';
import { classifyWebCommand, type WebCommand } from '../integrations/web-search/command';
import { withAbort } from './abort';
import { eventRequest, normalizeEventRequest } from '../integrations/calendar/event';
import { commandText, naturalReadIntent, unsupportedReadIntent } from './natural-intent';

type Command = LocalCommand | WebCommand;
export type RequestPlan =
  | { kind: 'chat' }
  | { kind: 'single'; command: Command; semanticProposal?: true }
  | { kind: 'batch'; commands: LocalCommand[] }
  | { kind: 'clarify'; content: string; fields?:import('./semantic-intent').ProposalFields; saved?:import('../briefings/saved-chat').SavedChat; emailDraft?:import('../briefings/reference').EmailActionDraft; emailReference?:import('../briefings/reference').BriefingReference;emailZone?:string;emailRevision?:string;ordinaryEmail?:import('./tool-context').OrdinaryEmailCue;ordinaryEvent?:{bindingId:string;start:string;allDay:boolean;request:string};readContext?:import('./tool-context').GmailResultContext|import('./tool-context').CalendarPageContext };

const separate = 'Please make those requests separately. Buddy can combine up to three independent read-only tools, but public web searches, phone calls and action proposals must be requested separately. Nothing was run.';
const prefix = /^(?:hey[ ,]+)?buddy[,: ]+/i;
const polite = /^(?:(?:can|could|would) you(?: please)?|please) +/i;
const delimiter = /(?:\s+and\s+(?:then\s+)?|,\s*(?:and\s+)?(?:then\s+)?|\s+then\s+|;\s*)/gi;
const reminderSuffix = /^remind me (?:before \d{1,5} (?:minutes?|mins?|hours?|hrs?)|\d{1,5} (?:minutes?|mins?|hours?|hrs?) before)[?!.]?$/i;
const taskStart = /^(?:(?:can|could|would|will) you(?: please)? |please )?(?:summari[sz]e|summeri[sz]e|brief|show|read|check|open|list|find|search|look|monitor|track|schedule|remind|create|add|call|dial|send|email|delete|apply|submit|tailor|cancel|enable|disable|give|what|do|tell|catch|help|play|set|are|which|sum|recap)\b/i;

function localIntent(message: string): Command | null {
  let text = normalizeEventRequest(commandText(message));
  if (eventRequest.test(text)) text = text.replace(/(?:,? and|,? then) (remind me (?:before \d{1,5} (?:minutes?|mins?|hours?|hrs?)|\d{1,5} (?:minutes?|mins?|hours?|hrs?) before))$/i, ' $1');
  text = text.replace(/’/g, "'")
    .replace(/^(?:set|create) (?:a )?reminder (?:for )?(?=(?:in |at |today at |tomorrow at ))/i, 'Remind me ');
  const reminder = stepReminderDraft(text, undefined, Date.now());
  if (reminder?.kind === 'ready') return { kind: 'reminder', request: text, deviceAlarm: { title: reminder.title, when: reminder.when, dayEnteredAt: reminder.dayEnteredAt, ...(reminder.recurrenceDays?{recurrenceDays:reminder.recurrenceDays}:{}) } };
  const draft = /^(?:schedule|create|add|book) (?:an? )?(?:calendar )?event (?:called|for) ([\p{L}\p{N} ._()&'-]{1,100})$/iu.exec(text);
  if (draft && !/\b(?:today|tomorrow|at \d|remind me|and then)\b|\d{4}-\d{2}-\d{2}$/i.test(draft[1]))
    return { kind: 'calendar', draftTitle: draft[1].trim() };
  // Existing exact command grammar remains authoritative for actions.
  // Explicit public requests and existing action grammar have priority. The
  // natural read grammar adds paraphrases without granting any new write permission.
  const web = classifyWebCommand(message) ?? classifyWebCommand(text);
  if (web) return web;
  // Do not pass an unsupported recency/platform constraint into the legacy
  // job parser as if it were a location or role.
  if (/^(?:find|search|look for|show|give me|list|help me find|I(?:'m| am) looking for)\b.*\b(?:jobs?|openings?|vacancies|positions|roles)\b/i.test(text) &&
      /\b(?:today|yesterday|posted|last \d+|this week|daily|every day|on linkedin|on indeed)\b/i.test(text)) return null;
  if (/\bthis week$/i.test(text) && /\b(?:calendar|schedule|agenda|meetings|appointments|events)\b/i.test(text)) return null;
  const known = naturalReadIntent(text) ?? classifyCommand(text) ?? classifyCommand(message);
  if (known) return known;
  if (/^(?:what (?:emails?|mail) (?:did I (?:get|receive)|(?:have I received)) today|what(?:'s| is) (?:new )?in my (?:gmail|inbox) today)$/i.test(text))
    return { kind: 'gmail', scope: 'today' };
  if (/^(?:do I have (?:any )?unread (?:emails?|mail)|what(?:'s| is) unread in my (?:inbox|gmail))$/i.test(text))
    return { kind: 'gmail', scope: 'unread' };
  const calendarDay = /^(?:(?:show|list|check) (?:me )?(?:my )?(?:calendar|schedule|events) (?:for )?|(what(?:'s| is) on my (?:calendar|schedule) ))(today|tomorrow)$/i.exec(text);
  if (calendarDay) return { kind: 'calendar', window: calendarDay[2].toLowerCase() as 'today' | 'tomorrow' };
  if (/^(?:what(?:'s| is) (?:on my schedule|coming up (?:on|in) my calendar)|what (?:events|appointments) do I have (?:coming up|this week))$/i.test(text))
    return { kind: 'calendar' };
  if (/^(?:give me|read me|show me) (?:my )?(?:daily |latest )?briefing$/i.test(text)) return { kind: 'briefing' };
  if (/^(?:(?:show|list|check|open) (?:me )?(?:my )?(?:saved )?(?:job )?(?:applications|application drafts|application status)|what(?:'s| is) (?:the status of )?my (?:job )?applications)$/i.test(text))
    return { kind: 'applications' };
  if (/^(?:check|show|open) (?:my )?(?:push )?notifications?(?: status)?$/i.test(text) ||
      /^are (?:my )?(?:push )?notifications (?:enabled|configured)$/i.test(text))
    return { kind: 'notifications' };
  return null;
}

function readOnly(command: Command): command is LocalCommand {
  return command.kind !== 'web' && command.kind !== 'reminder' &&
    !(command.kind === 'calendar' && (command.eventRequest || command.draftTitle)) &&
    !(command.kind === 'jobs' && command.query === null && !command.monitorStatus);
}

/** A bounded, fail-closed planner for fresh user instructions. No model, memory,
 * previous tool result, or external page participates in permission decisions. */
export function planRequest(message: string): RequestPlan {
  const original = message.trim().replace(prefix, '');
  const text = normalizeEventRequest(original.replace(polite, ''));
  // Never normalize invisible characters into an executable command.
  if (/[\p{Cc}\p{Cf}]/u.test(message) || original.length > 350 || text.length > 350) {
    if (classifyWebCommand(text)) return { kind: 'single', command: { kind: 'web', query: null } };
    if (/^(?:(?:can|could|would|will) you |please )?(?:summari[sz]e|summeri[sz]e|brief|show|read|check|open|list|find|search|look|monitor|track|schedule|remind|create|call|dial)\b/i.test(text) && /\b(?:gmail|emails?|inbox|calendar|jobs?|briefing|reminder|web|online|contacts?|call|dial|notifications?|applications?)\b/i.test(text)) return { kind: 'clarify', content: 'Use a short, single-line request for Buddy tools (up to 350 characters). No tool was run.' };
    return { kind: 'chat' };
  }
  // Split only at a new explicit task, not conjunctions in search terms, event
  // titles or the existing “and notify me” / “remind me ... before” syntax.
  const parts: string[] = [];
  let start = 0;
  for (const match of text.matchAll(delimiter)) {
    const i = match.index!;
    const after = i + match[0].length;
    if (!taskStart.test(text.slice(after).trim())) continue;
    if (eventRequest.test(text.slice(start, i).trim().replace(polite, '')) && reminderSuffix.test(text.slice(after).trim())) continue;
    parts.push(text.slice(start, i).trim());
    start = after;
  }
  parts.push(text.slice(start).trim());
  if (parts.length > 1) {
    const commands = parts.map(localIntent);
    if (commands.some(Boolean) || parts.some(part => unsupportedReadIntent(commandText(part)))) {
      if (parts.length > 3 || !commands.every((command): command is LocalCommand => command !== null && readOnly(command)))
        return { kind: 'clarify', content: separate };
      return { kind: 'batch', commands };
    }
  }
  const command = localIntent(text);
  if (command) return { kind: 'single', command };
  if (/^(?:(?:can|could|would) you )?(?:please )?(?:summari[sz]e|summeri[sz]e|brief me on|give me a summary of)\b/i.test(text) && /\b(?:gmails?|emails?|inbox)\b/i.test(text))
    return { kind: 'clarify', content: 'I can summarize recent or unread inbox messages from your connected Gmail, or up to 25 messages in Gmail result order. Which messages would you like? No email was accessed.' };
  const reminder = stepReminderDraft(message, undefined, Date.now());
  if (reminder?.kind === 'collect' || reminder?.kind === 'cancel') return { kind: 'clarify', content: reminder.reply };
  const unsupported = unsupportedReadIntent(commandText(text));
  if (unsupported) return { kind: 'clarify', content: unsupported };
  if (/^(?:set|create|schedule) (?:a )?reminder\b/i.test(commandText(text)))
    return { kind: 'clarify', content: 'When should I remind you? For a generic reminder, give a future time (for example, in 20 minutes). For an event reminder, name the event, date, time and minutes before. Nothing was scheduled.' };
  if (/^(?:remind me|set (?:an? )?alarm)\b/i.test(commandText(text)))
    return { kind: 'clarify', content: 'Say “Remind me to check my interview in 20 minutes” or “Set an alarm tomorrow at 10 AM”. Nothing was scheduled.' };
  // Direct dialing and application submission are intentionally not backend tools.
  if (/^(?:call|dial)\b/i.test(text.replace(polite, '')))
    return { kind: 'clarify', content: 'Use Buddy on your phone: say “Call Mom” or open Contacts and confirm the saved contact. No call was placed.' };
  if (/^(?:apply (?:to|for)|submit (?:my |the )?(?:job )?application|tailor (?:my |the )?resume)\b/i.test(text.replace(polite, '')))
    return { kind: 'clarify', content: 'Open Discover jobs, save the exact listing, then use Job applications to tailor your resume from your own facts and review the application. No application was submitted.' };
  return { kind: 'chat' };
}

// An interactive briefing action turn is local-only, even with action
// permission. It cannot call the model, read other tools or propose other writes.
export function restrictBriefingActionPlan(plan: RequestPlan): RequestPlan {
  if (plan.kind === 'single' && (plan.command.kind === 'reminder' && !!plan.command.deviceAlarm ||
      plan.command.kind === 'calendar' && (!!plan.command.eventRequest || !!plan.command.draftTitle))) return plan;
  if (plan.kind === 'clarify') return plan;
  return { kind: 'clarify', content: 'In briefing action mode, ask to create a Calendar event or a Buddy alarm. State the title, date and time, and for Calendar the reminder offset. Nothing was scheduled.' };
}

/** Unified briefing: ordinary chat (and explicit public web search) are optional.
 * Only deterministic, scoped Calendar and standalone alarm proposals may write.
 * Other local tools, private data reads and batches are not enabled by this scope. */
export function restrictUnifiedBriefingPlan(plan: RequestPlan): RequestPlan {
  if (plan.kind === 'chat' || plan.kind === 'clarify' ||
      plan.kind === 'single' && (plan.command.kind === 'web'||plan.command.kind==='gmail'||plan.command.kind==='briefing'||plan.command.kind==='calendar'&&!plan.command.eventRequest&&!plan.command.draftTitle)) return plan;
  return restrictBriefingActionPlan(plan);
}

export function planMarker(plan: RequestPlan): LocalCommandKind | null {
  return plan.kind === 'chat' ? null : plan.kind === 'single' ? plan.command.kind : 'agent';
}

const labels: Record<LocalCommand['kind'], string> = {
  gmail: 'Gmail', calendar: 'Calendar', jobs: 'Job discovery', briefing: 'Daily briefing',
  reminder: 'Reminder', applications: 'Job applications', notifications: 'Notifications'
};

/** Read-only batches share the authenticated owner and stop on cancellation.
 * Each adapter has its own timeout. Never chain tool output into another tool. */
export async function executeBatch(commands: LocalCommand[], execute: (command: LocalCommand, signal: AbortSignal) => Promise<string>, parent?: AbortSignal): Promise<string> {
  if (!commands.length || commands.length > 3 || !commands.every(readOnly)) return separate;
  const budget = AbortSignal.timeout(35000);
  const signal = parent ? AbortSignal.any([parent, budget]) : budget;
  const sections: string[] = [];
  for (const command of commands) {
    signal.throwIfAborted();
    let result: string;
    try { result = await withAbort(signal, () => execute(command, signal)); }
    catch { signal.throwIfAborted(); result = 'Unavailable right now. Try this request separately.'; }
    sections.push(labels[command.kind] + '\n' + result);
  }
  signal.throwIfAborted();
  return sections.join('\n\n') + '\n\nFor links and detailed controls, open the corresponding tool. No action proposals were created.';
}
