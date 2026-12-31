import type { GmailDigest } from '../integrations/gmail-digest/digest';
import { randomUUID } from 'node:crypto';
import { and, count, desc, eq, gt, lte, or, inArray, asc, like, notLike, isNotNull, isNull } from 'drizzle-orm';
import { getDatabase, type Database, type Transaction } from '../db/client';
import { agentRuns, approvals, backgroundJobs, gmailBriefingCheckpoints, gmailBriefingReviewed, briefingPreferences, dailyBriefings, discoveredJobs, googleConnections, calendarConnections, users, type BriefingEmail, type BriefingJob } from '../db/schema';
import type { CalendarEvent } from '../integrations/calendar/client';
import type { BackgroundJob } from '../jobs/repository';
import type { IncrementalBatch } from '../integrations/gmail-digest/incremental';
import { HttpError } from '../errors/http-error';
import { localDate, nextOccurrence, normalizeTimes } from './schedule';

type Settings = { enabled: boolean; time: string; times?: string[]; voiceCall?: boolean; timezone: string; push: boolean; includeGmail?: boolean; includeGmailDigest?: boolean; includeExtendedGmailDigest?: boolean; incrementalGmailBatch?: number | null; includeReminders?: boolean; includeCalendar?: boolean; includeExtendedCalendar?: boolean; includeJobs?: boolean };
const defaults = { enabled: false, time: '08:00', times: ['08:00'], voiceCall: false, timezone: 'UTC', push: false, includeGmail: true, includeGmailDigest: false, includeExtendedGmailDigest: false, includeCalendar: false, includeJobs: false };
const publicSettings = (row?: typeof briefingPreferences.$inferSelect): Settings & { includeGmailDigest: boolean; includeGmail: boolean; includeCalendar: boolean; nextRunAt: Date | null } => row ?
  { enabled: row.enabled, time: row.time, times: normalizeTimes(row.time, row.times), voiceCall: row.voiceCall, timezone: row.timezone, push: row.push, includeGmail: row.includeGmail, includeGmailDigest: row.includeGmailDigest, includeExtendedGmailDigest: row.includeExtendedGmailDigest, incrementalGmailBatch: row.incrementalGmailBatch, includeReminders:row.includeReminders, includeCalendar: row.includeCalendar, includeExtendedCalendar:row.includeExtendedCalendar, includeJobs: row.includeJobs, nextRunAt: row.nextRunAt } : { ...defaults, nextRunAt: null };
