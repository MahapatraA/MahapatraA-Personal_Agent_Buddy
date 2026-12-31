import { BriefingService } from '../briefings/service';
import { nextRecurringTime, recurringDescription, recurringClock } from './recurring-alarm';
import { resolveReminderTime } from './reminder-draft';
import { continuation, gmailResultContext, freshGmailContext, type GmailResultContext, type ToolResultContext, type CalendarResultContext, type CalendarPageContext, readHandle } from './tool-context';
import { historyWindow, type GmailHistory } from '../integrations/gmail-digest/history';
import { matchesHeaders, type GmailFocus, type GmailFilters, type GmailPeriod } from '../integrations/gmail-digest/filters';
import { GmailDigestService } from '../integrations/gmail-digest/service';
import { classifyDigestMessage, focusMatches, formatDigest, formatFocusedDigest } from '../integrations/gmail-digest/digest';
import { localDayStart, localDate, nextRun, validTimezone } from '../briefings/schedule';
import { CalendarService } from '../integrations/calendar/service';
import { GoogleService } from '../integrations/google/service';
import { DiscoveryService } from '../discovery/service';
import { BriefingRepository } from '../briefings/repository';
import { parseJobFields, parseMonitorRequest } from '../monitoring/command';
import { MonitoringRepository } from '../monitoring/repository';
import { sourceFingerprint } from '../monitoring/types';
import { jobsConfig } from '../jobs/config';
import { withAbort } from './abort';
import { draftDayStillCurrent } from '../integrations/calendar/draft';
import { eventRequest, normalizeEventRequest, parseEventRequest, resolveWallTime } from '../integrations/calendar/event';
import { ApprovalRepository } from '../approvals/repository';
import { getDatabase } from '../db/client';
import { calendarConnections } from '../db/schema';
import { eq } from 'drizzle-orm';
import { ApplicationRepository } from '../applications/repository';
import { NotificationService } from '../integrations/notifications/service';

export type LocalCommandKind = 'gmail' | 'calendar' | 'jobs' | 'briefing' | 'reminder' | 'web' | 'applications' | 'notifications' | 'agent';
export type LocalCommand = { kind: 'applications' } | { kind: 'notifications' } | { kind: 'reminder'; request: string; sourceBinding?: string; sourceRevision?:string;reminderSource?:{id:string;at:string}; calendarSourceBinding?: string; deviceAlarm?: { title: string; when: string; dayEnteredAt?: number; recurrenceDays?:number[] } } | { kind: 'calendar'; eventRequest?: string; sourceTitle?: string; draftTitle?: string; draftDayEnteredAt?: number; sourceBinding?: string; sourceRevision?:string;reminderSource?:{id:string;at:string}; window?: 'today' | 'tomorrow' | 'yesterday'; calendarHistory?:GmailHistory; calendarContinuation?:CalendarResultContext;pageContext?:CalendarPageContext;detailIndex?:number } | { kind: 'briefing'; fresh?: true } | { kind: 'gmail'; scope?: 'recent' | 'today' | 'unread' | 'unreadToday'; limit?: number; withinRecent?: boolean; focus?: GmailFocus; filters?: GmailFilters; period?: GmailPeriod; history?: GmailHistory; allHistory?: true; includeSender?:true; expectedBinding?:string; referenceWindow?:GmailResultContext['window']; continuation?: GmailResultContext;detail?:{context:GmailResultContext;index:number} } |
  { kind: 'jobs'; query: string; location: string; newOnly?: boolean } | { kind: 'jobs'; query: null; monitor?: string; monitorStatus?: boolean };

const clean = (value: string) => value.replace(/[\s\p{Cc}\p{Cf}]+/gu, ' ').trim();

const reminderPrefix = /^(?:please )?(?:remind me|schedule (?:a )?(?:generic )?reminder) /i;
const relativeReminder = /^in (\d{1,5}) (minutes?|mins?|hours?|hrs?)$/i;
const wallReminder = /^(?:(today|tomorrow|\d{4}-\d{2}-\d{2}) )?at (\d{1,2})(?::(\d{2}))?\s*(am|pm)?$/i;

export function parseReminderRequest(text: string, now: Date, zone: string): string | null {
  if (!reminderPrefix.test(text) || !validTimezone(zone)) return null;
  const rest = text.replace(reminderPrefix, '');
  const relative = relativeReminder.exec(rest);
  let when: Date | null;
  if (relative) when = new Date(+now + Number(relative[1]) * (/^h/i.test(relative[2]) ? 3600000 : 60000));
  else {
    const wall = wallReminder.exec(rest);
    if (!wall) return null;
    const [, day, hours, minutes, period] = wall;
    let hour = Number(hours);
    const minute = Number(minutes ?? 0);
    if (minute > 59 || (period ? hour < 1 || hour > 12 : hour > 23 || minutes === undefined)) return null;
    if (period) hour = hour % 12 + (period.toLowerCase() === 'pm' ? 12 : 0);
    const today = localDate(zone, now);
    const date = day?.toLowerCase() === 'tomorrow' ? new Date(Date.parse(today + 'T00:00:00Z') + 86400000).toISOString().slice(0, 10) :
      !day || day.toLowerCase() === 'today' ? today : day;
    when = resolveWallTime(date, hour, minute, zone);
  }
  return when && +when - +now >= 5000 && +when - +now <= 30 * 86400000 ? when.toISOString() : null;
}

