import { planMarker, planRequest, type RequestPlan } from './planner';
import type { LocalCommand } from './commands';
import { parseJobFields, parseMonitorRequest } from '../monitoring/command';
import { commandText } from './natural-intent';
import { publicQuery } from '../integrations/web-search/command';

export const CONTEXT_TURNS = 6;
export const CONTEXT_TTL_MS = 30 * 60000;

// Only the persisted user message and server-owned run metadata are loaded.
// Never load a previous assistant answer, email, calendar title, link or model
// output as a task parameter. This is conversational intent, not durable memory.
export type ContextTurn = {
  content: string;
  localCommand: string | null;
  status: string;
  finishedAt: Date | null;
};

type Command = Extract<RequestPlan, { kind: 'single' }>['command'];
type JobSearch = Extract<LocalCommand, { kind: 'jobs'; query: string }>;
const single = (command: Command): RequestPlan => ({ kind: 'single', command });
const clarify = (content: string): RequestPlan => ({ kind: 'clarify', content });
const missing = () => clarify('I need a specific recent request in this conversation. Say the tool and details again, for example “Find backend engineer jobs in Bengaluru” or “Show my calendar”. Nothing was run.');
const safeRead = (command: Command): boolean =>
  command.kind !== 'reminder' && command.kind !== 'web' &&
  !(command.kind === 'calendar' && (command.eventRequest || command.draftTitle)) &&
  !(command.kind === 'jobs' && command.query === null && !command.monitorStatus);
const normalized = commandText;

function jobSearch(command: Command | null): command is JobSearch {
  return command?.kind === 'jobs' && command.query !== null;
}

