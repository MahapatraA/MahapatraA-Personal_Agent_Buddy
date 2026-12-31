import { publicFollowup } from '../agents/context';
import { contextualText,parseEmailActionRequest } from '../briefings/reference';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { createAIProvider } from '../ai/provider.factory';
import type { AIMessage, AIProvider } from '../ai/types';
import { HttpError, unauthorized } from '../errors/http-error';
import { isActiveSession } from '../services/session.service';
import type { Transaction } from '../db/client';
import { hasActiveRefreshFamily } from '../repositories/refresh-token.repository';
import { draftDayStillCurrent, orphanEventOffset, stepEventDraft, type EventDraft } from '../integrations/calendar/draft';
import { nextRecurringTime, recurringClock, recurringDescription, type RecurringRule } from '../agents/recurring-alarm';
import { stepReminderDraft, resolveReminderTime, type ReminderDraft } from '../agents/reminder-draft';
import { CalendarService } from '../integrations/calendar/service';
import { WebSearchService } from '../integrations/web-search/service';
import { classifyWebCommand, freshnessCandidate } from '../integrations/web-search/command';
import { classifyFreshness } from '../integrations/web-search/freshness';
import { eventCancellation, eventConfirmation, reminderConfirmation, eventPreview, isEventRequest, noLockedTools, pendingVoiceEvent, validLockedTools, type LockedTools, type LockedReply, type PendingVoiceEvent } from './locked-tools';

import { PrivateVoiceAuthorization, PRIVATE_TURNS, type PrivateRegistration } from './private-authorization';
import { PrivateReadService, type PrivateReadContext } from './private-read';

const MAX_SESSIONS = 1000;
const MAX_TURNS = 12;
const hash = (token: string) => createHash('sha256').update(token).digest('hex');
const tokenPattern = /^[A-Za-z0-9_-]{43}$/;
const unlockReply = 'Please unlock Buddy to use personal information or perform an action.';

export interface VoiceLeaseOptions { autoRearm: boolean; minutes: number; chargingOnly: boolean; tools?: LockedTools; privateReads?: PrivateRegistration }
const defaultOptions: VoiceLeaseOptions = { autoRearm: false, minutes: 15, chargingOnly: false };
export function validVoiceLease(options: VoiceLeaseOptions): boolean {
  if (options.tools && !validLockedTools(options.tools)) return false;
  return options.autoRearm
    ? (options.chargingOnly ? [15, 60, 240, 480] : [15, 30, 60, 120, 240, 480]).includes(options.minutes)
    : options.minutes === 15;
}
interface Lease {
  publicSearch?:{query:string;until:number};
  privateTimer?: ReturnType<typeof setTimeout>; privateAuth?: PrivateVoiceAuthorization; privateContext: PrivateReadContext; privateTurns: number;
  owner: string; family: string; expires: number; turns: number; conversationTurns: number; maxTurns: number; resets: number; autoRearm: boolean; busy: boolean; history: AIMessage[]; tools: LockedTools; pending?: PendingVoiceEvent; draft?: { fields: EventDraft; expires: number }; pendingReminder?: { id: string; title: string; at: number; expires: number; recurrence?:RecurringRule }; reminderDraft?: { fields: ReminderDraft; expires: number }; reminderAttempts: number; calendarAttempts: number; webAttempts: number; timer?: ReturnType<typeof setTimeout>; abort?: AbortController;
}

/** Explicit account reads must not be interpreted as draft fragments or sent
 * to a public model/web provider, even when another scoped tool is enabled. */