export class BriefingRepository {
  constructor(private readonly database: () => Database = getDatabase) {}
  async settings(userId: string) {
    const [row] = await this.database().select().from(briefingPreferences).where(eq(briefingPreferences.userId, userId));
    return publicSettings(row);
  }
  async configure(userId: string, input: Settings, now = new Date()) {
    return this.database().transaction(async tx => {
      const [user] = await tx.select({ id: users.id }).from(users).where(eq(users.id, userId)).for('update');
      if (!user) throw new HttpError(401, 'Authentication required.');
      const includeGmail = input.includeGmail ?? true, includeCalendar = input.includeCalendar ?? false;
      if (input.enabled) {
        if (!includeGmail && !includeCalendar && !input.includeJobs && !input.includeReminders) throw new HttpError(400, 'Select at least one briefing source.');
        if (includeGmail) {
          const [connection] = await tx.select({ id: googleConnections.userId, bindingId: googleConnections.bindingId }).from(googleConnections).where(eq(googleConnections.userId, userId));
          if (!connection?.bindingId) throw new HttpError(409, 'Connect your explicitly selected secondary Gmail first.');
        }
        if (includeCalendar) {
          const [connection] = await tx.select({ id: calendarConnections.userId }).from(calendarConnections).where(eq(calendarConnections.userId, userId));
          if (!connection) throw new HttpError(409, 'Connect Calendar first.');
        }
      }
      let times: string[];
      try { times = normalizeTimes(input.time, input.times); } catch { throw new HttpError(400, 'Choose one to six distinct HH:MM times.'); }
      if (input.voiceCall && !input.push) throw new HttpError(400, 'Voice briefing invitations require push notifications.');
      const next = input.enabled ? nextOccurrence(times, input.timezone, now) : null;
      const values = { ...input, time: times[0]!, times, voiceCall: !!input.voiceCall && input.push, nextSlot: next?.slot ?? null, includeJobs: !!input.includeJobs, includeReminders: !!input.includeReminders, includeGmail, includeGmailDigest: includeGmail && !!input.includeGmailDigest, includeExtendedGmailDigest: input.enabled && includeGmail && !!input.includeGmailDigest && !!input.includeExtendedGmailDigest, incrementalGmailBatch: input.enabled && includeGmail && input.includeGmailDigest ? input.incrementalGmailBatch ?? null : null, includeCalendar, includeExtendedCalendar:input.enabled&&includeCalendar&&!!input.includeExtendedCalendar, revision: randomUUID(), nextRunAt: next?.at ?? null };
      const [preceding]=await tx.select().from(briefingPreferences).where(eq(briefingPreferences.userId,userId));
      if(preceding?.enabled && (!values.enabled || preceding.includeGmail&&!values.includeGmail || preceding.includeGmailDigest&&!values.includeGmailDigest || preceding.includeCalendar&&!values.includeCalendar || preceding.includeExtendedCalendar&&!values.includeExtendedCalendar || preceding.includeReminders&&!values.includeReminders))
        await cancelBriefingProposals(tx,userId,now);
      if (!values.incrementalGmailBatch) {
        await tx.delete(gmailBriefingReviewed).where(eq(gmailBriefingReviewed.userId, userId));
        await tx.delete(gmailBriefingCheckpoints).where(eq(gmailBriefingCheckpoints.userId, userId));
      }
      const [row] = await tx.insert(briefingPreferences).values({ userId, ...values }).onConflictDoUpdate({ target: briefingPreferences.userId, set: values }).returning();
      await tx.update(backgroundJobs).set({ status: 'cancelled', finishedAt: now }).where(and(eq(backgroundJobs.userId, userId), eq(backgroundJobs.kind, 'briefing'), eq(backgroundJobs.status, 'queued')));
      return publicSettings(row);
    });
  }
  async schedule(now: Date) {
    await this.database().transaction(async tx => {
      const rows = await tx.select().from(briefingPreferences).where(and(eq(briefingPreferences.enabled, true), lte(briefingPreferences.nextRunAt, now)))
        .orderBy(briefingPreferences.nextRunAt).limit(50).for('update', { skipLocked: true });
      for (const row of rows) {
        const scheduled = row.nextRunAt!;
        const day = localDate(row.timezone, scheduled), slot = row.nextSlot ?? row.time;
        // No bulk catch-up; stale days are skipped and the next future local occurrence is scheduled.
        if (day === localDate(row.timezone, now) && now.getTime() - scheduled.getTime() < 6 * 3600000) {
          const [existing] = await tx.select({ day: dailyBriefings.localDate }).from(dailyBriefings).where(and(eq(dailyBriefings.userId, row.userId), eq(dailyBriefings.localDate, day), or(eq(dailyBriefings.slot, slot), eq(dailyBriefings.slot, 'legacy'))));
          if (!existing) await tx.insert(backgroundJobs).values({ userId: row.userId, kind: 'briefing', scheduleKey: 'briefing-' + row.userId + '-' + day + '-' + slot + '-' + row.revision,
            scheduledAt: scheduled, nextAttemptAt: scheduled, maxAttempts: 1 }).onConflictDoNothing();
        }
        const next = nextOccurrence(normalizeTimes(row.time, row.times), row.timezone, now);
        await tx.update(briefingPreferences).set({ nextRunAt: next.at, nextSlot: next.slot }).where(eq(briefingPreferences.userId, row.userId));
      }
    });
  }
  async active(job: BackgroundJob): Promise<{ day: string; slot?: string; revision: string; push: boolean; voiceCall?: boolean; includeGmail: boolean; includeGmailDigest: boolean; includeExtendedGmailDigest?: boolean; incrementalGmailBatch?: number | null; includeReminders?: boolean; includeCalendar: boolean; includeExtendedCalendar?: boolean; timezone?: string; includeJobs?: boolean } | null> {
    if (!job.userId || !job.scheduleKey) return null;
    const [row] = await this.database().select().from(briefingPreferences).where(and(eq(briefingPreferences.userId, job.userId), eq(briefingPreferences.enabled, true)));
    if (!row) return null;
    const day = localDate(row.timezone, job.scheduledAt);
    const slot = normalizeTimes(row.time, row.times).find(time => job.scheduleKey === 'briefing-' + row.userId + '-' + day + '-' + time + '-' + row.revision);
    // Pre-migration queued jobs do not authorize new sends; scheduler resumes future times.
    if (!slot) return null;
    return { day, slot, voiceCall: row.voiceCall, revision: row.revision, push: row.push, includeGmail: row.includeGmail, includeGmailDigest: row.includeGmailDigest, includeExtendedGmailDigest: row.includeExtendedGmailDigest, incrementalGmailBatch: row.incrementalGmailBatch, includeReminders:row.includeReminders, timezone: row.timezone, includeCalendar: row.includeCalendar, includeExtendedCalendar:row.includeExtendedCalendar, includeJobs: row.includeJobs };
  }
  async recentJobs(userId: string, scheduledAt: Date) {
    const recent = await this.database().select({ title: discoveredJobs.title, company: discoveredJobs.company, location: discoveredJobs.location })
      .from(discoveredJobs).where(and(eq(discoveredJobs.userId, userId), gt(discoveredJobs.discoveredAt, new Date(+scheduledAt - 86400000)), lte(discoveredJobs.discoveredAt, scheduledAt)))
      .orderBy(desc(discoveredJobs.discoveredAt), desc(discoveredJobs.key)).limit(6);
    return { jobs: recent.slice(0,5), truncated: recent.length > 5 };
  }
  async freshSettings(userId: string) {
    const [row] = await this.database().select().from(briefingPreferences).where(eq(briefingPreferences.userId,userId));
    return row?.enabled ? row : null;
  }
  /** Owner-bound access to an already disclosed snapshot. Every interactive
   * turn rechecks current saved consent and the original account connection. */
  async sessionSnapshot(userId:string,key:{day:string;slot:string},db:Transaction|Database=this.database()) {
    const [row]=await db.select({snapshot:dailyBriefings,pref:briefingPreferences,
      gmail:{binding:googleConnections.bindingId,connectedAt:googleConnections.connectedAt},
      calendar:{connectedAt:calendarConnections.connectedAt,id:calendarConnections.connectionId}})
      .from(dailyBriefings).innerJoin(briefingPreferences,eq(briefingPreferences.userId,dailyBriefings.userId))
      .leftJoin(googleConnections,eq(googleConnections.userId,dailyBriefings.userId))
      .leftJoin(calendarConnections,eq(calendarConnections.userId,dailyBriefings.userId))
      .where(and(eq(dailyBriefings.userId,userId),eq(dailyBriefings.localDate,key.day),eq(dailyBriefings.slot,key.slot)));
    if(!row?.pref.enabled)return null;
    const {snapshot,pref,gmail,calendar}=row;
    const access={
      gmail:!!(pref.includeGmail&&(!snapshot.gmailDigest||pref.includeGmailDigest)&&gmail?.binding&&gmail.connectedAt<=snapshot.generatedAt&&
        (!snapshot.gmailBindingId||snapshot.gmailBindingId===gmail.binding)),
      calendar:!!(pref.includeCalendar&&calendar&&calendar.connectedAt<=snapshot.generatedAt&&(pref.includeExtendedCalendar||snapshot.events.length<=10)),
      reminders:pref.includeReminders,jobs:pref.includeJobs
    };
    return {snapshot,access,timezone:pref.timezone,calendarBinding:calendar?.id,revision:pref.revision,binding:gmail?.binding??null};
  }
  async manualSnapshot(userId: string, slot: string) {
    const [row] = await this.database().select().from(dailyBriefings).where(and(eq(dailyBriefings.userId,userId),eq(dailyBriefings.slot,slot)));
    return row;
  }
  async storeManual(userId: string, setting: {day:string;slot:string;revision:string}, data: Parameters<BriefingRepository['store']>[2], now: Date, incremental?: {batch:IncrementalBatch;previousRevision?:string}) {
    return this.database().transaction(async tx => {
      const [pref] = await tx.select().from(briefingPreferences).where(and(eq(briefingPreferences.userId,userId),eq(briefingPreferences.enabled,true),eq(briefingPreferences.revision,setting.revision))).for('update');
      if (!pref) return null;
      const [prior] = await tx.select().from(dailyBriefings).where(and(eq(dailyBriefings.userId,userId),eq(dailyBriefings.slot,setting.slot)));
      if (prior) return prior;
      const [total] = await tx.select({n:count()}).from(dailyBriefings).where(and(eq(dailyBriefings.userId,userId),eq(dailyBriefings.localDate,setting.day),like(dailyBriefings.slot,'manual-%')));
      if (total.n >= 6) throw new HttpError(429,'Daily on-demand briefing limit reached.');
      if (incremental) {
        const { batch, previousRevision } = incremental;
        if (!pref.incrementalGmailBatch) return null;
        const [connection] = await tx.select({bindingId:googleConnections.bindingId}).from(googleConnections).where(eq(googleConnections.userId,userId));
        const [previous] = await tx.select().from(gmailBriefingCheckpoints).where(eq(gmailBriefingCheckpoints.userId,userId));
        if (connection?.bindingId !== batch.bindingId || previous?.revision !== previousRevision) return null;
      }
      const [saved] = await tx.insert(dailyBriefings).values({userId,localDate:setting.day,slot:setting.slot,generatedAt:now,...data,...(data.incrementalReview?{incrementalReview:{...data.incrementalReview,revision:setting.revision}}:{})}).onConflictDoNothing().returning();
      if (!saved) return null;
      if (incremental) {
        const {batch} = incremental;
        if (batch.ids.length) await tx.insert(gmailBriefingReviewed).values(batch.ids.map(messageId=>({userId,bindingId:batch.bindingId,messageId}))).onConflictDoNothing();
        if(batch.redactedIds?.length)await tx.update(gmailBriefingReviewed).set({securityRedacted:true}).where(and(eq(gmailBriefingReviewed.userId,userId),eq(gmailBriefingReviewed.bindingId,batch.bindingId),inArray(gmailBriefingReviewed.messageId,batch.redactedIds)));
        if(batch.offeredIds?.length)await tx.update(gmailBriefingReviewed).set({lastOfferedAt:now}).where(and(eq(gmailBriefingReviewed.userId,userId),eq(gmailBriefingReviewed.bindingId,batch.bindingId),inArray(gmailBriefingReviewed.messageId,batch.offeredIds)));
        const values = {userId,bindingId:batch.bindingId,cursor:batch.cursor,revision:randomUUID()};
        await tx.insert(gmailBriefingCheckpoints).values(values).onConflictDoUpdate({target:gmailBriefingCheckpoints.userId,set:values});
      }
      return saved;
    });
  }
  async incrementalState(userId: string) {
    const [connection] = await this.database().select({ bindingId: googleConnections.bindingId }).from(googleConnections).where(eq(googleConnections.userId, userId));
    if (!connection?.bindingId) throw new HttpError(409, 'Connect secondary Gmail.');
    const bindingId = connection.bindingId;
    const [checkpoint] = await this.database().select().from(gmailBriefingCheckpoints).where(and(eq(gmailBriefingCheckpoints.userId,userId),eq(gmailBriefingCheckpoints.bindingId,bindingId)));
    return { bindingId, checkpoint };
  }
  async presentedCount(userId:string,bindingId:string,ids:string[]) {
    if(!ids.length)return 0;
    const [row]=await this.database().select({n:count()}).from(gmailBriefingReviewed).where(and(eq(gmailBriefingReviewed.userId,userId),eq(gmailBriefingReviewed.bindingId,bindingId),inArray(gmailBriefingReviewed.messageId,ids),isNotNull(gmailBriefingReviewed.presentedAt)));
    return row.n;
  }
  async unpresentedUnread(userId:string,bindingId:string,limit:number) {
    return (await this.database().select({id:gmailBriefingReviewed.messageId}).from(gmailBriefingReviewed)
      .where(and(eq(gmailBriefingReviewed.userId,userId),eq(gmailBriefingReviewed.bindingId,bindingId),isNull(gmailBriefingReviewed.presentedAt),eq(gmailBriefingReviewed.securityRedacted,false)))
      .orderBy(asc(gmailBriefingReviewed.lastOfferedAt),asc(gmailBriefingReviewed.messageId)).limit(limit)).map(r=>r.id);
  }
  async acknowledgeGmailHighlights(userId:string,key:{day:string;slot:string},indices:number[],now=new Date()) {
    return this.database().transaction(async tx=>{
      await tx.select({id:users.id}).from(users).where(eq(users.id,userId)).for('update');
      const [pref]=await tx.select().from(briefingPreferences).where(eq(briefingPreferences.userId,userId));
      const [connection]=await tx.select().from(googleConnections).where(eq(googleConnections.userId,userId));
      const [snapshot]=await tx.select().from(dailyBriefings).where(and(eq(dailyBriefings.userId,userId),eq(dailyBriefings.localDate,key.day),eq(dailyBriefings.slot,key.slot)));
      if(!pref?.enabled||!pref.includeGmail||!pref.incrementalGmailBatch||!pref.includeGmailDigest||!connection?.bindingId||snapshot?.gmailBindingId!==connection.bindingId||snapshot.incrementalReview?.revision!==pref.revision)
        throw new HttpError(409,'Gmail presentation authorization changed.');
      const ids=indices.map(index=>snapshot.gmailDigest?.highlights[index]?.messageId);
      if(ids.some(id=>!id))throw new HttpError(400,'Invalid or hidden Gmail highlight.');
      await tx.update(gmailBriefingReviewed).set({presentedAt:now}).where(and(eq(gmailBriefingReviewed.userId,userId),eq(gmailBriefingReviewed.bindingId,connection.bindingId),isNull(gmailBriefingReviewed.presentedAt),inArray(gmailBriefingReviewed.messageId,ids as string[])));
      return {acknowledged:true};
    });
  }
  async knownUnread(userId: string, bindingId: string, ids: string[]) {
    if (!ids.length) return new Set<string>();
    const rows = await this.database().select({ messageId: gmailBriefingReviewed.messageId }).from(gmailBriefingReviewed)
      .where(and(eq(gmailBriefingReviewed.userId,userId), eq(gmailBriefingReviewed.bindingId,bindingId), inArray(gmailBriefingReviewed.messageId,ids)));
    return new Set(rows.map(row=>row.messageId));
  }
  async pendingReminders(userId: string, now: Date) {
    const rows = await this.database().select({id:backgroundJobs.id, at:backgroundJobs.scheduledAt}).from(backgroundJobs)
      .where(and(eq(backgroundJobs.userId,userId),eq(backgroundJobs.kind,'reminder'),or(eq(backgroundJobs.status,'queued'),eq(backgroundJobs.status,'running')),gt(backgroundJobs.scheduledAt,now)))
      .orderBy(asc(backgroundJobs.scheduledAt)).limit(25);
    return rows.map(row=>({id:row.id,at:row.at.toISOString()}));
  }
  async store(job: BackgroundJob, setting: { day: string; slot?: string; revision: string }, data: { sourceStatus: 'available' | 'unavailable' | 'not_requested'; emails: BriefingEmail[]; truncated: boolean; gmailDigest?: GmailDigest; gmailBindingId?: string; calendarStatus?: 'available' | 'unavailable' | 'not_requested'; events?: CalendarEvent[]; calendarTruncated?: boolean; jobsStatus?: 'available' | 'unavailable' | 'not_requested'; jobs?: BriefingJob[]; jobsTruncated?: boolean; incrementalReview?: { previouslyReviewed: number; newReviewed: number; newlyReceived?:number; previouslyPresented?:number;pendingReoffered?:number; sweepComplete: boolean }; reminders?: {id:string;at:string}[]; reminderStatus?: 'available'|'unavailable'|'not_requested' }, now: Date, incremental?: { batch: IncrementalBatch; previousRevision?: string }) {
    return this.database().transaction(async tx => {
      if (!job.userId) return false;
      const [pref] = await tx.select().from(briefingPreferences).where(and(eq(briefingPreferences.userId, job.userId), eq(briefingPreferences.enabled, true), eq(briefingPreferences.revision, setting.revision))).for('update');
      if (!pref) return false;
      // Fence writes after lease recovery; no result from a stale worker.
      const [claim] = await tx.select().from(backgroundJobs).where(and(eq(backgroundJobs.id, job.id), eq(backgroundJobs.status, 'running'), eq(backgroundJobs.attempts, job.attempts), gt(backgroundJobs.leaseExpiresAt, now))).for('update');
      if (!claim) return false;
      if (incremental) {
        const { batch, previousRevision } = incremental;
        if (!pref.incrementalGmailBatch) return false;
        const [connection] = await tx.select({ bindingId: googleConnections.bindingId }).from(googleConnections).where(eq(googleConnections.userId,job.userId));
        if (connection?.bindingId !== batch.bindingId) return false;
        const [previous] = await tx.select().from(gmailBriefingCheckpoints).where(eq(gmailBriefingCheckpoints.userId,job.userId));
        if (previous?.revision !== previousRevision) return false;
      }
      // Serialize the daily limit even if times are repeatedly changed during that day.
      const [total] = await tx.select({ n: count() }).from(dailyBriefings).where(and(eq(dailyBriefings.userId, job.userId), eq(dailyBriefings.localDate, setting.day), notLike(dailyBriefings.slot,'manual-%')));
      if (total.n >= 6) return false;
      const [result] = await tx.insert(dailyBriefings).values({ userId: job.userId, localDate: setting.day, slot: setting.slot ?? 'legacy', generatedAt: now, ...data,...(data.incrementalReview?{incrementalReview:{...data.incrementalReview,revision:setting.revision}}:{}) }).onConflictDoNothing().returning({ day: dailyBriefings.localDate });
      if (result && incremental) {
        const { batch } = incremental;
        if (batch.ids.length) await tx.insert(gmailBriefingReviewed).values(batch.ids.map(messageId=>({userId:job.userId!,bindingId:batch.bindingId,messageId}))).onConflictDoNothing();
        if(batch.redactedIds?.length)await tx.update(gmailBriefingReviewed).set({securityRedacted:true}).where(and(eq(gmailBriefingReviewed.userId,job.userId!),eq(gmailBriefingReviewed.bindingId,batch.bindingId),inArray(gmailBriefingReviewed.messageId,batch.redactedIds)));
        if(batch.offeredIds?.length)await tx.update(gmailBriefingReviewed).set({lastOfferedAt:now}).where(and(eq(gmailBriefingReviewed.userId,job.userId!),eq(gmailBriefingReviewed.bindingId,batch.bindingId),inArray(gmailBriefingReviewed.messageId,batch.offeredIds)));
        const values = { userId:job.userId, bindingId:batch.bindingId, cursor:batch.cursor, revision:randomUUID() };
        await tx.insert(gmailBriefingCheckpoints).values(values).onConflictDoUpdate({ target: gmailBriefingCheckpoints.userId, set: values });
      }
      return !!result;
    });
  }
  async list(userId: string) {
    return this.database().select({ localDate: dailyBriefings.localDate, slot: dailyBriefings.slot, generatedAt: dailyBriefings.generatedAt, sourceStatus: dailyBriefings.sourceStatus, emails: dailyBriefings.emails, truncated: dailyBriefings.truncated, gmailDigest: dailyBriefings.gmailDigest, incrementalReview: dailyBriefings.incrementalReview, reminders: dailyBriefings.reminders, reminderStatus: dailyBriefings.reminderStatus, calendarStatus: dailyBriefings.calendarStatus, events: dailyBriefings.events, calendarTruncated: dailyBriefings.calendarTruncated, jobsStatus: dailyBriefings.jobsStatus, jobs: dailyBriefings.jobs, jobsTruncated: dailyBriefings.jobsTruncated })
      .from(dailyBriefings).where(eq(dailyBriefings.userId, userId)).orderBy(desc(dailyBriefings.generatedAt), desc(dailyBriefings.slot)).limit(180);
  }
  async clear(userId: string) {
    // Disable and invalidate pending work atomically before erasing snapshots.
    await this.database().transaction(async tx => {
      await tx.select({ id: users.id }).from(users).where(eq(users.id, userId)).for('update');
      await tx.update(briefingPreferences).set({ enabled: false, includeGmailDigest: false, includeExtendedGmailDigest: false, incrementalGmailBatch: null, voiceCall: false, nextSlot: null, revision: randomUUID(), nextRunAt: null }).where(eq(briefingPreferences.userId, userId));
      await tx.update(backgroundJobs).set({ status: 'cancelled', finishedAt: new Date() }).where(and(eq(backgroundJobs.userId, userId), eq(backgroundJobs.kind, 'briefing'), eq(backgroundJobs.status, 'queued')));
      await tx.delete(gmailBriefingReviewed).where(eq(gmailBriefingReviewed.userId,userId));
      await tx.delete(gmailBriefingCheckpoints).where(eq(gmailBriefingCheckpoints.userId,userId));
      await cancelBriefingProposals(tx,userId,new Date());
      await tx.delete(dailyBriefings).where(eq(dailyBriefings.userId, userId));
    });
  }
  async prune(now: Date) { await this.database().delete(dailyBriefings).where(lte(dailyBriefings.generatedAt, new Date(now.getTime() - 30 * 86400000))); }
}