// Each grammar describes a fresh intentional command. No implicit yes, no inferred
// dates, no actions from prior output. Explicit full requests win over context.
function resolve(message: string, prior: Command | null, precedingLocal = false): RequestPlan {
  const text = normalized(message);
  const direct = planRequest(message);
  if (message.length > 350 || /[\p{Cc}\p{Cf}]/u.test(message)) return direct;
  if (/^(?:reset|clear) (?:task|conversation) context$/i.test(text))
    return clarify('Task context reset for subsequent requests. Your chat history and saved memory were not deleted.');
  if (/^(?:(?:repeat|refresh) (?:that|the) (?:request|search|result)|(?:try|show|check) (?:that|them|it) again)$/i.test(text))
    return prior && safeRead(prior) ? single(prior) : missing();
  if (/^(?:search (?:the )?web again|repeat (?:the )?web search)$/i.test(text)) {
    const query = prior?.kind === 'web' && prior.query ? publicQuery(prior.query) : null;
    return query ? single({ kind: 'web', query }) : missing();
  }
  // A fully scoped request such as "Find designer jobs in Pune" starts a new task.
  if (prior?.kind === 'jobs' && prior.query === null && !prior.monitor && !prior.monitorStatus) {
    const detail = /^(?:for (.+?)(?: in (.+))?|(.+?) jobs?(?: in (.+))?)$/i.exec(text);
    if (detail) {
      const fields = parseJobFields(detail[1] ?? detail[3], detail[2] ?? detail[4] ?? '');
      if (fields) return single({ kind: 'jobs', ...fields });
    }
  }
  const location = /^(?:same (?:jobs|search) in|(?:what about|how about) in|now in|instead in) (.+)$/i.exec(text);
  const role = /^(?:same (?:location|city),? (?:but )?for|(?:instead|now) search for) (.+?) jobs?$/i.exec(text);
  const newOnly = /^(?:only (?:show )?(?:new|newly listed) (?:ones|jobs|listings)|(?:show )?all (?:matching )?(?:jobs|listings))$/i.exec(text);
  if (location || role || newOnly) {
    if (!jobSearch(prior)) return missing();
    const fields = parseJobFields(role?.[1] ?? prior.query, location?.[1] ?? prior.location);
    if (!fields) return clarify('Specify a valid job role and location separately. No search was run.');
    const fresh = newOnly ? /^only /i.test(text) : prior.newOnly;
    return single({ kind: 'jobs', ...fields, ...(fresh ? { newOnly: true } : {}) });
  }
  const monitor = /^monitor (?:these|those|the same) jobs (?:daily|every day) at (\d{1,2}(?::\d{2})?\s*(?:am|pm)?)( and notify me)?$/i.exec(text);
  if (monitor) {
    // A fresh repeat after "enable action proposals" can reuse the same
    // validated monitoring filters, but never inherits action permission.
    const previousMonitor = prior?.kind === 'jobs' && prior.query === null && prior.monitor
      ? parseMonitorRequest(prior.monitor) : null;
    const filters = jobSearch(prior) ? prior : previousMonitor;
    if (!filters) return missing();
    // Build only from previous validated user filters and the newly supplied time.
    // Re-parse and compare exactly to avoid role/location ambiguity.
    const request = 'Monitor ' + filters.query + ' jobs' + (filters.location ? ' in ' + filters.location : '') +
      ' daily at ' + monitor[1].trim() + (monitor[2] ? ' and notify me' : '');
    const fields = parseMonitorRequest(request);
    if (!fields || fields.query !== filters.query || fields.location !== filters.location)
      return clarify('Please state the role, location and daily time explicitly. No job monitoring proposal was created.');
    return single({ kind: 'jobs', query: null, monitor: request });
  }
  const eventDetails = /^((?:today|tomorrow|\d{4}-\d{2}-\d{2}) at \d{1,2}(?::\d{2})?\s*(?:am|pm)?(?: for \d{1,3} (?:minutes?|mins?))?)(?:,? (?:and )?)(remind me (?:before \d{1,5} (?:minutes?|mins?)|\d{1,5} (?:minutes?|mins?) before))$/i.exec(text);
  if (eventDetails) {
    if (prior?.kind !== 'calendar' || !prior.draftTitle) return missing();
    // The title comes from an explicitly named user draft, not any calendar or
    // email result. Existing event parsing, OAuth and fresh proposal consent
    // validate the full request before persisting any approval.
    return single({ kind: 'calendar', draftTitle: prior.draftTitle,
      eventRequest: 'Schedule a calendar event called ' + prior.draftTitle + ' ' + eventDetails[1].trim() + ' ' + eventDetails[2] });
  }
  const days = /^(?:(?:what|how) about |(?:show (?:me )?)?only )?(today|tomorrow)$/i.exec(text);
  const unread = /^(?:(?:show )?only (?:show )?unread(?: (?:ones|emails?|messages))?|(?:what|how) about unread(?: (?:ones|emails?|messages))?)$/i.test(text);
  const recent = /^(?:what about |show (?:me )?)?(?:the )?last 24 hours$/i.test(text);
  if (days || unread || recent) {
    if (!prior && !precedingLocal && !unread) return direct;
    if (prior?.kind === 'gmail' && prior.scope && (days?.[1].toLowerCase() !== 'tomorrow')) {
      const today = !recent && (!!days || prior.scope === 'today' || prior.scope === 'unreadToday');
      const onlyUnread = unread || prior.scope === 'unread' || prior.scope === 'unreadToday';
      if (prior.limit && !today && (onlyUnread || recent)) return missing();
      return single({ kind: 'gmail', scope: today ? onlyUnread ? 'unreadToday' : 'today' : onlyUnread ? 'unread' : 'recent', ...(prior.limit ? { limit: prior.limit } : {}), ...(prior.focus ? { focus: prior.focus } : {}) });
    }
    if (prior?.kind === 'calendar' && !prior.eventRequest && !prior.draftTitle && days)
      return single({ kind: 'calendar', window: days[1].toLowerCase() as 'today' | 'tomorrow' });
    return missing();
  }
  // Do not interpret vague confirmations as approvals or follow-on writes.
  if ((prior || precedingLocal) && /^(?:yes(?:,? (?:do it|go ahead))?|do it|go ahead|approve (?:it|that)|apply (?:to )?(?:it|that|them|those)|schedule (?:it|that)|remind me (?:about|of) (?:it|that))$/i.test(text))
    return clarify('Please state the exact action and its details. Use Approvals for an existing proposal or Job applications to review a specific listing. Nothing was changed.');
  return direct;
}

/** Reconstruct at most six instantly preceding completed user intents under the
 * conversation lock. Any intervening chat, failed run, batch, ambiguity, stale
 * turn or inconsistent marker clears the previous single-tool intent. */
export function planWithContext(message: string, turns: ContextTurn[], now: Date): RequestPlan {
  let prior: Command | null = null;
  let precedingLocal = false;
  for (const turn of turns.slice(-CONTEXT_TURNS)) {
    const age = turn.finishedAt ? +now - +turn.finishedAt : Infinity;
    if (turn.status !== 'completed' || !turn.localCommand || age < 0 || age > CONTEXT_TTL_MS) {
      prior = null;
      precedingLocal = !!turn.localCommand;
      continue;
    }
    const plan = resolve(turn.content, prior, precedingLocal);
    prior = plan.kind === 'single' && planMarker(plan) === turn.localCommand ? plan.command : null;
    precedingLocal = !!turn.localCommand;
  }
  return resolve(message, prior, precedingLocal);
}