export function privateReadRequest(text: string): boolean {
  return /^(?:(?:hey )?buddy[,: ]+)?(?:what|which|how many|any|do i have any) (?:unread |recent |new )?e-?mails?\b/i.test(text) || /\b(?:what|when|which|where|how many|read|check|list|show|fetch|tell me|summari[sz]e)\b.{0,50}\b(?:my|our) (?:[\w-]+ ){0,3}(?:calendar|schedule|e-?mails?|events?|meetings?|appointments?|reminders?|alarms?|memories|missed calls?)\b/i.test(text) || /^\s*(?:(?:hey )?buddy[,: ]+)?(?:(?:can|could|would) you )?(?:please )?(?:read(?: me)?|check|list|show(?: me)?|summari[sz]e|fetch|find|search(?: for)?)\s+(?:my |the )?(?:(?:recent|pending|upcoming|saved|unread|all|interview|assessment|important|today) ){0,3}(?:gmail|inbox|calendar|e-?mails?|meetings?|appointments?|events?|reminders?|alarms?|memories|missed calls?)\b/i.test(text) || /\b(?:unread (?:e-?mails?|messages?)|missed calls?|who called me|(?:what|when|where|which) (?:is |are |will be )?my next (?:meeting|appointment|interview|event|alarm|reminder)|(?:what|when|where|which|how many) (?:[\w-]+ ){0,5}(?:my|our) (?:calendar|schedule|appointments?|reminders?|alarms?|contacts?|emails?|messages?)|(?:alarms|reminders|events|meetings|appointments) (?:do i have|are pending|are scheduled)|my (?:saved )?memories|my (?:daily )?briefing|my inbox|my gmail)\b/i.test(text) ||
    /\b(?:read|check|list|show|fetch|summari[sz]e|tell me about|search)\b.{0,80}\b(?:my|the|second|first|other)\s+(?:[\w-]+\s+){0,3}(?:e-?mails?|inbox|calendar|contacts?|reminders?|alarms?|messages?)\b/i.test(text);
}
export function requiresUnlock(text: string): boolean {
  return privateReadRequest(text) ||
    /\b(?:my|our|someone.s)\s+(?:[\w-]+\s+){0,2}(?:emails?|gmails?|mail|inbox|calendar|schedule|events?|appointments?|contacts?|messages?|passwords?|accounts?|resume|applications?|briefing|memories|data|files?)\b/i.test(text) ||
    /^(?:(?:hey )?buddy[,: ]+)?(?:(?:can|could|would) you\s+)?(?:please\s+)?(?:call|dial|text|email|send|forward|delete|schedule|book|remind|set|cancel|change|move|update|reschedule|confirm alarm|apply|submit|monitor|track|open|read|summari[sz]e|summeri[sz]e)\b/i.test(text);
}

/** Ephemeral, purpose-limited bearer grants. No chat repository, unrestricted tools, memory,
 * Google credentials or general API access. A restart invalidates all grants. */
