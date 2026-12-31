export type PrivateVoiceScope = "email" | "event" | "reminder" | "memory" | "alarm" | "call" | "alarm_edit";
import { briefingAccess, semanticReply, type SemanticContext } from './briefing-semantic';
import { z } from 'zod';

const accountSchema = z.object({ id: z.uuid(), email: z.string() });
const tokensSchema = z.object({ accessToken: z.string().min(1), refreshToken: z.string().min(1) });
const sessionSchema = tokensSchema.extend({ user: accountSchema });
const conversationSchema = z.object({ id: z.uuid(), title: z.string(), updatedAt: z.string() });
const localCommandSchema = z.enum(['gmail', 'calendar', 'jobs', 'briefing', 'reminder', 'web', 'applications', 'notifications', 'agent']);
const messageSchema = z.object({ id: z.uuid(), sequence: z.number().int(), role: z.enum(['user', 'assistant']), content: z.string(), localCommand: localCommandSchema.nullable().optional() });
const runSchema = z.object({ id: z.uuid(), status: z.enum(['running', 'completed', 'failed', 'cancelled']), errorCode: z.string().nullable(), localCommand: localCommandSchema.nullable().optional() });
const resultSchema = z.object({ run: runSchema, message: messageSchema.nullable(), replayed: z.boolean(), freshQuery:z.enum(['email','event']).optional(),emailDraftPending:z.literal(true).optional() });
const conversationPage = z.object({ items: z.array(conversationSchema), nextOffset: z.number().int().nullable() });
const messagePage = z.object({ items: z.array(messageSchema), nextAfter: z.number().int().nullable() });
const jobSourceSchema = z.object({ provider: z.enum(['greenhouse', 'lever']), board: z.string().regex(/^[a-z0-9][a-z0-9_-]{0,63}$/), company: z.string().min(1).max(100) });
const calendarPreviewSchema = z.object({ title: z.string().min(1).max(120), start: z.iso.datetime(), end: z.iso.datetime(),
  timezone: z.string(), reminderMinutes: z.number().int().min(0).max(10080), connectionId: z.uuid() });
export type CalendarPreview = z.infer<typeof calendarPreviewSchema>;
export type ManualCalendarInput = { title: string; date: string; time: string; timezone: string; durationMinutes: number; reminderMinutes: number };
const approvalPayloadSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('memory_store'), title: z.string(), content: z.string() }),
  z.object({ kind: z.literal('schedule_reminder'), scheduledAt: z.string(), deviceAlarm: z.object({ title: z.string().min(1).max(100),recurrence:z.object({zone:z.string().min(1).max(128),time:z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/),days:z.array(z.number().int().min(1).max(7)).min(1).max(7).refine(days=>days.every((d,i)=>i===0||days[i-1]!<d))}).optional() }).optional() }),
  z.object({ kind: z.literal('calendar_create'), title: z.string(), start: z.iso.datetime(), end: z.iso.datetime(), timezone: z.string().refine(zone => { try { new Intl.DateTimeFormat('en', { timeZone: zone }); return true; } catch { return false; } }), reminderMinutes: z.number().int().min(0).max(10080), connectionId: z.uuid() }),
  z.object({ kind: z.literal('job_monitor_configure'), query: z.string().max(100), location: z.string().max(100), time: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/), timezone: z.string(), push: z.boolean(), sourceFingerprint: z.string().regex(/^[a-f0-9]{64}$/), sources: z.array(jobSourceSchema).min(1).max(5) })
]);
const approvalSchema = z.object({ id: z.uuid(), runId: z.uuid(), kind: z.enum(['memory_store', 'schedule_reminder', 'calendar_create', 'job_monitor_configure']),
  status: z.enum(['pending', 'executed', 'rejected', 'expired', 'failed', 'cancelled']), payload: approvalPayloadSchema.nullable(),
  fingerprint: z.string().regex(/^[a-f0-9]{64}$/), resultId: z.uuid().nullable(), errorCode: z.string().nullable(),
  createdAt: z.string(), expiresAt: z.string(), decidedAt: z.string().nullable() });
export type Approval = z.infer<typeof approvalSchema>;
const memorySchema = z.object({ id: z.uuid(), title: z.string().min(1).max(80), content: z.string().min(1).max(500), createdAt: z.string(), updatedAt: z.string() });
const memoryListSchema = z.object({ items: z.array(memorySchema).max(100) });
export type Memory = z.infer<typeof memorySchema>;
export type MemoryInput = { title: string; content: string };
export const jobPostingSchema = jobSourceSchema.extend({ key: z.string().max(150), title: z.string().min(1).max(300),
  location: z.string().max(300), url: z.string().max(2048), observedAt: z.iso.datetime({ offset: true }) }).refine(posting => {
  try {
    const [provider, board, id, ...rest] = posting.key.split(':');
    if (rest.length || provider !== posting.provider || board !== posting.board ||
      !(provider === 'greenhouse' ? /^\d+$/.test(id ?? '') : z.uuid().safeParse(id).success)) return false;
    const u = new URL(posting.url);
    const host = provider === 'greenhouse' ? ['boards.greenhouse.io', 'job-boards.greenhouse.io'] : ['jobs.lever.co'];
    const path = provider === 'greenhouse' ? '/' + board + '/jobs/' + id : '/' + board + '/' + id;
    return u.protocol === 'https:' && host.includes(u.hostname) && u.pathname === path && !u.username && !u.password && !u.port && !u.search && !u.hash;
  } catch { return false; }
});
const applicationSchema = z.object({ id: z.uuid(), job: jobPostingSchema, requirements: z.string().min(1).max(2500), facts: z.string().min(1).max(2500),
  coverNote: z.string().min(1).max(4000), revision: z.uuid(), status: z.enum(['draft', 'handoff_approved', 'submitted_reported', 'submission_unknown', 'submission_accepted']),
  tailoredResume: z.string().max(2600).optional(), submissionAvailable: z.boolean().optional(),
  approvedAt: z.iso.datetime({ offset: true }).nullable(), submittedAt: z.iso.datetime({ offset: true }).nullable(),
  createdAt: z.iso.datetime({ offset: true }), updatedAt: z.iso.datetime({ offset: true }),
  comparison: z.array(z.object({ requirement: z.string().max(2500), evidence: z.string().max(2500).nullable(), status: z.enum(['possible_overlap', 'review_needed']) })).max(20) });
