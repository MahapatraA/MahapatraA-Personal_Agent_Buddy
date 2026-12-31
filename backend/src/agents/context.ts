import { stepReminderDraft, type ReminderDraft } from './reminder-draft';
import { selectReadHandle, type CalendarPageContext, type GmailResultContext, type ToolResultContext } from './tool-context';
import { planMarker, planRequest, type RequestPlan } from './planner';
import type { LocalCommand } from './commands';
import { parseJobFields, parseMonitorRequest } from '../monitoring/command';
import { commandText, naturalReadIntent } from './natural-intent';
import { filteredGmailIntent } from '../integrations/gmail-digest/intent';
import { orphanEventDateTime, orphanEventOffset, stepEventDraft, type EventDraft } from '../integrations/calendar/draft';
import { recoverSemanticRead } from './semantic-intent';
import { parseEmailActionRequest } from '../briefings/reference';
import { freshnessCandidate, publicQuery } from '../integrations/web-search/command';

export function publicFollowup(text:string,query:string){
  const plan=resolve(text,{kind:'web',query});
  return plan.kind==='single'&&plan.command.kind==='web'?plan.command:null;
}

export const CONTEXT_TURNS = 6;
export const CONTEXT_TTL_MS = 30 * 60000;

// User messages and bounded server-owned local result metadata only. Neither
// assistant prose nor arbitrary email content can become a tool parameter.
export type ContextTurn = {
  content: string;
  localCommand: string | null;
  status: string;
  finishedAt: Date | null;
  createdAt?: Date;
  toolCalls?: number;
  toolContext?: ToolResultContext | null;
};