// Fail closed for pending briefing proposals when private-source consent changes.
 // Scope to owner and briefing-marked runs; ordinary chat proposals are untouched.
export async function cancelBriefingProposals(tx:Transaction,userId:string,now:Date){
  await tx.update(approvals).set({status:'cancelled',payload:null,decidedAt:now,errorCode:'briefing_authorization_changed'})
    .where(and(eq(approvals.userId,userId),eq(approvals.status,'pending'),
      inArray(approvals.runId,tx.select({id:agentRuns.id}).from(agentRuns).where(isNotNull(agentRuns.briefingReferenceHash)))));
}

/** Call while holding the user lock during OAuth disconnect. Invalidate an in-flight snapshot. */
export async function disableBriefingSource(tx: Transaction, userId: string, source: 'gmail' | 'calendar', now = new Date()) {
  const [row] = await tx.select().from(briefingPreferences).where(eq(briefingPreferences.userId, userId)).for('update');
  if (!row || !(source === 'gmail' ? row.includeGmail : row.includeCalendar)) return;
  await cancelBriefingProposals(tx,userId,now);
  const includeGmail = source === 'gmail' ? false : row.includeGmail;
  const includeCalendar = source === 'calendar' ? false : row.includeCalendar;
  const enabled = row.enabled && (includeGmail || includeCalendar || row.includeJobs || row.includeReminders);
  await tx.update(briefingPreferences).set({ includeGmail, includeGmailDigest: includeGmail && row.includeGmailDigest, includeExtendedGmailDigest: enabled && includeGmail && row.includeGmailDigest && row.includeExtendedGmailDigest, incrementalGmailBatch: includeGmail ? row.incrementalGmailBatch : null, includeCalendar, includeExtendedCalendar:includeCalendar&&row.includeExtendedCalendar, enabled, voiceCall: enabled && row.voiceCall, nextSlot: enabled ? row.nextSlot : null, nextRunAt: enabled ? row.nextRunAt : null, revision: randomUUID() }).where(eq(briefingPreferences.userId, userId));
  await tx.update(backgroundJobs).set({ status: 'cancelled', finishedAt: now }).where(and(eq(backgroundJobs.userId, userId), eq(backgroundJobs.kind, 'briefing'), eq(backgroundJobs.status, 'queued')));
}