const applicationReviewSchema = z.object({ draft: applicationSchema, token: z.string().regex(/^[A-Za-z0-9_-]{43}$/), expiresAt: z.iso.datetime({ offset: true }) });
const applicationHandoffSchema = z.object({ draft: applicationSchema, url: z.string() }).refine(value => value.draft.status === 'handoff_approved' && value.url === value.draft.job.url);
const submissionPayloadSchema = z.strictObject({ first_name: z.string().min(1).max(100), last_name: z.string().min(1).max(100),
  email: z.email().max(254), resume_text: z.string().min(1).max(2600), phone: z.string().max(40).optional(), cover_letter_text: z.string().max(4000).optional() });
const submissionReviewSchema = applicationReviewSchema.extend({ payload: submissionPayloadSchema });
export type ApplicationSubmissionReview = z.infer<typeof submissionReviewSchema>;
export type ApplicationContact = { firstName: string; lastName: string; email: string; phone: string };
export type ApplicationDraft = z.infer<typeof applicationSchema>;
export type ApplicationReview = z.infer<typeof applicationReviewSchema>;
const monitoringSummarySchema = z.object({ scheduledAt: z.iso.datetime({ offset: true }), completedAt: z.iso.datetime({ offset: true }),
  sources: z.array(jobSourceSchema.extend({ status: z.enum(['available', 'partial', 'unavailable']) })).max(5),
  newCount: z.number().int().min(0).max(50), truncated: z.boolean(), storageFull: z.boolean(),
  notification: z.enum(['not_requested', 'no_new_jobs', 'unconfirmed', 'accepted']) });
const monitoringSettingsSchema = z.object({ enabled: z.boolean(), query: z.string().max(100), location: z.string().max(100), time: z.string(), timezone: z.string(),
  push: z.boolean(), sourceFingerprint: z.string(), nextRunAt: z.iso.datetime({ offset: true }).nullable(), lastRun: monitoringSummarySchema.nullable() });
const monitoringStatusSchema = monitoringSettingsSchema.extend({ available: z.boolean(), sources: z.array(jobSourceSchema).max(5),
  currentSourceFingerprint: z.string().regex(/^[a-f0-9]{64}$/), needsConsent: z.boolean() });
export type JobMonitoringStatus = z.infer<typeof monitoringStatusSchema>;
export type JobMonitoringInput = Pick<JobMonitoringStatus, 'query' | 'location' | 'time' | 'timezone' | 'push' | 'sourceFingerprint'>;
const discoveryStatusSchema = z.object({ configured: z.boolean(), sources: z.array(jobSourceSchema).max(5) });
const discoveryResultSchema = z.object({ items: z.array(jobPostingSchema).max(50),
  sources: z.array(jobSourceSchema.extend({ status: z.enum(['available', 'partial', 'unavailable']) })).max(5),
  truncated: z.boolean(), newCount: z.number().int().min(0).max(50), storageFull: z.boolean(),
  notification: z.enum(['not_requested', 'no_new_jobs', 'accepted', 'unconfirmed']) });