export class LockedVoiceService {
  private readonly leases = new Map<string, Lease>();
  constructor(
    private readonly provider: () => AIProvider = createAIProvider,
    private readonly active: (owner: string, family: string, tx?: Transaction) => Promise<boolean> = (owner, family, tx) =>
      tx ? hasActiveRefreshFamily(tx, owner, family, new Date()) : isActiveSession(owner, family),
    private readonly now: () => number = Date.now,
    private readonly calendar: Pick<CalendarService, 'previewVoice' | 'createVoice'> = new CalendarService(),
    private readonly web: Pick<WebSearchService, 'answer'> = new WebSearchService(provider),
    private readonly privateRead = new PrivateReadService()
  ) {}
  private remove(key: string) {
    const lease = this.leases.get(key);
    if (!lease) return;
    this.leases.delete(key);
    if (lease.timer) clearTimeout(lease.timer);
    lease.abort?.abort();
    lease.history = [];
    if (lease.privateTimer) clearTimeout(lease.privateTimer);
    lease.privateAuth?.clear(); lease.privateContext = {}; lease.publicSearch=undefined;
    lease.pending = undefined;
    lease.draft = undefined; lease.reminderDraft = undefined; lease.pendingReminder = undefined;
  }
  private sweep() {
    for (const [key, lease] of this.leases) if (lease.expires <= this.now()) this.remove(key);
  }
  issue(owner: string, family: string, options = defaultOptions) {
    if (!validVoiceLease(options)) throw new HttpError(400, 'Invalid voice duration.');
    const privateAuth = options.privateReads ? new PrivateVoiceAuthorization(options.privateReads) : undefined;
    if (privateAuth && !options.tools) throw new HttpError(400, 'Private voice requires a timezone.');
    const ttl = options.minutes * 60_000;
    const maxTurns = options.autoRearm ? Math.min(120, options.minutes * 2) : MAX_TURNS;
    this.sweep();
    // Only one public voice lease per account. A new arm replaces the old one.
    for (const [key, lease] of this.leases) if (lease.owner === owner) this.remove(key);
    if (this.leases.size >= MAX_SESSIONS) throw new HttpError(429, 'Voice capacity reached.');
    const token = randomBytes(32).toString('base64url');
    const key = hash(token);
    const timer = setTimeout(() => this.remove(key), ttl);
    timer.unref();
    this.leases.set(key, { owner, family, expires: this.now() + ttl, turns: 0, conversationTurns: 0, maxTurns, resets: 0, autoRearm: options.autoRearm, busy: false, history: [], tools: { ...(options.tools ?? noLockedTools) }, reminderAttempts: 0, calendarAttempts: 0, webAttempts: 0, privateAuth, privateContext: {}, privateTurns: 0, timer });
    return { token, expiresInSeconds: ttl / 1000 };
  }
  revokeConsent(owner:string,family:string,scope:'actions'|'memory') {
    for(const [key,lease] of this.leases){
      if(lease.owner!==owner||lease.family!==family)continue;
      if(scope==='memory'?lease.privateAuth?.scopes.has('memory'):
        lease.privateAuth?.alarmEdits||lease.tools.calendar||lease.tools.reminders)this.remove(key);
    }
  }
  revoke(token: string) {
    if (tokenPattern.test(token)) this.remove(hash(token));
  }
  async resetConversation(token: string, resumePublicAfterCall = false): Promise<void> {
    this.sweep();
    const key = tokenPattern.test(token) ? hash(token) : '';
    const lease = this.leases.get(key);
    if (!lease || !lease.autoRearm) throw unauthorized();
    if (lease.busy || lease.turns >= lease.maxTurns || lease.resets >= 120 || resumePublicAfterCall && lease.conversationTurns >= MAX_TURNS) throw new HttpError(429, 'Voice session limit reached.');
    lease.busy = true;
    try {
      if (!await this.active(lease.owner, lease.family) || this.leases.get(key) !== lease || lease.expires <= this.now()) {
        this.remove(key); throw unauthorized();
      }
      // Preserve only the existing bounded public general-chat history on a
      // post-call restart. All drafts, approvals and private context are cleared.
      if (!resumePublicAfterCall) lease.history = [];
      lease.pending = undefined;
      lease.draft = undefined;
      lease.reminderDraft = undefined; lease.pendingReminder = undefined;
      if (lease.privateTimer) clearTimeout(lease.privateTimer);
      lease.privateAuth?.clear(); lease.privateContext = {}; lease.publicSearch=undefined; lease.privateTurns = 0;
      if (!resumePublicAfterCall) lease.conversationTurns = 0;
      lease.resets++;
    } finally { lease.busy = false; }
  }
  private async withPrivate<T>(token: string, run: (lease: Lease, auth: PrivateVoiceAuthorization, check: () => Promise<void>) => Promise<T>): Promise<T> {
    this.sweep();
    const key = tokenPattern.test(token) ? hash(token) : '';
    const lease = this.leases.get(key);
    if (!lease?.privateAuth) throw unauthorized();
    if (lease.busy || lease.turns >= lease.maxTurns || lease.conversationTurns >= MAX_TURNS) throw new HttpError(429, 'Voice session limit reached.');
    lease.busy = true;
    const current = () => this.leases.get(key) === lease && lease.expires > this.now();
    const check = async () => {
      if (!current() || !await this.active(lease.owner, lease.family) || !current()) {
        this.remove(key); throw unauthorized();
      }
    };
    try { await check(); return await run(lease, lease.privateAuth, check); }
    finally { lease.busy = false; lease.abort = undefined; }
  }
  private clearPrivateContext(lease: Lease) {
    lease.history = []; lease.pending = undefined; lease.draft = undefined;
    lease.reminderDraft = undefined; lease.pendingReminder = undefined;
    if (lease.privateTimer) clearTimeout(lease.privateTimer);
    lease.privateContext = {}; lease.publicSearch=undefined; lease.privateTurns = 0;
  }
  privateChallenge(token: string) {
    return this.withPrivate(token, async (lease, auth) => {
      this.clearPrivateContext(lease);
      return auth.challenge(this.now(), lease.expires);
    });
  }
  authorizePrivate(token: string, nonce: string, proof: string) {
    return this.withPrivate(token, async (lease, auth) => {
      this.clearPrivateContext(lease);
      const result = auth.authorize(token, nonce, proof, this.now(), lease.expires);
      // Drop private data at the private deadline even if no further utterance arrives.
      lease.privateTimer = setTimeout(() => {
        lease.privateContext = {}; lease.publicSearch=undefined;
        lease.abort?.abort();
      }, result.expiresInSeconds * 1000);
      lease.privateTimer.unref();
      return result;
    });
  }
  privateAnswer(token: string, privateToken: string, question: string) {
    return this.withPrivate(token, async (lease, auth, check) => {
      const authorized = async () => {
        await check();
        if (!auth.valid(privateToken, this.now())) { lease.privateContext = {}; lease.publicSearch=undefined; throw unauthorized(); }
      };
      await authorized();
      if (lease.privateTurns >= PRIVATE_TURNS) { lease.privateContext = {}; lease.publicSearch=undefined; throw unauthorized(); }
      lease.privateTurns++; lease.turns++; lease.conversationTurns++;
      const controller = new AbortController(); lease.abort = controller;
      const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(25_000)]);
      const result = await this.privateRead.answer(lease.owner, auth.scopes, lease.tools.timezone, lease.privateContext,
        question, new Date(this.now()), authorized, signal);
      try { await authorized(); signal.throwIfAborted(); } catch (error) { lease.privateContext = {}; lease.publicSearch=undefined; throw error; }
      return result;
    });
  }
  // Private editing is device-only. The server revalidates the existing family,
  // exact private capability and separate edit scope, and consumes the same turn budget.
  privateAlarmEditTurn(token: string, privateToken: string) {
    return this.withPrivate(token, async (lease, auth, check) => {
      if (!auth.alarmEdits || !auth.valid(privateToken, this.now()) || lease.privateTurns >= PRIVATE_TURNS)
        throw unauthorized();
      lease.privateTurns++; lease.turns++; lease.conversationTurns++;
      lease.privateContext = {}; lease.publicSearch=undefined; // Do not revive older read references after local edits.
      await check();
      if (!auth.valid(privateToken, this.now())) throw unauthorized();
    });
  }
  async answer(token: string, question: string): Promise<string> {
    return (await this.answerResult(token, question)).reply;
  }
  async answerResult(token: string, question: string, discardDraft = false): Promise<LockedReply> {
    this.sweep();
    const key = tokenPattern.test(token) ? hash(token) : '';
    const lease = this.leases.get(key);
    if (!lease || lease.expires <= this.now()) throw unauthorized();
    if (lease.busy || lease.turns >= lease.maxTurns || lease.conversationTurns >= MAX_TURNS) throw new HttpError(429, 'Voice session limit reached.');
    if (lease.privateAuth?.engaged()) throw unauthorized();
    lease.busy = true;
    lease.turns++;
    lease.conversationTurns++;
    const current = () => this.leases.get(key) === lease && lease.expires > this.now();
    try {
      const check = async (tx?: Transaction) => {
        if (!current() || !await (tx ? this.active(lease.owner, lease.family, tx) : this.active(lease.owner, lease.family)) || !current()) {
          this.remove(key); throw unauthorized();
        }
      };
      await check();
      const controller = new AbortController();
      lease.abort = controller;
      // Native-only interruptions (e.g. contact picker, denied private command
      // or recognition failure) can revoke context but never grant a tool.
      if (discardDraft) { lease.draft = undefined; lease.pending = undefined; lease.reminderDraft = undefined; lease.pendingReminder = undefined; }
      const search=!discardDraft&&lease.publicSearch&&lease.publicSearch.until>this.now()?lease.publicSearch:undefined;
      lease.publicSearch=undefined;
      const pendingReminder = lease.pendingReminder;
      const previousReminder = lease.reminderDraft;
      lease.pendingReminder = undefined; lease.reminderDraft = undefined;
      const pending = lease.pending;
      const previousDraft = lease.draft;
      lease.draft = undefined;
      // Every new utterance invalidates the previous preview, except its exact confirmation.
      lease.pending = undefined;
      if (privateReadRequest(question) || parseEmailActionRequest(question) || /^(?:(?:hey )?buddy[,: ]+)?(?:change|cancel|delete|remove|reschedule|update|move)\b.{0,100}\b(?:alarm|reminder)s?\b/i.test(question) && !/^(?:cancel(?: the)? (?:alarm|reminder))$/i.test(question.trim()) ) {
        lease.history = [];
        return { reply: unlockReply, requiresUnlock: true };
      }
      if (eventConfirmation(question)) {
        if (!lease.tools.calendar || !pending || pending.expires <= this.now()) return { reply: 'No active event confirmation. Ask me to schedule the event again.' };
        if (lease.calendarAttempts >= 3) return { reply: 'The locked Calendar limit is reached. Unlock Buddy for more events.' };
        lease.calendarAttempts++;
        try {
          const result = await this.calendar.createVoice(lease.owner, pending.requestId, pending.event, {
            signal: AbortSignal.any([controller.signal, AbortSignal.timeout(20_000)]), check
          });
          await check();
          const start = Date.parse(pending.event.start);
          return { reply: 'Google Calendar event created.', alarm: { eventId: result.id, start, at: start - pending.event.reminderMinutes * 60000 } };
        } catch {
          await check();
          return { reply: 'Calendar creation could not be confirmed. Check Google Calendar before trying again. No Buddy alarm was set.' };
        }
      }
      if (eventCancellation(question) && (pending || previousDraft)) return { reply: 'Event cancelled. Nothing was scheduled.' };
      const draftActive = previousDraft && previousDraft.expires > this.now() ? previousDraft : undefined;
      // Standalone alarms are separately authorized, never Calendar writes.
      if (reminderConfirmation(question)) {
        if (!lease.tools.reminders || !pendingReminder || pendingReminder.expires <= this.now() ||
            pendingReminder.at < this.now() + 5000 || lease.reminderAttempts >= 3)
          return { reply: 'No active alarm confirmation. Ask me to set the alarm again.' };
        lease.reminderAttempts++;
        await check();
        return { reply: 'Alarm confirmed.', standaloneAlarm: { id: pendingReminder.id, title: pendingReminder.title, at: pendingReminder.at,...(pendingReminder.recurrence?{recurrence:pendingReminder.recurrence}:{}) } };
      }
      if (pendingReminder && eventCancellation(question)) return { reply: 'Alarm cancelled. Nothing was scheduled.' };
      const activeReminder = previousReminder && previousReminder.expires > this.now() ? previousReminder : undefined;
      // Only self-contained, user-spoken parameters may enter the public
      // lease's preview. Private result references require authenticated handoff.
      const spoken=contextualText(question);
      const newEvent=/^(?:pencil in|block out|set up) (?:a )?(?:meeting|calendar event|appointment) (?:called )?(.+)$/i.exec(question.trim());
      const newReminder=/^(?:nudge|alert|notify|ping) me (?:to )?(.+)$/i.exec(question.trim());
      const reminder = !draftActive || activeReminder ? stepReminderDraft(newReminder?'Set an alarm '+newReminder[1]:question, activeReminder?.fields, this.now()) : null;
      if (reminder) {
        if (!lease.tools.reminders) return { reply: unlockReply, requiresUnlock: true };
        if (lease.reminderAttempts >= 3) return { reply: 'The locked alarm limit is reached. Unlock Buddy for more alarms.' };
        if (reminder.kind === 'cancel') return { reply: reminder.reply };
        if (reminder.kind === 'collect') {
          lease.reminderDraft = { fields: reminder.draft, expires: Math.min(activeReminder?.expires ?? this.now() + 120_000, lease.expires) };
          return { reply: reminder.reply };
        }
        if(reminder.recurrenceDays && !lease.tools.recurringAlarms)return {reply:unlockReply,requiresUnlock:true};
        const clock=reminder.recurrenceDays?recurringClock(reminder.when):null;
        const recurrence=clock&&reminder.recurrenceDays?{zone:lease.tools.timezone,time:clock,days:reminder.recurrenceDays}:undefined;
        const at=reminder.recurrenceDays?(recurrence?nextRecurringTime(recurrence,new Date(this.now()+5000))?.toISOString():null):resolveReminderTime(reminder.when,new Date(this.now()),lease.tools.timezone,reminder.dayEnteredAt);
        if (!at) return { reply: 'Choose an exact future alarm time within 30 days. Nothing was scheduled.' };
        lease.pendingReminder = { id: randomUUID(), title: reminder.title, at: Date.parse(at), ...(recurrence?{recurrence}:{}), expires: Math.min(this.now() + 90_000, lease.expires) };
        const time = new Intl.DateTimeFormat('en-GB', { timeZone: lease.tools.timezone, dateStyle: 'full', timeStyle: 'short' }).format(new Date(at));
        return { reply: 'Set alarm for ' + reminder.title + ' on ' + time + ' in ' + lease.tools.timezone + (recurrence?', repeating '+recurringDescription(recurrence):'') + '? Say confirm alarm or cancel alarm.', reminderConfirmationRequired: true };
      }
      if (previousReminder && !activeReminder && /^(?:in |at |today|tomorrow|[0-9]|am$|pm$)/i.test(question.trim()))
        return { reply: 'The alarm draft expired. Please repeat the alarm request. Nothing was scheduled.' };
      if (pendingReminder && /^(?:cancel (?:the )?(?:alarm|reminder)|no)$/i.test(question.trim()))
        return { reply: 'Alarm cancelled. Nothing was scheduled.' };
      const step = stepEventDraft(newEvent?'Schedule a calendar event called '+newEvent[1]:draftActive?.fields.requireDuration?spoken:question, draftActive?.fields, this.now(),!!newEvent);
      if (step || isEventRequest(question)) {
        if (!lease.tools.calendar) return { reply: unlockReply, requiresUnlock: true };
        if (lease.calendarAttempts >= 3) return { reply: 'The locked Calendar limit is reached. Unlock Buddy for more events.' };
        if (step?.kind === 'cancel') return { reply: step.reply };
        if (step?.kind === 'collect') {
          lease.draft = { fields: step.draft, expires: Math.min(draftActive?.expires ?? this.now() + 120_000, lease.expires) };
          return { reply: step.reply };
        }
        const eventText = step?.kind === 'ready' ? step.request : question;
        const now = new Date(this.now());
        if (step?.kind === 'ready' && !draftDayStillCurrent(eventText, step.dayEnteredAt, now, lease.tools.timezone))
          return { reply: 'The local date changed. Please repeat the event with an exact date. Nothing was scheduled.' };
        let event;
        try { event = await this.calendar.previewVoice(lease.owner, eventText, lease.tools.timezone, now); }
        catch { await check(); return { reply: 'Calendar writing is unavailable. Unlock Buddy and check your Calendar connection.' }; }
        await check();
        if (!event) return { reply: 'Please repeat the event name, date, exact time and reminder in one sentence. For example, schedule interview tomorrow at 10 AM remind me 15 minutes before.' };
        lease.pending = pendingVoiceEvent(event, this.now(), lease.expires);
        return { reply: eventPreview(event), confirmationRequired: true };
      }
      if (previousDraft && !draftActive)
        return { reply: 'The event draft expired. Please state the event again. Nothing was scheduled.' };
      if (orphanEventOffset(question)) return { reply: 'No active event draft. Please state the event name, date and time first. Nothing was scheduled.' };
      if (requiresUnlock(question)) return { reply: unlockReply, requiresUnlock: true };
      let webCommand = classifyWebCommand(question)??(search?publicFollowup(question,search.query):null);
      if (!webCommand && !requiresUnlock(question) && freshnessCandidate(question)) {
        if (!lease.tools.web) return { reply: 'Locked web search is off. Enable it while unlocked or use ordinary chat.' };
        if (lease.webAttempts >= 12) return { reply: 'The locked web search limit is reached. Unlock Buddy for more searches.' };
        try { webCommand = await classifyFreshness(question, this.provider, undefined, undefined, controller.signal); }
        catch (error) { await check(); throw error; }
        await check();
      }
      if (webCommand) {
        if (!lease.tools.web) return { reply: 'Locked web search is off. Enable it while unlocked or use ordinary chat.' };
        // Do not send conversational history, account details or other tools to web providers.
        const query = webCommand.query;
        if (!query || /\b(?:my|our|mine|ours|me|passwords?|credentials?|inbox|contact list|calendar events)\b/i.test(query) ||
            /(?:\+?\d[ -]?){10,}/.test(query)) return { reply: 'Please ask a public question without personal details. No search was sent.' };
        if (lease.webAttempts >= 12) return { reply: 'The locked web search limit is reached. Unlock Buddy for more searches.' };
        lease.webAttempts++;
        const reply = await this.web.answer(query, AbortSignal.any([controller.signal, AbortSignal.timeout(30_000)]), undefined, 'voice');
        await check();
        lease.publicSearch={query,until:Math.min(lease.expires,this.now()+120000)};
        return { reply: reply.slice(0, 700) };
      }
      const userMessage: AIMessage = { role: 'user', content: question };
      const response = await this.provider().generate({
        messages: [{ role: 'system', content: 'You are Buddy in a public voice conversation. Answer general knowledge questions concisely in plain spoken language, in at most three short sentences. You have no account data, personal context, tools or live web access. Never claim to have performed an action. Ask the user to unlock Buddy for personal tasks, and say when you do not know current information. Do not request private details.' }, ...lease.history, userMessage],
        tools: [], signal: AbortSignal.any([controller.signal, AbortSignal.timeout(15_000)])
      });
      if (!current() || !await this.active(lease.owner, lease.family) || !current()) { this.remove(key); throw unauthorized(); }
      if (response.toolCalls.length) return { reply: unlockReply };
      const reply = response.content.replace(/https?:\/\/\S+/g, '').replace(/[\p{Cc}\p{Cf}]+/gu, ' ').replace(/[*#`_]/g, '').trim().slice(0, 700);
      if (!reply) throw new HttpError(503, 'Voice answer unavailable.');
      lease.history = [...lease.history, userMessage, { role: 'assistant' as const, content: reply, toolCalls: [] }].slice(-4);
      return { reply };
    } finally { lease.abort = undefined; lease.busy = false; }
  }
}
