import {assertChatConsent,registerConsentRun} from '../services/chat-consent';
import { nextRecurringTime } from '../agents/recurring-alarm';
import { randomUUID } from 'node:crypto';
import { and, count, desc, eq, lte, ne } from 'drizzle-orm';
import { getDatabase, type Database, type Transaction } from '../db/client';
import { backgroundJobs, approvals, agentRuns, conversations, users, calendarConnections, googleConnections, briefingPreferences } from '../db/schema';
import { HttpError } from '../errors/http-error';
import { createMemoryInTransaction } from '../memory/repository';
import { createReminderInTransaction } from '../jobs/repository';
import { configureMonitoringInTransaction } from '../monitoring/repository';
import { sourceFingerprint } from '../monitoring/types';
import { discoveryConfig } from '../discovery/source';
import { jobsConfig } from '../jobs/config';
import { CalendarService } from '../integrations/calendar/service';
import { calendarWritesEnabled } from '../integrations/calendar/config';
import { validateEvent } from '../integrations/calendar/event';
import {equivalentApproval,equivalentCalendarClaim} from './identity-repository';
import { actionFingerprint, semanticActionFingerprint, semanticActionIdentity, actionSchema, parseAction, type ApprovalAction } from './actions';

type Row = typeof approvals.$inferSelect;
const missing = () => new HttpError(404, 'Approval not found.');
const conflict = () => new HttpError(409, 'Approval is no longer actionable or the preview changed.');
const MAX_PENDING = 20;
const TTL = 10 * 60000;
function view(row: Row) {
  const { id, runId, kind, status, payload, fingerprint, resultId, errorCode, createdAt, expiresAt, decidedAt } = row;
  return { id, runId, kind, status, payload, fingerprint, resultId, errorCode, createdAt, expiresAt, decidedAt };
}
async function expire(tx: Database | Transaction, now: Date, userId?: string) {
  await tx.update(approvals).set({ status: 'expired', payload: null, decidedAt: now, errorCode: 'expired' })
    .where(and(eq(approvals.status, 'pending'), lte(approvals.expiresAt, now), userId ? eq(approvals.userId, userId) : undefined));
}
async function runFor(tx: Transaction, userId: string, runId: string) {
  const [run] = await tx.select({ sessionId:agentRuns.sessionId, actionsGrant:agentRuns.actionsGrant,memoryGrant:agentRuns.memoryGrant,status: agentRuns.status, allowActions: agentRuns.allowActions, leaseExpiresAt: agentRuns.leaseExpiresAt, briefingReferenceHash:agentRuns.briefingReferenceHash })
    .from(agentRuns).innerJoin(conversations, eq(agentRuns.conversationId, conversations.id))
    .where(and(eq(agentRuns.id, runId), eq(conversations.userId, userId))).for('update', { of: agentRuns });
  return run;
}
async function lockUser(tx: Transaction, userId: string) {
  const [user] = await tx.select({ id: users.id }).from(users).where(eq(users.id, userId)).for('update');
  if (!user) throw new HttpError(401, 'Authentication required.');
}
function validateSchedule(action: ApprovalAction, now: Date, enabled: () => boolean) {
  if (action.kind !== 'schedule_reminder') return;
  if (!action.deviceAlarm && !enabled()) throw new HttpError(503, 'Background jobs are disabled.');
  const ms = new Date(action.scheduledAt).getTime() - now.getTime();
  const rule=action.deviceAlarm?.recurrence;
  if(rule && +nextRecurringTime(rule,new Date(Date.parse(action.scheduledAt)-1))! !== Date.parse(action.scheduledAt))throw new HttpError(400,'Invalid recurring alarm occurrence.');
  if (!Number.isFinite(ms) || ms < 5000 || ms > 30 * 86400000) throw new HttpError(400, 'Schedule 5 seconds to 30 days in the future.');
}