const discoveryHistorySchema = z.object({ items: z.array(jobPostingSchema).max(50), nextOffset: z.number().int().min(0).max(500).nullable() });
export type JobPosting = z.infer<typeof jobPostingSchema>;
const jobVerificationSchema = z.discriminatedUnion('status', [z.object({ status: z.literal('observed'), observedAt: z.iso.datetime({ offset: true }) }), z.object({ status: z.literal('not_listed'), observedAt: z.null() }), z.object({ status: z.literal('unknown'), observedAt: z.null() })]);
export type JobVerification = z.infer<typeof jobVerificationSchema>;
export type JobDiscoveryResult = z.infer<typeof discoveryResultSchema>;
export type JobDiscoveryStatus = z.infer<typeof discoveryStatusSchema>;
const calendarStatusSchema = z.object({ configured: z.boolean(), connected: z.boolean(), writeAvailable: z.boolean().optional(), writeAccess: z.boolean().optional() });
const calendarEventSchema = z.object({ id: z.string(), title: z.string().max(200), start: z.string(), end: z.string(), allDay: z.boolean() });
const calendarPageSchema = z.object({ items: z.array(calendarEventSchema).max(10), nextPageToken: z.string().nullable(), connectionId: z.uuid().optional() });
const alarmChangeSchema = z.discriminatedUnion('state', [
  z.object({id:z.string().min(1).max(1024),state:z.literal('timed'),start:z.iso.datetime({offset:true})}),
  z.object({id:z.string().min(1).max(1024),state:z.enum(['cancelled','untimed','unavailable'])})
]);
const calendarAlarmStatusSchema=z.object({connectionId:z.uuid(),status:z.enum(['available','connection_changed','unavailable']),items:z.array(alarmChangeSchema).max(32)});
export type CalendarAlarmStatus=z.infer<typeof calendarAlarmStatusSchema>;
export type CalendarEvent = z.infer<typeof calendarEventSchema>;
export type CalendarStatus = z.infer<typeof calendarStatusSchema>;
const digestCategory = z.enum(['career', 'action', 'security', 'finance', 'updates', 'other']);
const digestCount = z.number().int().min(0).max(250);
const gmailDigestSchema = z.object({
  from: z.iso.datetime(), to: z.iso.datetime(), scanned: digestCount, complete: z.boolean(), presentationComplete:z.boolean().optional(),
  counts: z.object({ career: digestCount, action: digestCount, security: digestCount, finance: digestCount, updates: digestCount, other: digestCount }),
  actionCount: digestCount.optional(),
  highlights: z.array(z.object({ category: digestCategory, subject: z.string().max(320), excerpt: z.string().max(440), actionCue: z.boolean(),
    actions: z.array(z.object({ kind: z.enum(['reply', 'confirm', 'assessment', 'interview', 'submit', 'payment', 'review', 'deadline']),
      evidence: z.string().max(180), timing: z.string().max(180).optional() })).max(3).optional() })).max(10)
});
const freshResultSchema=z.discriminatedUnion('kind',[
  z.object({kind:z.literal('email'),runId:z.uuid(),expiresAt:z.iso.datetime(),digest:gmailDigestSchema}),
  z.object({kind:z.literal('event'),runId:z.uuid(),expiresAt:z.iso.datetime(),events:z.array(calendarEventSchema).max(10),truncated:z.boolean()})
]);
export type FreshResult=z.infer<typeof freshResultSchema>;
const briefingSettingsSchema = z.object({ enabled: z.boolean(), time: z.string(), times: z.array(z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/)).min(1).max(6).optional(), voiceCall: z.boolean().optional(), includeJobs: z.boolean().optional(), timezone: z.string(), push: z.boolean(), includeGmail: z.boolean().default(true), includeGmailDigest: z.boolean().default(false), includeExtendedGmailDigest: z.boolean().default(false), incrementalGmailBatch: z.number().int().min(1).max(25).nullable().optional(), includeReminders: z.boolean().optional(), includeCalendar: z.boolean().default(false), includeExtendedCalendar:z.boolean().optional(), nextRunAt: z.string().nullable() });
const briefingSchema = z.object({ localDate: z.string(), slot: z.string().regex(/^(legacy|manual-[0-9a-f-]{36}|([01]\d|2[0-3]):[0-5]\d)$/).optional(), generatedAt: z.string(), sourceStatus: z.enum(['available', 'unavailable', 'not_requested']),
  emails: z.array(z.object({ id: z.string(), from: z.string(), subject: z.string(), date: z.string() })).max(5), truncated: z.boolean(), gmailDigest: gmailDigestSchema.nullable().default(null), calendarStatus: z.enum(['available', 'unavailable', 'not_requested']).default('not_requested'), events: z.array(calendarEventSchema).max(50).default([]), calendarTruncated: z.boolean().default(false), incrementalReview: z.object({previouslyReviewed:z.number().int().min(0).max(500),newReviewed:z.number().int().min(0).max(25),newlyReceived:z.number().int().min(0).max(25).optional(),previouslyPresented:z.number().int().min(0).max(500).optional(),pendingReoffered:z.number().int().min(0).max(5).optional(),sweepComplete:z.boolean()}).nullable().optional(), reminderStatus:z.enum(['available','unavailable','not_requested']).nullable().optional(), reminders:z.array(z.object({id:z.uuid(),at:z.iso.datetime()})).max(25).nullable().optional(), jobsStatus: z.enum(['available', 'unavailable', 'not_requested']).optional(), jobs: z.array(z.object({ title: z.string().max(300), company: z.string().max(100), location: z.string().max(300) })).max(5).optional(), jobsTruncated: z.boolean().optional() });
export type Briefing = z.infer<typeof briefingSchema> & { local?: import('./briefing-local-types').LocalBriefingSources };
export type BriefingSettings = Pick<z.infer<typeof briefingSettingsSchema>, 'enabled' | 'time' | 'timezone' | 'push' | 'includeGmail' | 'includeCalendar'> & { includeExtendedCalendar?:boolean; includeGmailDigest?: boolean; includeExtendedGmailDigest?: boolean; incrementalGmailBatch?: number | null; includeReminders?: boolean; times?: string[]; voiceCall?: boolean; includeJobs?: boolean };
const googleStatusSchema = z.object({ configured: z.boolean(), connected: z.boolean(), email: z.string().nullable(), reconnectRequired: z.boolean().optional() });
const mailSchema = z.object({ id: z.string(), from: z.string(), subject: z.string(), date: z.string(), snippet: z.string(), text: z.string() });
const emailPreviewSchema = z.object({
  previewId: z.uuid(), expiresAt: z.iso.datetime(), destination: z.string().max(500), model: z.string().max(200),
  input: z.object({ subject: z.string().max(200), excerpt: z.string().max(4000) })
});
const emailIntelligenceSchema = z.strictObject({
  category: z.enum(['work', 'personal', 'finance', 'travel', 'promotions', 'updates', 'security', 'other']),
  importance: z.enum(['high', 'normal', 'low', 'uncertain']), responseNeeded: z.enum(['yes', 'no', 'uncertain']),
  summary: z.string().min(1).max(600), reason: z.string().min(1).max(300)
});
export type EmailPreview = z.infer<typeof emailPreviewSchema>;
export type EmailIntelligence = z.infer<typeof emailIntelligenceSchema>;
export type GmailStatus = z.infer<typeof googleStatusSchema>;
export type Mail = z.infer<typeof mailSchema>;
export function googleAuthorizationUrl(value: string): string {
  const url = new URL(value);
  if (url.origin !== 'https://accounts.google.com' || url.pathname !== '/o/oauth2/v2/auth' || url.username || url.password || url.hash) {
    throw new ApiError(0, 'Unexpected Google authorization URL.');
  }
  return url.toString();
}
export type Account = z.infer<typeof accountSchema>;
export type Conversation = z.infer<typeof conversationSchema>;
export type Message = z.infer<typeof messageSchema>;
export type ChatInput = { conversationId: string; requestId: string; message: string; useMemory?: boolean; allowActions?: boolean; deviceTimezone?: string; briefingActionOnly?: true; briefingUnified?: true; queryContinuation?:string; briefingGmailSnapshot?:{day:string;slot:string}; briefingReference?: {day:string;slot:string;index:number;kind?:'email'|'event'}|{queryRunId:string;index:number;kind:'email'|'event'} };
export type ChatResult = z.infer<typeof resultSchema>;

const refreshRecord = z.strictObject({ v: z.literal(2), origin: z.string(), token: z.string().min(1) });