// Only explicit, single-purpose commands are routed locally. Never treat tool output,
// history, model output, or an arbitrary keyword mention as permission to run a tool.
export function classifyCommand(message: string): LocalCommand | null {
  if (message.length > 350) return null;
  const text = normalizeEventRequest(clean(message).replace(/^\s*(?:hey[ ,]+)?buddy[,: ]+/i, '').replace(/[?!.,]+$/, '').trim());
  const numbered = /^(?:(?:can|could|would) you )?(?:please )?(?:summari[sz]e|summeri[sz]e|read|brief me on|give me a summary of) (?:my |the )?(?:last|latest|recent|most recent) (\d{1,3}) (?:gmails?|emails?|messages?|mails?)(?: (?:from )?today)?$/i.exec(text);
  if (/^(?:(?:can|could|would) you )?(?:please )?(?:summari[sz]e|summeri[sz]e|brief me on) (?:all (?:my )?|my all )(?:unread )?(?:gmails?|emails?|mails?|inbox)$/i.test(text))
    return { kind: 'gmail', scope: /\bunread\b/i.test(text) ? 'unread' : 'recent', allHistory: true };
  if (numbered && Number(numbered[1]) >= 1 && Number(numbered[1]) <= 25)
    return { kind: 'gmail', scope: /\btoday$/i.test(text) ? 'today' : 'recent', limit: Number(numbered[1]) };
  if (/^(?:(?:can|could|would) you )?(?:please )?(?:give me (?:a |the )?summary of|tell me (?:about|what is new in)) (?:my |the )?(?:recent |latest )?(?:gmails?|emails?|mail|inbox)$/i.test(text))
    return { kind: 'gmail', scope: 'recent' };
  if (/^(?:(?:can|could|would) you )?(?:please )?(?:summari[sz]e|summeri[sz]e|brief me on) (?:all )?(?:my )?(?:(?:today'?s|recent|latest|unread|today) ){0,2}(?:gmails?|emails?|mails?|inbox)(?: (?:from )?today)?$/i.test(text)) {
    const today = /\btoday(?:'s)?\b/i.test(text), unread = /\bunread\b/i.test(text);
    return { kind: 'gmail', scope: today ? (unread ? 'unreadToday' : 'today') : unread ? 'unread' : 'recent' };
  }
  if (/^(?:please )?(?:open|check|show|read) (?:all )?(?:my )?(?:(?:today'?s|recent|latest|unread|today) )?(?:gmail|emails?|mail)(?: today)?$/i.test(text))
    return { kind: 'gmail' };
  if (reminderPrefix.test(text) && (relativeReminder.test(text.replace(reminderPrefix, '')) || wallReminder.test(text.replace(reminderPrefix, ''))))
    return { kind: 'reminder', request: text };
  if (eventRequest.test(text) && (/\bat\s+\d/i.test(text) || /\b(?:calendar|event)\b/i.test(text)) && !/^(?:please )?schedule (?:a |an )?(?:generic )?reminder\b/i.test(text)) return { kind: 'calendar', eventRequest: text };
  if (/^(?:please )?(?:(?:open|check|show|read|list) (?:my )?(?:upcoming )?(?:calendar|schedule|events|appointments)|what(?:'s| is) on my calendar|what are my upcoming events)$/i.test(text))
    return { kind: 'calendar' };
  if (/^(?:please )?(?:generate|create|prepare) (?:a |my )?(?:fresh|new) (?:daily )?briefing$/i.test(text))
    return {kind:'briefing',fresh:true};
  if (/^(?:please )?(?:(?:show|read|give me|open|check) (?:my )?(?:latest |daily )?briefing|brief me(?: on my day)?)$/i.test(text))
    return { kind: 'briefing' };
  if (/^(?:please )?(?:(?:show|check|read) (?:my )?job monitoring(?: status)?|(?:show|read) (?:my )?latest job alerts)$/i.test(text)) return { kind: 'jobs', query: null, monitorStatus: true };
  if (/^(?:please )?(?:monitor|track|check for) .+\bjobs?\b/i.test(text)) return { kind: 'jobs', query: null, monitor: text };
  const job = /^(?:please )?(?:search|find|look for|show)(?: me)?(?: for)? (?:newly listed |new listed |new |latest |recent )?(?:jobs? (?:for|of) (.+)|(.+?) jobs?(?: in (.+))?)$/i.exec(text);
  if (job) {
    const role = job[1] ?? job[2];
    const [query, location = ''] = job[1] ? role.split(/\s+in\s+/i, 2) : [role, job[3] ?? ''];
    const fields = parseJobFields(query, location);
    if (fields) return { kind: 'jobs', ...fields, ...(/^(?:please )?(?:search|find|look for|show)(?: me)?(?: for)? (?:newly listed|new listed|new|latest|recent) /i.test(text) ? { newOnly: true } : {}) };
    return null;
  }
  if (/^(?:please )?(?:search|find|show)(?: me)?(?: for)? (?:newly listed |new listed |new |latest |recent )?jobs?$/i.test(text)) return { kind: 'jobs', query: null };
  return null;
}

type Dependencies = {
  applications: Pick<ApplicationRepository, 'list'>;
  notifications: Pick<NotificationService, 'status'>;
  gmail: Pick<GoogleService, 'status'> & Partial<Pick<GoogleService, 'currentBinding'|'read'>>;
  calendar: Pick<CalendarService, 'status' | 'list'> & Partial<Pick<CalendarService,'currentConnection'>>;
  jobs: Pick<DiscoveryService, 'status' | 'preview' | 'previewNew'>;
  monitoring: Pick<MonitoringRepository, 'settings'>;
  jobsEnabled: () => boolean;
  briefings: Pick<BriefingRepository, 'list' | 'settings'> & Partial<Pick<BriefingRepository,'freshSettings'|'sessionSnapshot'>>;
  digest: Pick<GmailDigestService, 'summarize'>;
  now: () => Date;
  connection: (userId: string) => Promise<string | null>;
  approvals: Pick<ApprovalRepository, 'propose'>;
};

function proposalTime(iso: string, zone: string) {
  return new Intl.DateTimeFormat('en-US', {
    timeZone: zone, dateStyle: 'medium', timeStyle: 'medium'
  }).format(new Date(iso));
}

const unavailable = (name: string) => name + ' is unavailable right now. Check the connection or configuration in Tools and try again.';
export class CommandRouter {
  private readonly dependencies: Dependencies;
  constructor(dependencies: Partial<Dependencies> = {}) {
    this.dependencies = { applications: new ApplicationRepository(), notifications: new NotificationService(), gmail: new GoogleService(), calendar: new CalendarService(), jobs: new DiscoveryService(),
      monitoring: new MonitoringRepository(), jobsEnabled: () => !!jobsConfig(), briefings: new BriefingRepository(), digest: new GmailDigestService(), now: () => new Date(), approvals: new ApprovalRepository(),
      connection: async userId => { const [row] = await getDatabase().select().from(calendarConnections).where(eq(calendarConnections.userId, userId)); return row?.writeAccess ? row.connectionId : null; }, ...dependencies };
  }
  async execute(command: LocalCommand, userId: string, parent?: AbortSignal, run?: { id: string; allowActions: boolean; deviceTimezone?: string; freshRevision?:string; onContext?: (context: ToolResultContext) => void }): Promise<string> {
    const broadInbox = command.kind === 'gmail' && (!!command.continuation?.window.aggregate || !!command.continuation?.window.oldestUnread || command.scope==="unread" || command.scope==="unreadToday" || (!command.continuation && !!command.scope && !command.limit));
    const timeout = AbortSignal.timeout(broadInbox ? 39_000 : 15000);
    const signal = parent ? AbortSignal.any([parent, timeout]) : timeout;
    try {
      return await withAbort(signal, async () => {
        const { gmail, calendar, jobs, briefings, digest, now } = this.dependencies;
        // A spoken wall time follows the same clock as manual Calendar entry.
        // Older clients without a device zone retain the briefing fallback.
        let settingsPromise: ReturnType<typeof briefings.settings> | undefined;
        const savedSettings = () => settingsPromise ??= briefings.settings(userId);
        const commandZone = async () => run?.deviceTimezone && validTimezone(run.deviceTimezone)
          ? run.deviceTimezone : (await savedSettings()).timezone;
        switch (command.kind) {
          case 'applications': {
            signal.throwIfAborted();
            const rows = await this.dependencies.applications.list(userId);
            const statuses = { draft: 'draft', handoff_approved: 'handoff approved', submitted_reported: 'reported submitted by you', submission_unknown: 'submission outcome unknown', submission_accepted: 'accepted by employer endpoint' };
            return ['Saved job applications (up to ten):',
              ...rows.slice(0, 10).map(row => '- ' + clean(row.job.title) + ' — ' + clean(row.job.company) + ': ' + statuses[row.status]),
              ...(!rows.length ? ['No retained applications.'] : []),
              ...(rows.length > 10 ? ['More drafts are available in Job applications.'] : []),
              'Open Job applications to review your resume and exact submission status. No application was changed or sent.'].join('\n');
          }
          case 'notifications':
            return this.dependencies.notifications.status().enabled
              ? 'Push is configured on the backend. Open Notifications to check this device’s registration and permission or send a test. No notification was sent.'
              : 'Push is not configured on the backend. Open Notifications for setup status. No notification was sent.';
          case 'reminder': {
            if (!run?.allowActions) return 'Enable action proposals in chat Options and repeat the request. No reminder was scheduled.';
            if (command.sourceBinding && await gmail.currentBinding?.(userId) !== command.sourceBinding)
              return 'The original Gmail connection changed. Start with a fresh inbox digest. No alarm was scheduled.';
            if(command.calendarSourceBinding && await calendar.currentConnection?.(userId)!==command.calendarSourceBinding)
              return 'The original Calendar connection changed. No alarm was scheduled.';
            const zone = await commandZone();
            if (command.deviceAlarm) {
              const { title, when, dayEnteredAt, recurrenceDays } = command.deviceAlarm;
              const clock=recurrenceDays?recurringClock(when):null;
              const recurrence=recurrenceDays && clock?{zone,time:clock,days:recurrenceDays}:undefined;
              const scheduledAt = recurrenceDays ? (recurrence?nextRecurringTime(recurrence,new Date(+now()+5000))?.toISOString():null) : resolveReminderTime(when, now(), zone, dayEnteredAt);
              if (!scheduledAt) return 'Choose an unambiguous future alarm time within 30 days (at least 5 seconds away). Time zone: ' + zone + '. Nothing was scheduled.';
              signal.throwIfAborted();
              if(command.sourceBinding||command.calendarSourceBinding||command.reminderSource)await this.dependencies.approvals.propose(userId,run.id,'device-reminder','schedule_reminder',{scheduledAt,deviceAlarm:{title,...(recurrence?{recurrence}:{})}},undefined,{gmail:command.sourceBinding,calendar:command.calendarSourceBinding,...(command.reminderSource?{reminder:command.reminderSource}:{}),...(command.sourceRevision?{revision:command.sourceRevision}:{})});
              else await this.dependencies.approvals.propose(userId, run.id, 'device-reminder', 'schedule_reminder', { scheduledAt, deviceAlarm: {title,...(recurrence?{recurrence}:{})} });
              return 'Buddy alarm proposal: ' + title + ' — ' + proposalTime(scheduledAt, zone) + ' (' + zone + ')' + (recurrence?' — repeats '+recurringDescription(recurrence):'') + '. Review and approve on your Android phone to register a local ringing alarm. No alarm was scheduled yet.';
            }
            if (!this.dependencies.jobsEnabled()) return 'Background scheduling is unavailable. No reminder was scheduled.';
            const scheduledAt = parseReminderRequest(command.request, now(), zone);
            if (!scheduledAt) return 'Choose an unambiguous future time within 30 days, for example: Remind me in 30 minutes. Time zone: ' + zone + ' (device or Daily briefing fallback).';
            signal.throwIfAborted();
            await this.dependencies.approvals.propose(userId, run.id, 'generic-reminder', 'schedule_reminder', { scheduledAt });
            return 'Generic reminder proposal ready: ' + proposalTime(scheduledAt, zone) + '. Time zone: ' + zone + '. Review in Approvals. No reminder has been scheduled. Notification delivery requires configured push and device permission.';
          }
          case 'gmail': {
            const status = await gmail.status(userId);
            if (!status.configured) return 'Gmail is not configured on the backend. Open Gmail in Tools to check setup.';
            if (!status.connected) return 'Connect your chosen Gmail account in Tools first. No emails were accessed.';
            if(command.detail){
              const {context,index}=command.detail, handle=context.refs?.[index];
              if(!handle?.id||!gmail.read||!gmail.currentBinding||await gmail.currentBinding(userId)!==context.bindingId)return 'The selected email is no longer available or authorized. Repeat the inbox query.';
              const mail=await gmail.read(userId,handle.id,signal,context.bindingId,true);
              signal.throwIfAborted();
              if(await gmail.currentBinding(userId)!==context.bindingId||mail.id!==handle.id||mail.internalDate===undefined||mail.internalDate<Date.parse(context.window.from)||mail.internalDate>=Date.parse(context.window.to)||context.window.unreadOnly&&!mail.labelIds?.includes('UNREAD')||context.window.filters&&!matchesHeaders(mail,context.window.filters))return 'That email no longer matches the authorized result. Repeat the inbox query.';
              const item=classifyDigestMessage({id:mail.id,subject:mail.subject,snippet:mail.text||mail.snippet});
              if(context.focus&&!focusMatches(item,context.focus))return 'That email no longer matches the original topic. Repeat the inbox query.';
              const refreshed=gmailResultContext({from:context.window.from,to:context.window.to,scanned:1,complete:true,counts:{career:0,action:0,security:0,finance:0,updates:0,other:0},highlights:[item],bindingId:context.bindingId},{from:new Date(context.window.from),to:new Date(context.window.to)});
              run?.onContext?.({...context,events:context.events.map((c,i)=>i===index?refreshed?.events[0]??[]:c),selected:index});
              return item.subject+(item.excerpt?' — '+item.excerpt:'')+'. Read-only; check the original message before acting.';
            }
            if (command.continuation) {
              const context = command.continuation;
              const window = continuation(context);
              if (!window) return 'No further Gmail page is available for that search. Start a fresh inbox request.';
              const guard=run?.freshRevision?async()=>{const current=await briefings.freshSettings?.(userId);return !!current?.includeGmail&&current.revision===run.freshRevision;}:undefined;
              const summary = await digest.summarize(userId, { ...window, ...(context.focus ? { focus: context.focus } : {}) }, signal,...(guard?[guard]:[]));
              signal.throwIfAborted();
              const result = gmailResultContext(summary, window, context.focus, context.totals);
              if (result) run?.onContext?.(run?.freshRevision?freshGmailContext(result,summary,run.freshRevision):result);
              return (result?.totals ? 'Combined review across batches: ' + result.totals.scanned + ' messages; ' + Object.entries(result.totals.counts).filter(([, n]) => n > 0).map(([k,n]) => k + ': ' + n).join(', ') + '. ' + (result.totals.matched === undefined ? '' : result.totals.matched + ' matching messages. ') + (result.totals.actionCount ?? 0) + ' possible action requests. ' + (summary.complete ? 'Reached the final page.' : 'More pages may exist.') + ' Counts may overlap if the inbox changed during pagination. Highlights below are from this batch.\n' : '') + 'Next batch of the same scoped inbox search (' + context.window.from + ' to ' + context.window.to + ' UTC). Gmail results can change between pages.\n' +
                (context.focus ? formatFocusedDigest(summary, context.focus,!!run?.onContext) : formatDigest(summary,!!run?.onContext)) +
                (result?.next && run?.onContext ? '\nSay “More emails” to continue this search.' : '');
            }
            if (!command.scope) return 'Gmail is connected. Say “summarise my recent emails” to request a private inbox digest, or open Gmail. No email contents were accessed or shared.';
            const instant = now();
            const today = command.scope === 'today' || command.scope === 'unreadToday';
            const unread = command.scope === 'unread' || command.scope === 'unreadToday';
            const timezone = today || command.period === 'yesterday' || command.history ? await commandZone() : 'UTC';
            const latest = command.referenceWindow ? !!command.referenceWindow.latest : (!!command.limit || command.allHistory === true) && !today && !command.withinRecent && !command.period && !command.history;
            const historical = command.history ? historyWindow(command.history, instant, timezone) : undefined;
            if (command.history && !historical) return 'Choose a valid past or current date range since 1970. Dates use ' + timezone + '. No email was accessed.';
            const to = command.referenceWindow ? new Date(command.referenceWindow.to) : historical?.to ?? (command.period === 'yesterday' ? localDayStart(timezone, instant) : instant);
            const from = command.referenceWindow ? new Date(command.referenceWindow.from) : historical?.from ?? (latest ? new Date(0) : command.period === 'yesterday' ? localDayStart(timezone, new Date(+to - 1)) :
              today ? localDayStart(timezone, to) : new Date(+to - (command.period === 'week' ? 7 : 1) * 86400000));
            signal.throwIfAborted();
            const oldestUnread=unread;
            const aggregate = !command.limit&&!oldestUnread;
            let unreadBatch=10;
            if(oldestUnread){try{unreadBatch=(await savedSettings()).incrementalGmailBatch??10;}catch{/* optional configuration unavailable, bounded default */}}
            const window = { from, to, unreadOnly: unread, presentationLimit:10, ...(command.expectedBinding?{expectedBinding:command.expectedBinding}:{}), ...(command.includeSender?{includeSender:true as const}:{}),
              ...(aggregate ? { aggregate: true as const } : {}),
              ...(oldestUnread ? {oldestUnread:true as const,limit:Math.min(command.limit??unreadBatch,10)} : {}),
              ...(command.limit || latest ? { ...(!oldestUnread?{limit:command.limit??(aggregate?250:25)}:{}), ...(latest ? { latest: true } : {}) } : {}),
              ...(command.history || command.referenceWindow?.historical ? { historical: true as const } : command.period === 'week'||command.referenceWindow?.periodDays===7 ? { periodDays: 7 as const } : {}),
              ...(command.filters ? { filters: command.filters } : {}) };
            const guard=run?.freshRevision?async()=>{const current=await briefings.freshSettings?.(userId);return !!current?.includeGmail&&current.revision===run.freshRevision;}:undefined;
            const summary = await digest.summarize(userId, { ...window, ...(command.focus ? { focus: command.focus } : {}) }, signal,...(guard?[guard]:[]));
            signal.throwIfAborted();
            const result = gmailResultContext(summary, window, command.focus);
            if (result) run?.onContext?.(run?.freshRevision?freshGmailContext(result,summary,run.freshRevision):result);
            const label = command.referenceWindow ? 'Original query window '+from.toISOString()+' to '+to.toISOString()+' UTC' : latest ? (unread ? 'Unread inbox' : 'Inbox') + ' (no date restriction)' : today ? (unread ? 'Unread inbox today (' : 'Today (') + timezone + ')' :
              (unread ? 'Unread inbox, ' : 'Inbox, ') + (historical ? historical.label : command.period === 'yesterday' ? 'yesterday (' + timezone + ')' : command.period === 'week' ? 'last 7 days' : 'last 24 hours');
            const filterLabel = command.filters ? ' · ' + [command.filters.sender ? 'From ' + command.filters.sender : '', command.filters.subject ? 'Subject contains “' + command.filters.subject + '”' : ''].filter(Boolean).join(' · ') : '';
            return (oldestUnread?'Oldest unread batch (up to '+Math.min(command.limit??unreadBatch,10)+'); ':command.limit ? 'Up to ' + command.limit + ' messages in Gmail result order · ' : '') + label + filterLabel + '\n' +
              (command.focus ? formatFocusedDigest(summary, command.focus,!!run?.onContext) : formatDigest(summary,!!run?.onContext)) +
              (result?.next && run?.onContext ? '\nSay “More emails” to continue this search.' : '');
          }
          case 'calendar': {
            const status = await calendar.status(userId);
            if (!status.configured || !status.connected) return 'Calendar is not connected or configured. Open Calendar in Tools to connect your account.';
            if (command.draftTitle && !command.eventRequest) {
              return 'To propose the event “' + command.draftTitle + '”, tell me the date, start time and reminder, for example: Tomorrow at 6 pm, remind me 15 minutes before. Enable action proposals for that next request. No event was created.';
            }
            if (command.eventRequest) {
              if (!run?.allowActions) return command.draftDayEnteredAt !== undefined
                ? 'Enable action proposals in chat Options and repeat the complete event request (check the date): ' + command.eventRequest + '. No event was created.'
                : 'Enable action proposals in chat Options and repeat the request. No event was created.';
              if (command.sourceBinding && await gmail.currentBinding?.(userId) !== command.sourceBinding)
                return 'The original Gmail connection changed. Start with a fresh inbox digest and verify the email. No event was created.';
              if (!status.writeAccess) return 'Calendar writing requires separate authorization. Open Calendar in Tools to check write access. No event was created.';
              const connectionId = await this.dependencies.connection(userId);
              if (!connectionId) return 'Reconnect Calendar with event creation permission.';
              const zone = await commandZone();
              const current = now();
              if (!draftDayStillCurrent(command.eventRequest, command.draftDayEnteredAt, current, zone))
                return 'The local date changed while we were collecting details. Please state the event again with an explicit date. No event was created.';
              const event = parseEventRequest(command.eventRequest, current, zone, connectionId);
              if(event&&command.sourceTitle)event.title=command.sourceTitle;
              if (!event) return 'Use a future, unambiguous date/time and reminder, for example: Schedule OA tomorrow at 6 pm remind me 15 minutes before. Time zone: ' + zone + ' (device time zone when available; otherwise Daily briefing). No event was created.';
              signal.throwIfAborted();
              if(command.sourceBinding||command.reminderSource)await this.dependencies.approvals.propose(userId,run.id,'calendar-event','calendar_create',event,undefined,{gmail:command.sourceBinding,...(command.reminderSource?{reminder:command.reminderSource}:{}),...(command.sourceRevision?{revision:command.sourceRevision}:{})});
              else await this.dependencies.approvals.propose(userId, run.id, 'calendar-event', 'calendar_create', event);
              return 'Calendar proposal ready: ' + event.title + '\nStart: ' + proposalTime(event.start, zone) + '\nEnd: ' + proposalTime(event.end, zone) + '\nTime zone: ' + zone +
                '\nReminder: ' + event.reminderMinutes + ' minutes before (' + proposalTime(new Date(Date.parse(event.start) - event.reminderMinutes * 60000).toISOString(), zone) + ') via Google Calendar. Review the exact proposal in Approvals, where you can also choose a Buddy device alarm. No event has been created.';
            }
            signal.throwIfAborted();
            const current = now();
            let from = current, to = new Date(current.getTime() + 7 * 86400000);
            let label = 'Upcoming calendar events (next seven days):';
            if(command.pageContext){
              const saved=command.pageContext.window;
              from=new Date(saved.from);to=new Date(saved.to);label=saved.label;
            }else if(command.calendarContinuation){
              const saved=command.calendarContinuation.fresh.window;
              from=new Date(saved.from);to=new Date(saved.to);label=saved.label;
            }else if(command.calendarHistory){
              const zone=await commandZone(),window=historyWindow(command.calendarHistory,current,zone);
              if(!window||+window.to-+window.from>31*86400000)return 'Choose a valid past Calendar date range of up to 31 days. No events were read.';
              from=window.from;to=window.to;label='Calendar events for '+window.label+':';
            }else if (command.window) {
              const zone = await commandZone();
              const today = localDayStart(zone, current);
              const tomorrow = nextRun('00:00', zone, current);
              from = command.window === 'yesterday'?localDayStart(zone,new Date(+today-1)):command.window === 'today' ? today : tomorrow;
              to = command.window === 'yesterday'?today:command.window === 'today' ? tomorrow : nextRun('00:00', zone, tomorrow);
              label = 'Calendar events for ' + command.window + ' (' + localDate(zone, from) + ', ' + zone + '):';
            }
            signal.throwIfAborted();
            const binding=run?.onContext?await calendar.currentConnection?.(userId):undefined;
            if(command.pageContext&&(!binding||binding!==command.pageContext.bindingId))return 'Calendar authorization changed. Repeat the query.';
            if(command.calendarContinuation&&binding!==command.calendarContinuation.bindingId)return 'Calendar authorization changed. No events returned.';
            const pageToken=command.pageContext?(command.detailIndex!==undefined?command.pageContext.window.page:command.pageContext.window.next??undefined):command.calendarContinuation?.fresh.window.next??undefined;
            const page = await calendar.list(userId, from, to, pageToken, signal);
            signal.throwIfAborted();
            if(command.pageContext&&await calendar.currentConnection?.(userId)!==binding)return 'Calendar authorization changed. Repeat the query.';
            if(command.pageContext&&command.detailIndex!==undefined){
              const id=command.pageContext.refs[command.detailIndex]?.id,event=page.items.find(e=>e.id===id);
              if(!id||!event)return 'That Calendar event is no longer in this result. Repeat the query.';
              run?.onContext?.({...command.pageContext,times:command.pageContext.times?.map((t,i)=>i===command.detailIndex?{start:event.start,allDay:event.allDay}:t),selected:command.detailIndex});
              return clean(event.title)+' — '+event.start+' to '+event.end+(event.allDay?' (all day)':'')+'. Read-only.';
            }
            if(run?.freshRevision){
              if(!binding||await calendar.currentConnection?.(userId)!==binding)return 'Calendar authorization changed. No events returned.';
              run.onContext?.({kind:'calendar',bindingId:binding,fresh:{revision:run.freshRevision,events:page.items.slice(0,10),truncated:!!page.nextPageToken,window:{from:from.toISOString(),to:to.toISOString(),label,next:page.nextPageToken}}});
            }
            else if(binding&&run?.onContext){
              if(await calendar.currentConnection?.(userId)!==binding)return 'Calendar authorization changed. Repeat the query.';
              run.onContext({kind:'calendar-page',bindingId:binding,refs:page.items.map(e=>readHandle(binding,e.id,e.title)),times:page.items.map(e=>({start:e.start,allDay:e.allDay})),window:{from:from.toISOString(),to:to.toISOString(),label,page:pageToken,next:page.nextPageToken}});
            }
            const lines = page.items.map((event,index) => (run?.onContext?(index+1)+'. ':'- ') + (clean(event.title) || 'Untitled event') + ' — ' + event.start + (event.allDay ? ' (all day)' : ''));
            return [label, ...lines,
              ...(lines.length ? [] : [page.nextPageToken ? 'No events on this page.' : 'No upcoming events returned.']),
              ...(page.nextPageToken ? [run?.onContext?'More events may be available. Say “More events” for the next page.':'More events may be available. Open Calendar for the next page.'] : []),
              'Read-only; event data was not sent to the AI provider.'].join('\n');
          }
          case 'jobs': {
            if (command.query === null && command.monitorStatus) {
              const settings = await this.dependencies.monitoring.settings(userId);
              if (!settings.enabled) return 'Job monitoring is disabled. Open Job monitoring in Tools to configure it.';
              const configured = jobs.status();
              const active = configured.configured && this.dependencies.jobsEnabled() && settings.sourceFingerprint === sourceFingerprint(configured.sources);
              return ['Job monitoring: ' + (active ? 'enabled' : 'paused; check configuration or authorize current boards and matching rules again'),
                'Role: ' + settings.query + ' | Location: ' + (settings.location || 'Any'),
                'Daily at ' + settings.time + ' (' + settings.timezone + ')',
                'Notifications: ' + (settings.push ? 'generic push enabled' : 'off'),
                ...(settings.lastRun ? ['Last search: ' + settings.lastRun.completedAt + ' — ' + settings.lastRun.newCount + ' newly saved.', ...settings.lastRun.sources.map(s => clean(s.company) + ': ' + s.status), 'Notification: ' + settings.lastRun.notification] : ['No completed search yet.']),
                'Open Job monitoring or Discover jobs for details. No search was started.'].join('\n');
            }
            if (command.query === null && command.monitor) {
              if (!run?.allowActions) return 'Enable action proposals in chat Options and repeat the request. No monitoring schedule was changed.';
              const fields = parseMonitorRequest(command.monitor);
              if (!fields) return 'Say “Monitor backend engineer jobs in Bengaluru daily at 08:00 and notify me.” Omit “and notify me” to disable notifications. No schedule was changed.';
              const configured = jobs.status();
              if (!configured.configured || !this.dependencies.jobsEnabled()) return 'Job sources or background scheduling are unavailable.';
              const timezone = await commandZone();
              signal.throwIfAborted();
              await this.dependencies.approvals.propose(userId, run.id, 'job-monitor', 'job_monitor_configure', {
                ...fields, timezone, sourceFingerprint: sourceFingerprint(configured.sources), sources: configured.sources
              });
              return 'Daily monitoring proposal: ' + fields.query + ' | ' + (fields.location || 'Any location') + ' at ' + fields.time + ' (' + timezone + '). ' +
                (fields.push ? 'Generic push for newly saved matches. ' : 'No push. ') +
                'Boards: ' + configured.sources.map(s => clean(s.company)).join(', ') + '. Review in Approvals; this replaces the existing schedule only after approval. No schedule was changed.';
            }
            if (command.query === null) return 'Tell me a role and optional location, for example: Find software engineer jobs in Bengaluru, or reply “For software engineer in Bengaluru”.';
            if (!jobs.status().configured) return 'Job sources are not configured on the backend. Open Discover jobs in Tools.';
            signal.throwIfAborted();
            const filters = { query: command.query, location: command.location };
            const result = command.newOnly ? await jobs.previewNew(userId, filters) : await jobs.preview(filters);
            if (result.sources.length && result.sources.every(source => source.status === 'unavailable')) {
              return 'Configured job boards could not be reached. No reliable search results are available. Try again later.';
            }
            const partial = result.truncated || result.sources.some(source => source.status !== 'available');
            const lines = result.items.slice(0, 5).map(job => '- ' + clean(job.title) + ' — ' + clean(job.company) + ' (' + clean(job.location) + ')\n  ' + job.url);
            return [command.newOnly ? 'Matches not in your retained saved history (up to five):' : 'Matching public career-board listings (up to five):', ...lines,
              ...(lines.length ? [] : ['No matches returned from the configured sources.']),
              ...(partial || result.items.length > 5 ? ['Results are limited or some sources were unavailable.'] : []),
              'Ranked by local role/location relevance. Listings were observed through configured boards; publication dates and continued availability are not verified. A new-to-history match may be an older posting. Open Discover jobs to save matches. No applications or notifications were sent.'].join('\n');
          }
          case 'briefing': {
            let latest = command.fresh && run?.id ? await new BriefingService().fresh(userId,run.id) : (await briefings.list(userId))[0];
            if (!latest) return 'No saved daily briefing yet. Open Daily briefing in Tools to configure or review scheduling.';
            if(briefings.sessionSnapshot){
              const key={day:latest.localDate,slot:latest.slot};
              const row=await briefings.sessionSnapshot(userId,key);
              if(!row||+row.snapshot.generatedAt!==+latest.generatedAt)return 'That briefing is no longer authorized. Request a fresh briefing.';
              const {access,snapshot}=row;
              run?.onContext?.({kind:'saved-briefing',...key,generated:+snapshot.generatedAt,revision:row.revision,gmail:access.gmail?row.binding??undefined:undefined,calendar:access.calendar?row.calendarBinding:undefined});
              latest={...snapshot,
                ...(!access.gmail?{sourceStatus:'unavailable' as const,gmailDigest:null,emails:[]}:{}),
                ...(!access.calendar?{calendarStatus:'unavailable' as const,events:[],calendarTruncated:false}:{}),
                ...(!access.reminders?{reminders:[]}:{}),...(!access.jobs?{jobsStatus:'unavailable' as const,jobs:[]}:{} )};
            }
            return [
              ...(latest.reminders??[]).map(r=>'Buddy reminder — '+r.at),
              (command.fresh ? 'Fresh briefing: ' : 'Latest saved briefing: ') + latest.localDate + (latest.slot && latest.slot !== 'legacy' ? ' at ' + latest.slot : '') + '.',
              latest.gmailDigest ? formatDigest(latest.gmailDigest,true) : 'Gmail status: ' + latest.sourceStatus + '.',
              ...(!latest.gmailDigest && latest.sourceStatus === 'available' ? [
                'Selected saved headers only (not a full inbox digest):', ...latest.emails.map(email => '- ' + classifyDigestMessage({ id: email.id, subject: email.subject, snippet: '' }).subject)
              ] : []),
              'Calendar status: ' + latest.calendarStatus + '.',
              ...(latest.calendarStatus === 'available' ? (latest.events ?? []).map(event => '- ' + (clean(event.title) || 'Untitled event') + ' — ' + event.start) : []),
              ...(latest.calendarTruncated ? ['More events may be available.'] : []),
              ...(latest.jobsStatus === 'available' ? ['Recently saved jobs (not verified open):', ...(latest.jobs ?? []).map(job => '- ' + clean(job.title) + ' at ' + clean(job.company))] : latest.jobsStatus === 'unavailable' ? ['Saved jobs unavailable.'] : []),
              command.fresh ? 'Open Daily briefing on the unlocked phone for local calls and alarms.' : 'Open Daily briefing for the stored details. No new briefing was generated.'
            ].join('\n');
          }
        }
      });
    } catch {
      parent?.throwIfAborted();
      return unavailable({ gmail: 'Gmail', calendar: 'Calendar', jobs: 'Job discovery', briefing: 'Daily briefing', reminder: 'Reminder scheduling', applications: 'Job applications', notifications: 'Notifications' }[command.kind]);
    }
  }
}