export class ApprovalRepository {
  constructor(private readonly database: () => Database = getDatabase, private readonly jobsEnabled = () => !!jobsConfig(),
    private readonly calendar = new CalendarService(database), private readonly writesEnabled = calendarWritesEnabled, private readonly jobSources = discoveryConfig) {}
  private validateMonitor(action: ApprovalAction) {
    if (action.kind !== 'job_monitor_configure') return;
    const sources = this.jobSources();
    if (!this.jobsEnabled() || !sources.length || action.sourceFingerprint !== sourceFingerprint(sources) ||
        action.sourceFingerprint !== sourceFingerprint(action.sources)) throw conflict();
  }
  async propose(userId: string, runId: string, callId: string, name: string, input: unknown, now = new Date(), source?:{gmail?:string;calendar?:string;reminder?:{id:string;at:string};revision?:string}) {
    const action = parseAction(name, input);
    validateSchedule(action, now, this.jobsEnabled);
    return this.database().transaction(async tx => {
      await lockUser(tx, userId);
      const run = await runFor(tx, userId, runId);
      if (!run?.allowActions || run.status !== 'running' || run.leaseExpiresAt <= now) throw conflict();
      if(run.sessionId)await assertChatConsent(tx,userId,{sessionId:run.sessionId,actions:run.actionsGrant??undefined,memory:run.memoryGrant??undefined});
      if(source?.gmail||source?.calendar||source?.reminder){
        const [pref]=run.briefingReferenceHash||source.revision?await tx.select().from(briefingPreferences).where(eq(briefingPreferences.userId,userId)):[undefined];
        if((run.briefingReferenceHash||source.revision)&&(!pref?.enabled||source.gmail&&(!pref.includeGmail||!source.revision&&!pref.includeGmailDigest)||source.calendar&&!pref.includeCalendar||source.revision&&source.revision!==pref.revision))throw conflict();
        if(source.reminder){
          if(!pref?.includeReminders||!source.revision)throw conflict();
          const [job]=await tx.select().from(backgroundJobs).where(and(eq(backgroundJobs.userId,userId),eq(backgroundJobs.id,source.reminder.id),eq(backgroundJobs.kind,'reminder'))).for('update');
          if(!job||!['queued','running'].includes(job.status)||job.scheduledAt<=now||job.scheduledAt.toISOString()!==source.reminder.at)throw conflict();
        }
        if(source.gmail){
          const [connection]=await tx.select({binding:googleConnections.bindingId}).from(googleConnections).where(eq(googleConnections.userId,userId));
          if(connection?.binding!==source.gmail)throw conflict();
        }
        if(source.calendar){
          const [connection]=await tx.select({binding:calendarConnections.connectionId}).from(calendarConnections).where(eq(calendarConnections.userId,userId));
          if(connection?.binding!==source.calendar)throw conflict();
        }
      }
      if (action.kind === 'calendar_create') {
        validateEvent(action, now);
        const [connection] = await tx.select().from(calendarConnections).where(eq(calendarConnections.userId, userId));
        if (!this.writesEnabled() || !connection?.writeAccess || connection.connectionId !== action.connectionId) throw conflict();
      }
      this.validateMonitor(action);
      await expire(tx, now, userId);
      const [existing] = await tx.select().from(approvals).where(and(eq(approvals.runId, runId), eq(approvals.callId, callId)));
      if (existing) {
        if (existing.fingerprint !== actionFingerprint(existing.id, userId, runId, action)) throw conflict();
        return existing.id;
      }
      if (await equivalentApproval(tx,userId,action,true)||await equivalentCalendarClaim(tx,userId,action))
        throw new HttpError(409,'An identical action or equivalent action may already exist. Check Approvals before proposing it again.');
      const [pending] = await tx.select({ n: count() }).from(approvals).where(and(eq(approvals.userId, userId), eq(approvals.status, 'pending')));
      const [perRun] = await tx.select({ n: count() }).from(approvals).where(eq(approvals.runId, runId));
      if (pending.n >= MAX_PENDING || perRun.n >= 3) throw new HttpError(409, 'Approval limit reached.');
      const id = randomUUID();
      await tx.insert(approvals).values({ id, userId, runId, callId, kind: action.kind, payload: action,
        fingerprint: actionFingerprint(id, userId, runId, action), semanticFingerprint:semanticActionFingerprint(id,userId,action), semanticIdentity:semanticActionIdentity(userId,action), createdAt: now, expiresAt: new Date(now.getTime() + TTL) });
      return id;
    });
  }
  async list(userId: string, now = new Date()) {
    await expire(this.database(), now, userId);
    const pending = await this.database().select().from(approvals).where(and(eq(approvals.userId, userId), eq(approvals.status, 'pending'))).orderBy(desc(approvals.createdAt), desc(approvals.id)).limit(MAX_PENDING);
    const history = await this.database().select().from(approvals).where(and(eq(approvals.userId, userId), ne(approvals.status, 'pending'))).orderBy(desc(approvals.createdAt), desc(approvals.id)).limit(50);
    return [...pending, ...history].map(view);
  }
  async get(userId: string, id: string, now = new Date()) {
    await expire(this.database(), now, userId);
    const [row] = await this.database().select().from(approvals).where(and(eq(approvals.userId, userId), eq(approvals.id, id)));
    if (!row) throw missing();
    return view(row);
  }
  async decide(userId: string, id: string, fingerprint: string, decision: 'approve' | 'reject', at?: Date, deviceAlarmConsent = false, recurringAlarmConsent=false) {
    const outcome = await this.database().transaction(async tx => {
      await lockUser(tx, userId);
      // Lock run before approval to keep ordering consistent with chat completion.
      const [candidate] = await tx.select({ runId: approvals.runId }).from(approvals).where(and(eq(approvals.id, id), eq(approvals.userId, userId)));
      if (!candidate) throw missing();
      const run = await runFor(tx, userId, candidate.runId);
      const [row] = await tx.select().from(approvals).where(and(eq(approvals.id, id), eq(approvals.userId, userId))).for('update');
      if (!row) throw missing();
      const now = at ?? new Date();
      if (row.fingerprint !== fingerprint) throw conflict();
      if (row.status !== 'pending') {
        if (row.status === 'expired' || row.status === 'cancelled' || (decision === 'approve' && ['executed', 'failed'].includes(row.status)) || (decision === 'reject' && row.status === 'rejected')) return view(row);
        throw conflict();
      }
      let verifiedSemantic=row.semanticFingerprint;
      let identity=row.semanticIdentity;
      const finish = async (status: Row['status'], resultId: string | null = null, errorCode: string | null = null) => {
        const [updated] = await tx.update(approvals).set({ status, resultId, errorCode, payload: null, semanticFingerprint:verifiedSemantic, semanticIdentity:identity, decidedAt: now }).where(eq(approvals.id, id)).returning();
        return view(updated);
      };
      if (row.expiresAt <= now) return finish('expired', null, 'expired');
      if (decision === 'reject') return finish('rejected');
      if (!run?.allowActions || (run.status === 'running' && run.leaseExpiresAt <= now) || !['running', 'completed'].includes(run.status)) return finish('cancelled', null, 'run_not_completed');
      if(run.sessionId){
        try{await assertChatConsent(tx,userId,{sessionId:run.sessionId,actions:run.actionsGrant??undefined,memory:run.memoryGrant??undefined});}
        catch{return finish('cancelled',null,'consent_revoked');}
      }
      if (run.status !== 'completed') throw new HttpError(409, 'Wait for the proposing chat turn to finish.');
      const parsed = actionSchema.safeParse(row.payload);
      if (!parsed.success || parsed.data.kind !== row.kind || actionFingerprint(id, userId, row.runId, parsed.data) !== row.fingerprint) return finish('failed', null, 'invalid_preview');
      const action = parsed.data;
      // Legacy pending rows still have the exact validated payload. Preserve only
      // its salted semantic digest before erasing it, including uncertain writes.
      verifiedSemantic??=semanticActionFingerprint(row.id,userId,action);
      identity??=semanticActionIdentity(userId,action);
      // Pending duplicate legacy records may predate the index. Only already
      // attempted effects block the exact approval at execution time.
      if(await equivalentApproval(tx,userId,action,false,id)||await equivalentCalendarClaim(tx,userId,action))return finish('cancelled',null,'duplicate_action');
      if(action.kind==='schedule_reminder' && action.deviceAlarm?.recurrence && !recurringAlarmConsent)throw new HttpError(409,'Review the recurring alarm on the updated Android app.');
      if (action.kind === 'schedule_reminder' && action.deviceAlarm && !deviceAlarmConsent) throw new HttpError(409, 'Review and approve this alarm on the updated Android app.');
      if (action.kind === 'calendar_create') {
        // Durable at-most-once dispatch claim. A process crash or uncertain network response
        // leaves an honest unknown outcome; neither client retries nor workers resend.
        const [connection] = await tx.select().from(calendarConnections).where(eq(calendarConnections.userId, userId));
        try { validateEvent(action, now); } catch { return finish('failed', null, 'action_failed'); }
        if (!this.writesEnabled() || !connection?.writeAccess || connection.connectionId !== action.connectionId) return finish('failed', null, 'action_failed');
        const claimed = await finish('failed', null, 'calendar_outcome_unknown');
        return { claimed, action, consent:run.sessionId?{sessionId:run.sessionId,actions:run.actionsGrant??undefined,memory:run.memoryGrant??undefined}:undefined };
      }
      try {
        // Only trusted, local transactional actions. No model invocation, network calls or arbitrary tool execution.
        // Savepoint rolls back any partial action before recording a sanitized failure.
        const resultId = await tx.transaction(async actionTx => {
          validateSchedule(action, now, this.jobsEnabled);
          if (action.kind === 'memory_store') return (await createMemoryInTransaction(actionTx, userId, { title: action.title, content: action.content })).id;
          if (action.kind === 'job_monitor_configure') {
            this.validateMonitor(action);
            const { kind: _kind, sources: _sources, ...input } = action;
            return (await configureMonitoringInTransaction(actionTx, userId, input, now, id)).revision;
          }
          // For a device reminder the server grants the exact preview only.
          // No push job is created; the mobile client still must register the
          // alarm and verify the returned native registration status.
          if (action.deviceAlarm) return id;
          return (await createReminderInTransaction(actionTx, userId, id, new Date(action.scheduledAt), now)).id;
        });
        return finish('executed', resultId);
      } catch {
        return finish('failed', null, 'action_failed');
      }
    });
    if (!('claimed' in outcome)) return outcome;
    const registered=registerConsentRun('approval:'+id,userId,outcome.consent);
    // An already-claimed approval is terminal to all other callers. Recheck the
    // original connection and time under the owner lock before sending anything.
    try {
      return await this.database().transaction(async tx => {
        await lockUser(tx, userId);
        const run = await runFor(tx, userId, outcome.claimed.runId);
        const [row] = await tx.select().from(approvals).where(and(eq(approvals.userId, userId), eq(approvals.id, id))).for('update');
        if (!row || run?.status !== 'completed' || row.errorCode !== 'calendar_outcome_unknown' || row.fingerprint !== fingerprint) return outcome.claimed;
        const check=async()=>{registered.signal.throwIfAborted();await assertChatConsent(tx,userId,outcome.consent);registered.signal.throwIfAborted();};
        try{await check();}catch{
          const [cancelled]=await tx.update(approvals).set({status:'cancelled',errorCode:'consent_revoked'}).where(eq(approvals.id,id)).returning();
          return view(cancelled);
        }
        const { kind: _kind, ...event } = outcome.action;
        const resultId = outcome.consent?await this.calendar.createApproved(tx,userId,id,event,new Date(),{signal:registered.signal,check}):await this.calendar.createApproved(tx, userId, id, event, new Date());
        if (!resultId) return outcome.claimed;
        const [updated] = await tx.update(approvals).set({ status: 'executed', resultId, errorCode: null }).where(eq(approvals.id, id)).returning();
        return view(updated);
      });
    } catch {
      // The provider may have accepted the request before a timeout; never claim failure
      // means no event exists. User must inspect Calendar before making another request.
      return outcome.claimed;
    } finally {registered.release();}
  }
  async prune(now: Date) {
    await expire(this.database(), now);
    await this.database().delete(approvals).where(and(ne(approvals.status, 'pending'), lte(approvals.decidedAt, new Date(now.getTime() - 30 * 86400000))));
  }
}