export type ConsentScope = 'actions'|'memory';
export interface TokenStore { read(): Promise<string | null>; write(token: string): Promise<void>; clear(): Promise<void> }
export class ApiError extends Error {
  constructor(public readonly status: number, message = 'Request failed. Please try again.') { super(message); }
}
export function validateBaseUrl(raw: string, development: boolean): string {
  let url: URL;
  try { url = new URL(raw); } catch { throw new ApiError(0, 'Configure EXPO_PUBLIC_API_URL.'); }
  const local = /^(localhost|127\.0\.0\.1|10\.\d+\.\d+\.\d+|192\.168\.\d+\.\d+|172\.(1[6-9]|2\d|3[01])\.\d+\.\d+)$/.test(url.hostname);
  if (url.username || url.password || url.search || url.hash || url.pathname !== '/' ||
      !(url.protocol === 'https:' || (development && local && url.protocol === 'http:'))) {
    throw new ApiError(0, 'Use an HTTPS backend URL (local HTTP is development-only).');
  }
  return url.origin;
}
function validate<S extends z.ZodType>(schema: S, value: unknown): z.output<S> {
  const parsed = schema.safeParse(value);
  if (!parsed.success) throw new ApiError(0, 'Unexpected server response.');
  return parsed.data;
}
function statusError(status: number): ApiError {
  const messages: Record<number, string> = {
    400: 'Check the information entered.', 401: 'Sign in again or check your credentials.',
    404: 'This item is no longer available.', 409: 'A conflicting request exists. Refresh and try again.',
    429: 'Too many requests. Please wait.', 503: 'Service unavailable. Please try later.'
  };
  return new ApiError(status, messages[status]);
}
export class BuddyApi {
  private access: string | null = null;
  private refresh: string | null = null;
  private flight: Promise<void> | null = null;
  private closing = false;
  private opening: Promise<unknown> | null = null;
  private logoutFlight: Promise<boolean> | null = null;
  private epoch = 0;
  private consent = { actions: { version:0, grant:'', abort:new AbortController() }, memory: { version:0, grant:'', abort:new AbortController() } };
  private revoking=new Map<ConsentScope,Promise<void>>();
  consentSettled(scope:ConsentScope){return !this.revoking.has(scope);}
  consentVersion(scope:ConsentScope) { return this.consent[scope].version; }
  private consentGrant(scope:ConsentScope) {
    const current=this.consent[scope];
    if(!current.grant)current.grant=this.newGrant();
    return current.grant;
  }
  async revokeConsent(scope:ConsentScope) {
    const pending=this.revoking.get(scope);
    if(pending)return pending;
    const old=this.consent[scope], grant=old.grant||this.newGrant();
    old.abort.abort();
    this.consent[scope]={version:old.version+1,grant:'',abort:new AbortController()};
    // Device-side withdrawal is effective before any awaited network operation.
    if(!this.access||this.closing)return;
    const withdrawal=(async()=>{
      try {
        const response=await this.authorized('/api/chat/consent/revoke','POST',{scope,grant});
        if(!response.ok)throw statusError(response.status);
      } catch(error) {
        // A fresh grant must not race confirmation of revocation on the server.
        await this.invalidatePreferenceSession().catch(()=>undefined);
        throw error;
      }
    })();
    this.revoking.set(scope,withdrawal);
    try{await withdrawal;}finally{if(this.revoking.get(scope)===withdrawal)this.revoking.delete(scope);}
  }
  constructor(private readonly base: string, private readonly store: TokenStore,
    private readonly onExpired: () => void, private readonly fetcher: typeof fetch = fetch,
    private readonly beforeSignIn?: () => Promise<void>,
    private readonly newGrant: () => string = () => crypto.randomUUID()) {}