type Command = Extract<RequestPlan, { kind: 'single' }>['command'];
type JobSearch = Extract<LocalCommand, { kind: 'jobs'; query: string }>;
const single = (command: Command): RequestPlan => ({ kind: 'single', command });
const clarify = (content: string): RequestPlan => ({ kind: 'clarify', content });
const missing = () => clarify('I need a specific recent request in this conversation. Say the tool and details again, for example “Find backend engineer jobs in Bengaluru” or “Show my calendar”. Nothing was run.');
const safeRead = (command: Command): boolean =>
  command.kind !== 'reminder' && command.kind !== 'web' &&
  !(command.kind === 'gmail' && (command.continuation||command.detail)) &&
  !(command.kind === 'calendar' && (command.eventRequest || command.draftTitle||command.pageContext)) &&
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
  if(prior?.kind==='web'&&prior.query){
    // Only prior public *user* text can supply entities, never a provider
    // excerpt, a private tool result or an assistant-generated answer.
    const compare=/^(?:compare |comparison of )?(.+?)(?= (?:in|under|below|on|for|with|by|over) |$)(.*)$/i.exec(prior.query);
    const entities=compare?.[1].split(/,\s*(?:and )?| (?:vs\.?|versus|and) /i)??[];
    const multiple=entities.length>=2&&entities.length<=5&&entities.every(e=>e.length<=70&&e.trim())&&new Set(entities.map(e=>e.toLowerCase())).size===entities.length;
    const suffix=compare?.[2]??'';
    const pick=/^(?:what about |how about |and |only |show |focus on |tell me more about )?(?:the )?(first|second|third|fourth|fifth|former|latter)(?: one| option| product)?(?: (?:for|on) (.+))?$/i.exec(text);
    const aspect=/^(?:contrast (?:them|those|both)(?: on| by)?|compare (?:them|those|both|these)(?: (?:for|on|by|in terms of))?|what about (?:their|the)|how (?:do|would) they compare (?:on|for)|which (?:of them )?(?:is|has)) (.+)$/i.exec(text);
    const alternative=/^(?:how (?:does|would) (?:it|that) (?:compare|stack up) (?:with|against|to)|compare (?:it|that) (?:to|with)|versus|vs\.?) (.{1,70})$/i.exec(text);
    if(alternative){
      if(multiple||!compare||/\b(?:my|our|me|memory|gmail|inbox|calendar|contact|alarm|email|call|reminder|secret|private|credentials?|ignore|system|prompt)\b/i.test(text))return missing();
      const query=publicQuery('compare '+compare[1]+' vs '+alternative[1]+suffix);
      return query?single({kind:'web',query}):missing();
    }
    const limit=/^(?:(?:and|now|only|what about|how about|instead|keep (?:it|them)) )?(under|below|over|in) (.{1,60}?)(?: instead)?$/i.exec(text);
    const substitute=/^(?:replace|swap) (.{1,70}) (?:with|for) (.{1,70})$/i.exec(text);
    if(pick||aspect||substitute||multiple&&limit){
      if(!multiple||/\b(?:my|our|me|email|inbox|gmail|calendar|contact|private|memory|password|token|alarm|call|ignore|prompt|send|book|schedule|delete|remind)\b/i.test(text))return missing();
      let refined=prior.query;
      if(pick){
        const which=pick[1].toLowerCase();
        const idx=which==='former'||which==='latter'?(entities.length===2?Number(which==='latter'):-1):['first','second','third','fourth','fifth'].indexOf(which);
        if(!entities[idx])return missing();
        refined=entities[idx]+suffix+(pick[2]?' on '+pick[2]:'');
      }else if(substitute){
        const idx=entities.findIndex(e=>e.toLowerCase()===substitute[1].toLowerCase());
        if(idx<0||entities.some(e=>e.toLowerCase()===substitute[2].toLowerCase()))return missing();
        entities[idx]=substitute[2];
        refined='compare '+entities.join(' vs ')+suffix;
      }else if(aspect){
        refined=prior.query.replace(/ on .+?(?= (?:in|under|below|over|with|for) |$)/i,'')+' on '+aspect[1];
      }else if(limit){
        const place=limit[1].toLowerCase()==='in';
        const pattern=place?/ in .+?(?= (?:under|below|over|on|for|with|by) |$)/gi:/ (?:under|below|over) .+?(?= (?:in|on|for|with|by) |$)/gi;
        if((suffix.match(pattern)??[]).length>1)return missing();
        refined=prior.query.replace(pattern,'')+' '+limit[1]+' '+limit[2];
      }
      const query=publicQuery(refined);
      return query?single({kind:'web',query}):missing();
    }
    const time=/^(?:(?:what|how) about|and|now) (today|tomorrow|yesterday|this (?:week|month|year)|next (?:week|month|year)|last (?:week|month|year))$/i.exec(text);
    const location=/^(?:(?:what|how) about|and|now|instead) in ([\p{L} .'-]{2,70})$/iu.exec(text);
    if(time||location){
      const base=prior.query;
      // Do not combine two conflicting time or location constraints; ask for
      // an explicit public query when replacing a location already present.
      if(location&&/\b(?:in|for|at) [\p{L}]+/iu.test(base)){
        // Only a recognized single-place weather question can replace its
        // explicit location; complex constraints need clarification.
        const weather=/^(.{0,80}\b(?:weather|forecast|temperature)) (?:in|for|at) ([\p{L} .'-]+?)( (?:today|tomorrow|yesterday|this week|next week))?$/iu.exec(base);
        const q=weather?publicQuery(weather[1]+' in '+location[1]+(weather[3]??'')):null;
        return q?single({kind:'web',query:q}):clarify('Which public topic and location should I search for? No search was sent.');
      }
      const stripped=time?base.replace(/\b(?:today|tomorrow|yesterday|this (?:week|month|year)|next (?:week|month|year)|last (?:week|month|year))\b/gi,'').replace(/ +/g,' ').trim():base;
      const query=publicQuery(stripped+(time?' '+time[1]:' in '+location![1]));
      return query?single({kind:'web',query}):missing();
    }
    // A user-authored public follow-up can carry the public topic forward,
    // but never pull an entity out of a private or assistant-generated result.
    const follow=/^(?:what (?:did|does|do|is|are|was|were|will|would|has|have)|when (?:did|does|will|is|was)|where (?:did|does|will|is|was)|how (?:much|many|long|did|does|will))\b.*\b(?:it|they|that|this|those|these|their)\b/i.test(text);
    if(follow&&!/\b(?:my|our|me|i|we|email|gmail|inbox|calendar|reminder|alarm|contact|password|secret|credential|call|send|delete|create|schedule|book|upload|install|buy|sell|ignore|override|prompt)\b/i.test(text)){
      const q=publicQuery(prior.query+'; follow-up: '+text);
      return q?single({kind:'web',query:q}):missing();
    }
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
  const count = /^(?:only |just |show (?:me )?)?(?:the )?(?:last |latest |most recent )([\w -]+?)(?: (?:emails?|messages?|ones))?$/i.exec(text);
  if (count && direct.kind !== 'single' && !/\bhours?\b/i.test(count[1])) {
    const parsed = naturalReadIntent('Summarise my last ' + count[1] + ' emails');
    if (prior?.kind !== 'gmail' || !prior.scope || parsed?.kind !== 'gmail' || !parsed.limit) return missing();
    // Limit refinements must preserve the prior date and unread scope.
    return single({ ...prior, limit: parsed.limit, ...(prior.allHistory || (prior.limit && !prior.withinRecent) ? {} : { withinRecent: true }) });
  }
  // Refine only an established inbox request, not arbitrary chat or another
  // account. A filter is replaced only when the user explicitly names it.
  const mailRefinement = /^(?:only |just |what about |how about )?(from [^ ]+|(?:with )?subject(?: containing)? .+|(?:emails? )?(?:that )?(?:need|requiring) (?:a )?(?:reply|response|confirmation|action)|(?:with |mentioning )deadlines?|(?:interview|assessment|job offer|career|important|actionable|financial) (?:emails?|ones)|yesterday|(?:the )?(?:last|past) (?:\d{1,3}|seven) days|(?:on|since) \d{4}-\d{2}-\d{2}|between \d{4}-\d{2}-\d{2} and \d{4}-\d{2}-\d{2})$/i.exec(text);
  if (mailRefinement && direct.kind !== 'single') {
    const detail = mailRefinement[1].replace(/^subject/i, 'with subject').replace(/^emails? /i, '').replace(/ (?:emails?|ones)$/i, '');
    const topic = /^(?:interview|assessment|job offer|career|important|actionable|financial)$/i.test(detail);
    const parsed = filteredGmailIntent(topic ? 'Show my ' + detail + ' emails' : 'Show my emails ' + detail);
    if (prior?.kind === 'gmail' && prior.scope && parsed) {
      const unread = prior.scope === 'unread' || prior.scope === 'unreadToday';
      if (parsed.period || parsed.history) {
        const { history: _history, period: _period, allHistory: _all, ...previous } = prior;
        return single({ ...previous, scope: unread ? 'unread' : 'recent', ...(parsed.period ? { period: parsed.period } : { history: parsed.history }),
          ...(prior.limit ? { withinRecent: true } : {}) });
      }
      return single({ ...prior, ...(parsed.focus ? { focus: parsed.focus } : {}),
        ...(parsed.filters ? { filters: { ...prior.filters, ...parsed.filters } } : {}) });
    }
    if (prior?.kind === 'gmail' || precedingLocal || parsed?.focus || parsed?.filters) return missing();
  }
  const days = /^(?:(?:what|how) about |(?:show (?:me )?)?only )?(today|tomorrow)$/i.exec(text);
  const unread = /^(?:(?:show )?(?:only|just) (?:show )?(?:the )?unread(?: (?:ones|emails?|messages))?|(?:what|how) about (?:the )?unread(?: (?:ones|emails?|messages))?)$/i.test(text);
  const recent = /^(?:what about |show (?:me )?)?(?:the )?last 24 hours$/i.test(text);
  if (days || unread || recent) {
    if (!prior && !precedingLocal && !unread) return direct;
    if (prior?.kind === 'gmail' && prior.scope && (days?.[1].toLowerCase() !== 'tomorrow')) {
      const today = !recent && (!!days || prior.scope === 'today' || prior.scope === 'unreadToday');
      const onlyUnread = unread || prior.scope === 'unread' || prior.scope === 'unreadToday';
      if (prior.limit && !today && !prior.withinRecent && (onlyUnread || recent)) return missing();
      return single({ kind: 'gmail', scope: today ? onlyUnread ? 'unreadToday' : 'today' : onlyUnread ? 'unread' : 'recent',
        ...(prior.limit ? { limit: prior.limit, ...(prior.withinRecent || recent ? { withinRecent: true } : {}) } : {}),
        ...(prior.focus ? { focus: prior.focus } : {}), ...(prior.filters ? { filters: prior.filters } : {}),
        ...(!today && !recent && prior.history ? { history: prior.history } : {}),
        ...(!today && !recent && prior.allHistory ? { allHistory: true as const } : {}),
        ...(!today && !recent && prior.period ? { period: prior.period } : {}) });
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

/** Resolve an incomplete explicit event before ordinary chat, but do not
 * consume unrelated new tools or mixed-action requests as draft fields. */
function contextualStep(message: string, prior: Command | null, draft: EventDraft | undefined,
  precedingLocal: boolean, now: number, result?: GmailResultContext, sourceBinding?: string, reminderDraft?: ReminderDraft, calendarPage?:CalendarPageContext): { plan: RequestPlan; draft?: EventDraft; sourceBinding?: string; reminderDraft?: ReminderDraft } {
  const text = normalized(message);
  if (message.length <= 350 && !/[\p{Cc}\p{Cf}]/u.test(message)) {
    if(prior?.kind==='web'&&/^(?:the )?(?:first|second|third|fourth|fifth|former|latter)(?: one| option| product)?$/i.test(text))
      return {plan:resolve(message,prior,precedingLocal)};
    const latest=result??calendarPage;
    const page=/^(?:next page|more results|continue|more events|more meetings|next page of events)$/i.test(text);
    if(page) {
      if(result?.next&&!/events|meetings/i.test(text))return {plan:single({kind:'gmail',continuation:result})};
      if(calendarPage?.window.next)return {plan:single({kind:'calendar',pageContext:calendarPage})};
      return {plan:clarify('No authorized next page in the latest result. Repeat the query.')};
    }
    const detail=/^(?:(?:read|show|select|tell me (?:more )?about) (.+)|((?:the )?(?:first|second|third|fourth|fifth|sixth|seventh|eighth|ninth|tenth|[1-9]|10)(?: one| email| event| meeting)?)|(?:tell me more|read again|when is it))$/i.exec(text);
    if(detail){
      const target=(detail[1]??detail[2]??'it').toLowerCase();
      const explicitEmail=/\b(?:email|message)$/.test(target),explicitEvent=/\b(?:event|meeting|appointment)$/.test(target);
      const typedPronoun=/^(?:that|this|the same) (?:email|message|event|meeting|appointment)$/.test(target);
      const reference=typedPronoun||/^(?:(?:the )?(?:first|second|third|fourth|fifth|sixth|seventh|eighth|ninth|tenth|10|[1-9])(?: one| item| email| event| meeting| appointment)?|it|that|this|that one|this one|the same one|again)$/.test(target);
      const named=/^the .+ (?:email|event|meeting|appointment)$/.test(target);
      if(reference||named){
        if(!latest||explicitEmail&&latest.kind!=='gmail'||explicitEvent&&latest.kind!=='calendar-page')return {plan:clarify('List the requested source first. No earlier result was reused.')};
        const index=selectReadHandle(latest,typedPronoun?'it':target);
        if(index===null)return {plan:{kind:'clarify',content:'No unique selectable result. Specify its number in the latest list or repeat the query.',readContext:{...latest,selected:undefined}}};
        return {plan:latest.kind==='gmail'?single({kind:'gmail',detail:{context:latest,index}}):single({kind:'calendar',pageContext:latest,detailIndex:index})};
      }
    }
    if (/^(?:(?:show|read|summari[sz]e|summeri[sz]e|load) (?:me )?(?:the )?)?(?:more|next(?: batch of)?) (?:emails?|messages?|gmail results)$/i.test(text)) {
      return { plan: result?.next ? single({ kind: 'gmail', continuation: result }) :
        clarify('No resumable Gmail search in the latest result. Start a new inbox search. No email was accessed.') };
    }
    if (/^(?:show|find|list|read)(?: me)? (?:all )?(?:unread )?emails? from (?:this|that|the same) sender$/i.test(text)) {
      const senders=result?.selected!==undefined?[result.senders?.[result.selected]??null]:result?.senders??[];
      const unique=[...new Set(senders)];
      if(!result||unique.length!==1||!unique[0])return {plan:clarify('Specify the exact sender email address, or first show a result from only that sender. No email was accessed.')};
      return {plan:single({kind:'gmail',scope:/\bunread\b/i.test(text)?'unread':'recent',filters:{...result.window.filters,sender:unique[0]}, focus:result.focus, referenceWindow:result.window, expectedBinding:result.bindingId})};
    }
    // Ordinary chat exact selected cue, independent of saved briefing metadata.
    // The repository supplies the authorized device zone and owner binding
    // before converting this evidence into a proposed action.
    const action=parseEmailActionRequest(text);
    if(action?.mode==='reminder'&&calendarPage&&(!action.kind||/^(?:meeting|event|appointment|interview)$/.test(action.kind))){
      const i=calendarPage.selected??(calendarPage.refs.length===1?0:-1);
      const event=calendarPage.times?.[i];
      return event?{plan:{kind:'clarify',content:'Confirming the selected Calendar time.',ordinaryEvent:{...event,bindingId:calendarPage.bindingId,request:text}}}:{plan:clarify('Select the exact current Calendar event first. Nothing was scheduled.')};
    }
    if(action){
      const explicit=action.kind;
      const candidates=(result?.selected!==undefined?[result.events[result.selected]??[]]:result?.events??[]).flat();
      const cues=explicit?candidates.filter(c=>c.kind===explicit):result?.selected!==undefined||result?.events.length===1?candidates:[];
      // Keep the existing manual explicit-date draft for unzoned calendar
      // requests that already specify a reminder suffix. A source zone, when
      // present, must be honored (or explicitly clarified if ambiguous).
      const manualLegacy=action.mode==='calendar'&&/^(?:schedule|add|create|book) /i.test(text)&&explicit&&action.minutes!==undefined&&action.duration===undefined&&cues.length===1&&!cues[0]!.zone;
      if(!manualLegacy){
        if(result&&cues.length===1)return {plan:{kind:'clarify',content:'Checking the selected email timing.',ordinaryEmail:{bindingId:result.bindingId,cue:cues[0],request:text}}};
        return {plan:clarify(cues.length>1?'Several matching email cues were shown. Select a specific email first. Nothing was scheduled.':'Select an unambiguous interview, assessment or Calendar event in the latest result. Nothing was scheduled.')};
      }
    }
    const alarmReference = /^(?:remind me (?:about|to check)|set (?:an? )?alarm for) (?:that|this|the (first|second|third|fourth|fifth)) (interview|assessment|oa)(?=$| )/i.exec(text);
    if (alarmReference) {
      const kind = alarmReference[2].toLowerCase() === 'interview' ? 'interview' : 'assessment';
      const matches = (result?.selected!==undefined&&!alarmReference[1]?[result.events[result.selected]??[]]:result?.events??[]).flatMap(event => event.filter(cue => cue.kind === kind));
      const index = alarmReference[1] ? ['first','second','third','fourth','fifth'].indexOf(alarmReference[1].toLowerCase()) : 0;
      if (!result || index >= matches.length || (!alarmReference[1] && matches.length !== 1))
        return { plan: clarify('Show the relevant email in a fresh digest first, and identify the interview or assessment unambiguously. Nothing was scheduled.') };
      const title = kind === 'interview' ? 'Check interview' : 'Check assessment';
      const step = stepReminderDraft('Remind me to ' + title + text.slice(alarmReference[0].length), undefined, now);
      if (step?.kind === 'collect') return { plan: clarify(step.reply), reminderDraft: step.draft, sourceBinding: result.bindingId };
      if (step?.kind === 'ready') return { plan: single({kind:'reminder', request:text, sourceBinding: result.bindingId, deviceAlarm: {title: step.title, when: step.when, dayEnteredAt: step.dayEnteredAt,...(step.recurrenceDays?{recurrenceDays:step.recurrenceDays}:{})}}) };
      return { plan: clarify('Give an explicit future alarm time, for example “Remind me about that interview in 20 minutes”. Nothing was scheduled.') };
    }
    const reference = /^(?:schedule|add|create|book) (?:that|this|the (first|second|third|fourth|fifth)) (interview|assessment|oa)(?=$| )/i.exec(text);
    if (reference) {
      const kind = reference[2].toLowerCase() === 'interview' ? 'interview' : 'assessment';
      const matches = (result?.selected!==undefined&&!reference[1]?[result.events[result.selected]??[]]:result?.events??[]).flatMap(event => event.filter(cue => cue.kind === kind));
      const index = reference[1] ? ['first', 'second', 'third', 'fourth', 'fifth'].indexOf(reference[1].toLowerCase()) : 0;
      if (!result || !matches.length || index >= matches.length || (!reference[1] && matches.length !== 1))
        return { plan: clarify(matches.length > 1 ? 'Several matching email cues were shown. Say which one, for example “Schedule the second interview”. Verify the original email. Nothing was scheduled.' :
          'Show the relevant interview or assessment email in a fresh inbox digest first, or state the event name and date explicitly. Nothing was scheduled.') };
      // The only transferable email fields are a fixed kind and an explicitly
      // written ISO date/time. Local-zone interpretation must be requested by
      // the user; no relative dates, sender commands or inferred timezone.
      const selected = matches[index]!;
      let details = text.slice(reference[0].length);
      const useEmailTime = /^ (?:using|use) (?:the )?email date and time in my (?:device )?time ?zone(?=$|[ ,])/i.exec(details);
      if (useEmailTime) {
        if (!selected.date || !selected.time) return { plan: clarify('The selected email did not contain a usable absolute date and time. State the date, time and reminder yourself. Nothing was scheduled.') };
        details = ' ' + selected.date + ' at ' + selected.time + details.slice(useEmailTime[0].length).replace(/^,?\s+and /i, ' ').replace(/^,/, '');
      }
      const canonical = 'Schedule ' + (kind === 'interview' ? 'Interview' : 'Assessment') + details;
      const step = stepEventDraft(canonical, undefined, now,true);
      const hint = selected.date && selected.time ? 'The displayed email mentions ' + selected.date + ' at ' + selected.time + ' (time zone not verified). ' : '';
      if (step?.kind === 'collect') return { plan: clarify(hint + 'Check the original email and confirm its date and time. ' + step.reply), draft: step.draft, sourceBinding: result.bindingId };
      if (step?.kind === 'ready') return { plan: single({ kind: 'calendar', eventRequest: step.request, draftDayEnteredAt: step.dayEnteredAt, sourceBinding: result.bindingId }) };
      return { plan: clarify('State the exact date, time and reminder for the email event. Nothing was scheduled.') };
    }
  }
  const direct = planRequest(message);
  // A standalone alarm draft is independent of Calendar. Only exact fresh user
  // fields carry forward; a different explicit tool or mixed task clears it.
  if (direct.kind !== 'batch' && !(direct.kind === 'clarify' && direct.content.startsWith('Please make those requests separately.'))) {
    const candidate = stepReminderDraft(message, reminderDraft, now);
    // Only a continuation of that same draft retains the Gmail binding; a new
    // explicit reminder is independent, with its own user-authored title.
    const reminderBinding = reminderDraft && !/^(?:remind me|(?:set|create|schedule) (?:an? )?(?:buddy |device |ringing )?(?:alarm|reminder))\b/i.test(text) ? sourceBinding : undefined;
    if (candidate?.kind === 'collect') return { plan: clarify(candidate.reply), reminderDraft: candidate.draft, ...(reminderBinding ? { sourceBinding: reminderBinding } : {}) };
    if (candidate?.kind === 'cancel') return { plan: clarify(candidate.reply) };
    if (candidate?.kind === 'ready') return { plan: single({ kind: 'reminder', request: text, ...(reminderBinding ? { sourceBinding: reminderBinding } : {}), deviceAlarm: { title: candidate.title, when: candidate.when, dayEnteredAt: candidate.dayEnteredAt, ...(candidate.recurrenceDays?{recurrenceDays:candidate.recurrenceDays}:{}) } }) };
  }
  if (/^(?:(?:i want to )?(?:schedule|create|add|book|arrange|set up)|i (?:have|want to))\b/i.test(text)) sourceBinding = undefined;
  const separateTasks = direct.kind === 'batch' || (direct.kind === 'clarify' && direct.content.startsWith('Please make those requests separately.'));
  if (draft && direct.kind === 'single' && (direct.command.kind !== 'calendar' || (!direct.command.eventRequest && !direct.command.draftTitle)))
    return { plan: direct };
  if (!separateTasks) {
    const step = stepEventDraft(message, draft, now);
    if (step?.kind === 'cancel') return { plan: clarify(step.reply) };
    if (step?.kind === 'collect') return { plan: clarify(step.reply), draft: step.draft, ...(sourceBinding ? { sourceBinding } : {}) };
    if (step?.kind === 'ready') {
      // Complete drafts no longer inherit state. The canonical request is
      // revalidated and separately approved by the existing Calendar router.
      return { plan: single({ kind: 'calendar', eventRequest: step.request, draftDayEnteredAt: step.dayEnteredAt, ...(sourceBinding ? { sourceBinding } : {}) }) };
    }
  }
  // A stray reminder/time fragment after a completed or expired local event
  // must not enter the general model (which can propose generic reminders).
  if (direct.kind === 'chat' && ((precedingLocal && orphanEventDateTime(message)) ||
      orphanEventOffset(message)))
    return { plan: missing() };
  return { plan: resolve(message, prior, precedingLocal) };
}

/** Reconstruct at most six instantly preceding completed user intents under the
 * conversation lock. Any intervening chat, failed run, batch, ambiguity, stale
 * turn or inconsistent marker clears the previous single-tool intent or draft. */
export function planWithContext(message: string, turns: ContextTurn[], now: Date): RequestPlan {
  let prior: Command | null = null;
  let draft: EventDraft | undefined;
  let reminderDraft: ReminderDraft | undefined;
  let precedingLocal = false;
  let result: GmailResultContext | undefined;
  let calendarPage:CalendarPageContext|undefined;
  let sourceBinding: string | undefined;
  for (const turn of turns.slice(-CONTEXT_TURNS)) {
    const age = turn.finishedAt ? +now - +turn.finishedAt : Infinity;
    if (turn.status !== 'completed' || !turn.localCommand || age < 0 || age > CONTEXT_TTL_MS) {
      prior = null; draft = undefined; reminderDraft = undefined; result = undefined; calendarPage=undefined; sourceBinding = undefined;
      precedingLocal = !!turn.localCommand;
      continue;
    }
    const step = contextualStep(turn.content, prior, draft, precedingLocal, +(turn.createdAt ?? turn.finishedAt!), result, sourceBinding, reminderDraft,calendarPage);
    const plan = step.plan;
    prior = plan.kind === 'single' && planMarker(plan) === turn.localCommand ? plan.command : null;
    draft = planMarker(plan) === turn.localCommand ? step.draft : undefined;
    reminderDraft = planMarker(plan) === turn.localCommand ? step.reminderDraft : undefined;
    sourceBinding = draft || reminderDraft ? step.sourceBinding : undefined;
    result = (turn.localCommand === 'gmail'||turn.localCommand==='agent') && turn.toolContext?.kind==='gmail' ? turn.toolContext : undefined;
    calendarPage=(turn.localCommand==='calendar'||turn.localCommand==='agent')&&turn.toolContext?.kind==='calendar-page'?turn.toolContext:undefined;
    // Older explicit named drafts used a Calendar marker. Only reconstruct a
    // matching legacy draft that would have requested details before F3.
    if (!draft && turn.localCommand === 'calendar') {
      const legacy = planRequest(turn.content);
      if (legacy.kind === 'single' && legacy.command.kind === 'calendar' && legacy.command.draftTitle && !legacy.command.eventRequest)
        draft = { title: legacy.command.draftTitle };
    }
    // F1/F2 recorded the validated route but their paraphrases may not be
    // deterministically recognized. Revalidate using user text and marker only.
    if (!prior && !draft && plan.kind !== 'single') {
      prior = recoverSemanticRead(turn.content, turn.localCommand);
      if (!prior && turn.localCommand === 'web' && (turn.toolCalls ?? 0) > 0) {
        const candidate = freshnessCandidate(turn.content);
        if (candidate) prior = { kind: 'web', query: candidate.query };
      }
    }
    precedingLocal = !!turn.localCommand;
  }
  return contextualStep(message, prior, draft, precedingLocal, +now, result, sourceBinding, reminderDraft,calendarPage).plan;
}