  private async raw(path: string, method = 'GET', body?: unknown, access?: string | null, timeout = 15000, consentSignal?:AbortSignal) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeout);
    const abort=()=>controller.abort();
    consentSignal?.addEventListener('abort',abort,{once:true});
    if(consentSignal?.aborted)abort();
    try {
      const res = await this.fetcher(this.base + path, { method, redirect: 'error', signal: controller.signal,
        headers: { Accept: 'application/json', ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
          ...(access ? { Authorization: 'Bearer ' + access } : {}) },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
      const value: unknown = res.status === 204 ? null : await res.json().catch(() => null);
      return { status: res.status, ok: res.ok, value };
    } catch { throw new ApiError(0, 'Unable to reach Buddy. Check your connection.'); }
    finally { clearTimeout(timer); consentSignal?.removeEventListener('abort',abort); }
  }

  private async clear() {
    this.access = null;
    this.refresh = null;
    this.epoch++;
    for(const scope of ['actions','memory'] as const){
      this.consent[scope].abort.abort();
      this.consent[scope]={version:this.consent[scope].version+1,grant:'',abort:new AbortController()};
    }
    await this.store.clear();
  }
  private async save(pair: z.infer<typeof tokensSchema>) {
    try { await this.store.write(JSON.stringify({ v: 2, origin: this.base, token: pair.refreshToken })); }
    catch {
      this.access = null; this.refresh = null;
      await this.raw('/api/auth/logout', 'POST', { refreshToken: pair.refreshToken }).catch(() => undefined);
      await this.store.clear().catch(() => undefined);
      throw new ApiError(0, 'Secure storage unavailable. Sign in again.');
    }
    this.access = pair.accessToken;
    this.refresh = pair.refreshToken;
  }
  private async open<T>(work: () => Promise<T>): Promise<T> {
    if (this.opening || this.closing || this.access || this.refresh) throw new ApiError(409, 'A session operation is already active.');
    const operation = work();
    this.opening = operation;
    try { return await operation; } finally { if (this.opening === operation) this.opening = null; }
  }
  async signIn(email: string, password: string, register = false): Promise<Account> {
    return this.open(async () => {
      // Clear old account consent before a new refresh token can be persisted.
      // Otherwise process death between sign-in and opening preferences can
      // restore an earlier session's grants for the same account.
      try { if (this.beforeSignIn) await this.beforeSignIn(); }
      catch { throw new ApiError(0, 'Could not clear previous device preferences. Try signing in again.'); }
      if (this.closing) throw new ApiError(401, 'Sign-in cancelled.');
      const result = await this.raw(register ? '/api/auth/register' : '/api/auth/login', 'POST', { email, password });
      if (!result.ok) throw statusError(result.status);
      const session = validate(sessionSchema, result.value);
      // Logout waits for this operation and revokes the newly issued family, even if
      // the response arrives after the user requested sign-out.
      await this.save(session);
      if (this.closing) throw new ApiError(401, 'Sign-in cancelled.');
      return session.user;
    });
  }
  private async rotate() {
    if (this.flight) return this.flight;
    if (!this.refresh || this.closing) throw new ApiError(401);
    const token = this.refresh;
    this.flight = (async () => {
      try {
        const result = await this.raw('/api/auth/refresh', 'POST', { refreshToken: token });
        if (!result.ok) throw statusError(result.status);
        await this.save(validate(tokensSchema, result.value));
      } catch {
        // Rotation may have reached the server even if the response was lost. Never replay it.
        try { await this.clear(); } finally { this.onExpired(); }
        throw new ApiError(401, 'Session could not be refreshed. Sign in again.');
      }
    })();
    try { await this.flight; } finally { this.flight = null; }
  }
  async restore(): Promise<Account | null> {
    return this.open(async () => {
      const raw = await this.store.read();
      if (raw === null) return null;
      // Legacy or foreign-origin credentials have no authority at this backend.
      // Do not send them even to logout. Clear dependent device consent too.
      let stored: unknown;
      try { stored = JSON.parse(raw); } catch { stored = null; }
      const record = refreshRecord.safeParse(stored);
      if (!record.success || record.data.origin !== this.base) {
        try {
          await this.clear();
          await this.beforeSignIn?.();
        } finally { this.onExpired(); }
        return null;
      }
      this.refresh = record.data.token;
      if (this.closing) throw new ApiError(401, 'Session restore cancelled.');
      try {
        await this.rotate();
        return await this.me();
      } catch (error) {
        // A failed account lookup after a successful rotation must not leave a hidden
        // active session that prevents another sign-in. Logout takes ownership if pending.
        if (!this.closing && this.refresh) {
          const token = this.refresh;
          try { await this.clear(); } finally { await this.raw('/api/auth/logout', 'POST', { refreshToken: token }).catch(() => undefined); }
        }
        throw error;
      }
    });
  }
  /** A failed preference write AND deletion must invalidate the current
   * authenticated session. Logout still attempts server revocation even if
   * secure storage is unavailable; the expiration callback clears UI/native grants. */
  async invalidatePreferenceSession(): Promise<void> {
    try { await this.logout(); } finally { this.onExpired(); }
  }

  async logout(): Promise<boolean> {
    if (this.logoutFlight) return this.logoutFlight;
    this.closing = true;
    this.epoch++;
    const operation = (async () => {
      if (this.opening) await this.opening.catch(() => undefined);
      if (this.flight) await this.flight.catch(() => undefined);
      const token = this.refresh;
      let storageFailed = false;
      try { await this.clear(); } catch { storageFailed = true; }
      const revoked = !token || (await this.raw('/api/auth/logout', 'POST', { refreshToken: token }).catch(() => null))?.ok === true;
      // Attempt server revocation even if the device storage provider is unavailable.
      if (storageFailed) throw new ApiError(0, 'Secure storage could not be cleared.');
      return revoked;
    })();
    this.logoutFlight = operation;
    try { return await operation; } finally { this.logoutFlight = null; this.closing = false; }
  }
  private async authorized(path: string, method = 'GET', body?: unknown, timeout = 15000, consentSignal?:AbortSignal) {
    if (!this.access || this.closing || consentSignal?.aborted) throw new ApiError(401);
    const generation = this.epoch;
    const token = this.access;
    let result = await this.raw(path, method, body, token, timeout,consentSignal);
    if (generation !== this.epoch || this.closing || consentSignal?.aborted) throw new ApiError(401);
    if (result.status === 401) {
      if (this.access === token) await this.rotate();
      if (!this.access || generation !== this.epoch || this.closing || consentSignal?.aborted) throw new ApiError(401);
      result = await this.raw(path, method, body, this.access, timeout,consentSignal);
      if (generation !== this.epoch || this.closing || consentSignal?.aborted) throw new ApiError(401);
    }
    return result;
  }
  private async get<S extends z.ZodType>(schema: S, path: string, method = 'GET', body?: unknown, timeout = 15000, consentSignal?:AbortSignal) {
    const res = await this.authorized(path, method, body, timeout,consentSignal);
    if (!res.ok) throw statusError(res.status);
    return validate(schema, res.value);
  }
  async issueLockedVoice(minutes = 15, chargingOnly = false, autoRearm = false, tools?: { web: boolean; calendar: boolean; reminders?: boolean; recurringAlarms?:boolean; timezone: string }, privateReads?: { publicKey: string; scopes: PrivateVoiceScope[] }) {
    if (!this.base.startsWith('https://')) throw new ApiError(0, 'Locked voice requires HTTPS.');
    const memory=privateReads?.scopes.includes('memory'),actions=privateReads?.scopes.includes('alarm_edit')||tools?.calendar||tools?.reminders;
    if(memory&&!this.consentSettled('memory')||actions&&!this.consentSettled('actions'))throw new ApiError(409,'Wait for consent withdrawal to finish.');
    const memoryVersion=this.consentVersion('memory'),actionsVersion=this.consentVersion('actions');
    const lease = await this.get(z.object({ token: z.string().regex(/^[A-Za-z0-9_-]{43}$/), expiresInSeconds: z.literal(minutes * 60) }),
      '/api/locked-voice/lease', 'POST', tools ? { consent: true, minutes, chargingOnly, autoRearm, tools, ...(privateReads ? { privateReads } : {}) } : autoRearm ? { consent: true, minutes, chargingOnly, autoRearm } : { consent: true });
    if(memory&&memoryVersion!==this.consentVersion('memory')||actions&&actionsVersion!==this.consentVersion('actions')){
      void this.revokeLockedVoice(lease.token);
      throw new ApiError(409,'Voice consent changed while arming.');
    }
    return { origin: this.base, token: lease.token };
  }
  async revokeLockedVoice(token: string) {
    if (this.base.startsWith('https://') && /^[A-Za-z0-9_-]{43}$/.test(token)) {
      await this.raw('/api/locked-voice/lease', 'DELETE', undefined, token, 5000).catch(() => undefined);
    }
  }
  me() { return this.get(z.object({ user: accountSchema }), '/api/auth/me').then(r => r.user); }
  listConversations(offset = 0) { return this.get(conversationPage, '/api/conversations?limit=20&offset=' + offset); }
  createConversation(title?: string) { return this.get(conversationSchema, '/api/conversations', 'POST', title ? { title } : {}); }
  getConversation(id: string) { return this.get(conversationSchema, '/api/conversations/' + encodeURIComponent(id)); }
  renameConversation(id: string, title: string) { return this.get(conversationSchema, '/api/conversations/' + encodeURIComponent(id), 'PATCH', { title }); }
  async deleteConversation(id: string) {
    const result = await this.authorized('/api/conversations/' + encodeURIComponent(id), 'DELETE');
    if (!result.ok) throw statusError(result.status);
  }
  listMessages(id: string, after = 0) {
    return this.get(messagePage, '/api/conversations/' + encodeURIComponent(id) + '/messages?limit=50&after=' + after);
  }
  listApprovals() { return this.get(z.object({ items: z.array(approvalSchema).max(70) }), '/api/approvals'); }
  decideApproval(id: string, fingerprint: string, decision: 'approve' | 'reject', deviceAlarmConsent = false, recurringAlarmConsent=false) {
    if(decision==='approve'&&!this.consentSettled('actions'))return Promise.reject(new ApiError(409,'Wait for action consent withdrawal to finish.'));
    return this.get(approvalSchema, '/api/approvals/' + encodeURIComponent(id) + '/' + decision, 'POST', { fingerprint, consent: true, ...(deviceAlarmConsent ? { deviceAlarmConsent: true } : {}),...(recurringAlarmConsent?{recurringAlarmConsent:true}:{}) }, 30000, decision==='approve'?this.consent.actions.abort.signal:undefined);
  }
  listMemory() { return this.get(memoryListSchema, '/api/memory'); }
  searchMemory(query: string) { return this.get(memoryListSchema, '/api/memory/search', 'POST', { query }); }
  saveMemory(input: MemoryInput, id?: string) {
    return this.get(memorySchema, id ? '/api/memory/' + encodeURIComponent(id) : '/api/memory', id ? 'PUT' : 'POST', { ...input, consent: true });
  }
  async deleteMemory(id?: string) {
    const result = await this.authorized(id ? '/api/memory/' + encodeURIComponent(id) : '/api/memory', 'DELETE');
    if (!result.ok) throw statusError(result.status);
  }
  briefingSettings() { return this.get(briefingSettingsSchema.extend({ available: z.boolean() }), '/api/briefings/settings'); }
  configureBriefing(settings: BriefingSettings, consent: boolean, digestConsent = false, extendedDigestConsent = false) { return this.get(briefingSettingsSchema, '/api/briefings/settings', 'PUT', { ...settings, consent, ...(settings.includeGmailDigest ? { digestConsent } : {}), ...(settings.includeExtendedGmailDigest ? { extendedDigestConsent } : {}), ...(settings.incrementalGmailBatch ? {incrementalConsent:consent} : {}), ...(settings.includeExtendedCalendar?{calendarConsent:consent}:{}) }); }
  acknowledgeGmailHighlights(snapshot:{day:string;slot:string},indices:number[]) {return this.get(z.object({acknowledged:z.boolean()}),'/api/briefings/gmail-presented','POST',{snapshot,indices});}
  briefingAccess(snapshot:{day:string;slot:string}) {return this.get(briefingAccess,'/api/briefings/access','POST',snapshot);}
  resolveBriefing(input:SemanticContext) {return this.get(semanticReply,'/api/briefings/resolve','POST',input);}
  readBriefingEmail(snapshot:{day:string;slot:string},index:number) {return this.get(z.strictObject({subject:z.string().max(500),text:z.string().max(6000),excerptOnly:z.boolean()}),'/api/briefings/email','POST',{snapshot,index});}
  freshQueryResult(conversationId:string,runId:string) { return this.get(freshResultSchema,'/api/chat/result','POST',{conversationId,runId}); }
  readFreshQueryEmail(conversationId:string,runId:string,index:number) { return this.get(z.object({subject:z.string(),text:z.string().max(6000),excerptOnly:z.boolean()}),'/api/chat/result/email','POST',{conversationId,runId,index}); }
  generateBriefing(requestId:string) { return this.get(briefingSchema,'/api/briefings/now','POST',{requestId}); }
  listBriefings() { return this.get(z.object({ items: z.array(briefingSchema).max(180) }), '/api/briefings'); }
  async clearBriefings() {
    const result = await this.authorized('/api/briefings', 'DELETE');
    if (!result.ok) throw statusError(result.status);
  }
  applications() { return this.get(z.object({ items: z.array(applicationSchema).max(40) }), '/api/applications'); }
  createApplication(jobKey: string, requirements: string, facts: string) {
    return this.get(applicationSchema, '/api/applications', 'POST', { jobKey, requirements, facts, consent: true });
  }
  editApplication(id: string, revision: string, requirements: string, facts: string, coverNote: string) {
    return this.get(applicationSchema, '/api/applications/' + encodeURIComponent(id), 'PUT', { revision, requirements, facts, coverNote, consent: true });
  }
  reviewApplication(id: string, revision: string) {
    return this.get(applicationReviewSchema, '/api/applications/' + encodeURIComponent(id) + '/review', 'POST', { revision });
  }
  approveApplication(id: string, revision: string, token: string) {
    return this.get(applicationHandoffSchema, '/api/applications/' + encodeURIComponent(id) + '/approve', 'POST', { revision, token, consent: true });
  }
  reviewSubmission(id: string, revision: string, contact: ApplicationContact) {
    return this.get(submissionReviewSchema, '/api/applications/' + encodeURIComponent(id) + '/submission-review', 'POST', { revision, contact, consent: true }, 20000);
  }
  submitApplication(id: string, revision: string, token: string, contact: ApplicationContact) {
    return this.get(applicationSchema.refine(d => ['submission_unknown', 'submission_accepted'].includes(d.status)),
      '/api/applications/' + encodeURIComponent(id) + '/submit', 'POST', { revision, token, contact, consent: true, notPreviouslySubmitted: true }, 30000);
  }
  reportApplicationSubmitted(id: string, revision: string) {
    return this.get(applicationSchema, '/api/applications/' + encodeURIComponent(id) + '/submitted', 'POST', { revision, consent: true });
  }
  async deleteApplications(id?: string) {
    const result = await this.authorized('/api/applications' + (id ? '/' + encodeURIComponent(id) : ''), 'DELETE');
    if (!result.ok) throw statusError(result.status);
  }
  monitoringSettings() { return this.get(monitoringStatusSchema, '/api/job-monitoring/settings'); }
  configureMonitoring(input: JobMonitoringInput) { return this.get(monitoringSettingsSchema, '/api/job-monitoring/settings', 'PUT', { ...input, consent: true }); }
  async disableMonitoring() {
    const result = await this.authorized('/api/job-monitoring/settings', 'DELETE');
    if (!result.ok) throw statusError(result.status);
  }
  discoveryStatus() { return this.get(discoveryStatusSchema, '/api/job-discovery/status'); }
  discoverJobs(query: string, location: string, notify: boolean) { return this.get(discoveryResultSchema, '/api/job-discovery/search', 'POST', { query, location, notify, consent: true }, 30000); }
  verifyJob(key: string) { return this.get(jobVerificationSchema, '/api/job-discovery/verify', 'POST', { key }, 20000); }
  discoveredJobs(offset = 0) { return this.get(discoveryHistorySchema, '/api/job-discovery?offset=' + offset); }
  async clearDiscoveredJobs() {
    const result = await this.authorized('/api/job-discovery', 'DELETE');
    if (!result.ok) throw statusError(result.status);
  }
  calendarStatus() { return this.get(calendarStatusSchema, '/api/integrations/calendar/status'); }
  async calendarStart(writeAccess = false) {
    const result = await this.get(z.object({ authorizationUrl: z.string() }), '/api/integrations/calendar/start', 'POST', { consent: true, ...(writeAccess ? { writeAccess: true } : {}) });
    const url = googleAuthorizationUrl(result.authorizationUrl);
    const params = new URL(url).searchParams;
    if (params.get('scope') !== 'https://www.googleapis.com/auth/calendar.events.owned' + (writeAccess ? '' : '.readonly')) throw new ApiError(0, 'Unexpected Calendar permissions.');
    return url;
  }
  calendarComplete(proof: string) { return this.get(z.object({ connected: z.boolean() }), '/api/integrations/calendar/complete', 'POST', { proof }); }
  calendarDisconnect() { return this.get(z.object({ disconnected: z.boolean(), revoked: z.boolean() }), '/api/integrations/calendar/connection', 'DELETE'); }
  calendarPreview(input: ManualCalendarInput) {
    return this.get(calendarPreviewSchema, '/api/integrations/calendar/events/preview', 'POST', input);
  }
  calendarCreate(requestId: string, event: CalendarPreview) {
    return this.get(z.object({ id: z.string().regex(/^[0-9a-f]{32}$/) }), '/api/integrations/calendar/events/create', 'POST', { requestId, event, consent: true }, 25000);
  }
  async calendarAlarmWatchGrant(connectionId:string,eventIds:string[]) {
    const origin=new URL(this.base);
    if(origin.protocol!=='https:' || origin.origin!==this.base || origin.username || origin.password) throw Error('Background Calendar checking requires an HTTPS Buddy server.');
    const grant=await this.get(z.object({token:z.string().regex(/^[A-Za-z0-9_.-]{1,8192}$/),expiresAt:z.number().int()}),
      '/api/integrations/calendar/events/alarm-watch/grant','POST',{connectionId,eventIds,consent:true});
    return {...grant,origin:origin.origin};
  }
  calendarAlarmStatus(connectionId: string, eventIds: string[]) {
    return this.get(calendarAlarmStatusSchema, '/api/integrations/calendar/events/alarm-status', 'POST', { connectionId,eventIds,consent:true },20000);
  }
  calendarEvents(from: string, to: string, pageToken?: string) {
    const params = new URLSearchParams({ from, to });
    if (pageToken) params.set('pageToken', pageToken);
    return this.get(calendarPageSchema, '/api/integrations/calendar/events?' + params, 'GET', undefined, 20000);
  }
  googleStatus() { return this.get(googleStatusSchema, '/api/integrations/google/status'); }
  async googleStart(intendedEmail: string) {
    const result = await this.get(z.object({ authorizationUrl: z.string() }), '/api/integrations/google/start', 'POST', { intendedEmail, secondaryConsent: true });
    const url = googleAuthorizationUrl(result.authorizationUrl);
    const params = new URL(url).searchParams;
    if (params.get('scope') !== 'https://www.googleapis.com/auth/gmail.readonly' ||
        params.get('login_hint')?.toLowerCase() !== intendedEmail.trim().toLowerCase()) throw new ApiError(0, 'Unexpected Gmail account or permissions.');
    return url;
  }
  googleComplete(proof: string) { return this.get(z.object({ connected: z.boolean(), email: z.string() }), '/api/integrations/google/complete', 'POST', { proof }); }
  googleDisconnect() { return this.get(z.object({ disconnected: z.boolean(), revoked: z.boolean() }), '/api/integrations/google/connection', 'DELETE'); }
  gmailSearch(query: string, pageToken?: string) {
    const params = new URLSearchParams({ q: query });
    if (pageToken) params.set('pageToken', pageToken);
    return this.get(z.object({ items: z.array(mailSchema), nextPageToken: z.string().nullable() }), '/api/integrations/google/messages?' + params);
  }
  gmailRead(id: string) { return this.get(mailSchema, '/api/integrations/google/messages/' + encodeURIComponent(id)); }
  emailIntelligenceStatus() { return this.get(z.object({ enabled: z.boolean() }), '/api/integrations/google/intelligence/status'); }
  emailPreview(id: string) { return this.get(emailPreviewSchema, '/api/integrations/google/messages/' + encodeURIComponent(id) + '/intelligence/preview', 'POST', {}, 20000); }
  emailAnalyze(id: string, previewId: string, consent: true) {
    return this.get(emailIntelligenceSchema, '/api/integrations/google/messages/' + encodeURIComponent(id) + '/intelligence/analyze', 'POST', { previewId, consent }, 35000);
  }
  notificationStatus() { return this.get(z.object({ enabled: z.boolean() }), '/api/notifications/status'); }
  notificationRegistration(id: string) { return this.get(z.object({ registered: z.boolean() }), '/api/notifications/devices/' + encodeURIComponent(id)); }
  registerNotification(id: string, token: string, platform: 'android' | 'ios', tracked?: true) {
    return this.get(z.object({ registered: z.boolean(), deliveryBinding: z.string().regex(/^[a-f0-9]{64}$/).optional() }), '/api/notifications/devices/' + encodeURIComponent(id), 'PUT', { token, platform, consent: true, ...(tracked ? { tracked } : {}) });
  }
  notificationDeliveries(id:string) {
    return this.get(z.object({items:z.array(z.object({id:z.uuid(),kind:z.enum(['test','update','briefing_voice','briefing','reminder']),
      status:z.enum(['pending','accepted','unregistered','sender_mismatch','authorization_failed','quota','unavailable','failed']),
      createdAt:z.iso.datetime(),receivedAt:z.iso.datetime().nullable(),display:z.enum(['posted','blocked','unavailable','unknown']).nullable(),
      attempts:z.number().int().min(1).max(3).optional(),retryAt:z.iso.datetime().nullable().optional()})).max(30)}),
      '/api/notifications/devices/'+encodeURIComponent(id)+'/deliveries');
  }
  uploadNotificationReceipts(id: string, items: { deliveryId: string; receivedAt: number; display: 'posted' | 'blocked' | 'unavailable' | 'unknown' }[]) {
    return this.get(z.object({ saved: z.boolean() }), '/api/notifications/devices/' + encodeURIComponent(id) + '/receipts', 'POST', { items });
  }
  removeNotification(id: string) { return this.get(z.object({ registered: z.boolean() }), '/api/notifications/devices/' + encodeURIComponent(id), 'DELETE'); }
  async testNotification(id: string, testId?: string) {
    const res = await this.authorized('/api/notifications/devices/' + encodeURIComponent(id) + '/test', 'POST', testId ? { testId } : {}, 40000);
    if (!res.ok) {
      const diagnostic = z.object({ diagnostic: z.enum(['unregistered', 'sender_mismatch', 'authorization_failed', 'quota', 'unavailable', 'failed', 'not_registered']) }).safeParse(res.value);
      const messages = {
        unregistered: 'FCM token expired. Repair registration and try again.', sender_mismatch: 'Firebase project mismatch: check that the APK and backend use the same project.',
        authorization_failed: 'FCM authorization failed. Check service account IAM and platform messaging credentials.',
        quota: 'FCM is rate limiting messages. Wait before trying again.', unavailable: 'FCM is temporarily unavailable.',
        failed: 'FCM did not confirm acceptance. Check backend configuration and network.', not_registered: 'No active registration. Repair registration first.'
      };
      if (diagnostic.success) throw new ApiError(res.status, messages[diagnostic.data.diagnostic]);
      throw statusError(res.status);
    }
    return validate(z.object({ accepted: z.boolean(), testId: z.uuid().optional() }), res.value);
  }
  backgroundStatus() { return this.get(z.object({ enabled: z.boolean() }), '/api/jobs/status'); }
  backgroundHistory() {
    return this.get(z.object({ items: z.array(z.object({
      id: z.uuid(), kind: z.enum(['maintenance', 'reminder', 'briefing', 'job_monitor']),
      status: z.enum(['queued', 'running', 'completed', 'failed', 'cancelled']),
      scheduledAt: z.iso.datetime({ offset: true }), finishedAt: z.iso.datetime({ offset: true }).nullable(),
      errorCode: z.string().nullable()
    })).max(50) }), '/api/jobs');
  }
  async chat(input: ChatInput): Promise<ChatResult> {
    if(input.allowActions&&!this.consentSettled('actions')||input.useMemory&&!this.consentSettled('memory'))throw new ApiError(409,'Wait for consent withdrawal to finish before starting a new turn.');
    const grants={...(input.allowActions?{actions:this.consentGrant('actions')}:{}),...(input.useMemory?{memory:this.consentGrant('memory')}: {})};
    const signals=[...(input.allowActions?[this.consent.actions.abort.signal]:[]),...(input.useMemory?[this.consent.memory.abort.signal]:[])];
    // A revoked turn must not transparently retry after token rotation.
    const controller=new AbortController();
    const abort=()=>controller.abort();
    for(const signal of signals){if(signal.aborted)abort();signal.addEventListener('abort',abort,{once:true});}
    let res;
    try{res=await this.authorized('/api/chat', 'POST', signals.length?{...input,consentGrants:grants}:input, 45000,controller.signal);}
    finally{for(const signal of signals)signal.removeEventListener('abort',abort);}
    if (!res.ok && ![409, 502, 503].includes(res.status)) throw statusError(res.status);
    const value = resultSchema.safeParse(res.value);
    if (!value.success) throw statusError(res.status);
    return value.data;
  }
}
