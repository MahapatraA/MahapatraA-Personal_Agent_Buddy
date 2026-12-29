import type { GmailDigest } from '../integrations/gmail-digest/digest';
import { randomUUID } from 'node:crypto';
import { and, count, desc, eq, gt, lte, or } from 'drizzle-orm';
import { getDatabase, type Database, type Transaction } from '../db/client';
import { backgroundJobs, briefingPreferences, dailyBriefings, discoveredJobs, googleConnections, calendarConnections, users, type BriefingEmail, type BriefingJob } from '../db/schema';
import type { CalendarEvent } from '../integrations/calendar/client';
import type { BackgroundJob } from '../jobs/repository';
import { HttpError } from '../errors/http-error';
import { localDate, nextOccurrence, normalizeTimes } from './schedule';

type Settings = { enabled: boolean; time: string; times?: string[]; voiceCall?: boolean; timezone: string; push: boolean; includeGmail?: boolean; includeGmailDigest?: boolean; includeExtendedGmailDigest?: boolean; includeCalendar?: boolean; includeJobs?: boolean };
const defaults = { enabled: false, time: '08:00', times: ['08:00'], voiceCall: false, timezone: 'UTC', push: false, includeGmail: true, includeGmailDigest: false, includeExtendedGmailDigest: false, includeCalendar: false, includeJobs: false };
const publicSettings = (row?: typeof briefingPreferences.$inferSelect): Settings & { includeGmailDigest: boolean; includeGmail: boolean; includeCalendar: boolean; nextRunAt: Date | null } => row ?
  { enabled: row.enabled, time: row.time, times: normalizeTimes(row.time, row.times), voiceCall: row.voiceCall, timezone: row.timezone, push: row.push, includeGmail: row.includeGmail, includeGmailDigest: row.includeGmailDigest, includeExtendedGmailDigest: row.includeExtendedGmailDigest, includeCalendar: row.includeCalendar, includeJobs: row.includeJobs, nextRunAt: row.nextRunAt } : { ...defaults, nextRunAt: null };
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
        if (!includeGmail && !includeCalendar && !input.includeJobs) throw new HttpError(400, 'Select at least one briefing source.');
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
      const values = { ...input, time: times[0]!, times, voiceCall: !!input.voiceCall && input.push, nextSlot: next?.slot ?? null, includeJobs: !!input.includeJobs, includeGmail, includeGmailDigest: includeGmail && !!input.includeGmailDigest, includeExtendedGmailDigest: input.enabled && includeGmail && !!input.includeGmailDigest && !!input.includeExtendedGmailDigest, includeCalendar, revision: randomUUID(), nextRunAt: next?.at ?? null };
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
  async active(job: BackgroundJob): Promise<{ day: string; slot?: string; revision: string; push: boolean; voiceCall?: boolean; includeGmail: boolean; includeGmailDigest: boolean; includeExtendedGmailDigest?: boolean; includeCalendar: boolean; includeJobs?: boolean } | null> {
    if (!job.userId || !job.scheduleKey) return null;
    const [row] = await this.database().select().from(briefingPreferences).where(and(eq(briefingPreferences.userId, job.userId), eq(briefingPreferences.enabled, true)));
    if (!row) return null;
    const day = localDate(row.timezone, job.scheduledAt);
    const slot = normalizeTimes(row.time, row.times).find(time => job.scheduleKey === 'briefing-' + row.userId + '-' + day + '-' + time + '-' + row.revision);
    // Pre-migration queued jobs do not authorize new sends; scheduler resumes future times.
    if (!slot) return null;
    return { day, slot, voiceCall: row.voiceCall, revision: row.revision, push: row.push, includeGmail: row.includeGmail, includeGmailDigest: row.includeGmailDigest, includeExtendedGmailDigest: row.includeExtendedGmailDigest, includeCalendar: row.includeCalendar, includeJobs: row.includeJobs };
  }
  async recentJobs(userId: string, scheduledAt: Date) {
    const recent = await this.database().select({ title: discoveredJobs.title, company: discoveredJobs.company, location: discoveredJobs.location })
      .from(discoveredJobs).where(and(eq(discoveredJobs.userId, userId), gt(discoveredJobs.discoveredAt, new Date(+scheduledAt - 86400000)), lte(discoveredJobs.discoveredAt, scheduledAt)))
      .orderBy(desc(discoveredJobs.discoveredAt), desc(discoveredJobs.key)).limit(6);
    return { jobs: recent.slice(0,5), truncated: recent.length > 5 };
  }
  async store(job: BackgroundJob, setting: { day: string; slot?: string; revision: string }, data: { sourceStatus: 'available' | 'unavailable' | 'not_requested'; emails: BriefingEmail[]; truncated: boolean; gmailDigest?: GmailDigest; calendarStatus?: 'available' | 'unavailable' | 'not_requested'; events?: CalendarEvent[]; calendarTruncated?: boolean; jobsStatus?: 'available' | 'unavailable' | 'not_requested'; jobs?: BriefingJob[]; jobsTruncated?: boolean }, now: Date) {
    return this.database().transaction(async tx => {
      if (!job.userId) return false;
      const [pref] = await tx.select().from(briefingPreferences).where(and(eq(briefingPreferences.userId, job.userId), eq(briefingPreferences.enabled, true), eq(briefingPreferences.revision, setting.revision))).for('update');
      if (!pref) return false;
      // Fence writes after lease recovery; no result from a stale worker.
      const [claim] = await tx.select().from(backgroundJobs).where(and(eq(backgroundJobs.id, job.id), eq(backgroundJobs.status, 'running'), eq(backgroundJobs.attempts, job.attempts), gt(backgroundJobs.leaseExpiresAt, now))).for('update');
      if (!claim) return false;
      // Serialize the daily limit even if times are repeatedly changed during that day.
      const [total] = await tx.select({ n: count() }).from(dailyBriefings).where(and(eq(dailyBriefings.userId, job.userId), eq(dailyBriefings.localDate, setting.day)));
      if (total.n >= 6) return false;
      const [result] = await tx.insert(dailyBriefings).values({ userId: job.userId, localDate: setting.day, slot: setting.slot ?? 'legacy', generatedAt: now, ...data }).onConflictDoNothing().returning({ day: dailyBriefings.localDate });
      return !!result;
    });
  }
  async list(userId: string) {
    return this.database().select({ localDate: dailyBriefings.localDate, slot: dailyBriefings.slot, generatedAt: dailyBriefings.generatedAt, sourceStatus: dailyBriefings.sourceStatus, emails: dailyBriefings.emails, truncated: dailyBriefings.truncated, gmailDigest: dailyBriefings.gmailDigest, calendarStatus: dailyBriefings.calendarStatus, events: dailyBriefings.events, calendarTruncated: dailyBriefings.calendarTruncated, jobsStatus: dailyBriefings.jobsStatus, jobs: dailyBriefings.jobs, jobsTruncated: dailyBriefings.jobsTruncated })
      .from(dailyBriefings).where(eq(dailyBriefings.userId, userId)).orderBy(desc(dailyBriefings.generatedAt), desc(dailyBriefings.slot)).limit(180);
  }
  async clear(userId: string) {
    // Disable and invalidate pending work atomically before erasing snapshots.
    await this.database().transaction(async tx => {
      await tx.select({ id: users.id }).from(users).where(eq(users.id, userId)).for('update');
      await tx.update(briefingPreferences).set({ enabled: false, includeGmailDigest: false, includeExtendedGmailDigest: false, voiceCall: false, nextSlot: null, revision: randomUUID(), nextRunAt: null }).where(eq(briefingPreferences.userId, userId));
      await tx.update(backgroundJobs).set({ status: 'cancelled', finishedAt: new Date() }).where(and(eq(backgroundJobs.userId, userId), eq(backgroundJobs.kind, 'briefing'), eq(backgroundJobs.status, 'queued')));
      await tx.delete(dailyBriefings).where(eq(dailyBriefings.userId, userId));
    });
  }
  async prune(now: Date) { await this.database().delete(dailyBriefings).where(lte(dailyBriefings.generatedAt, new Date(now.getTime() - 30 * 86400000))); }
}

/** Call while holding the user lock during OAuth disconnect. Invalidate an in-flight snapshot. */
export async function disableBriefingSource(tx: Transaction, userId: string, source: 'gmail' | 'calendar', now = new Date()) {
  const [row] = await tx.select().from(briefingPreferences).where(eq(briefingPreferences.userId, userId)).for('update');
  if (!row || !(source === 'gmail' ? row.includeGmail : row.includeCalendar)) return;
  const includeGmail = source === 'gmail' ? false : row.includeGmail;
  const includeCalendar = source === 'calendar' ? false : row.includeCalendar;
  const enabled = row.enabled && (includeGmail || includeCalendar || row.includeJobs);
  await tx.update(briefingPreferences).set({ includeGmail, includeGmailDigest: includeGmail && row.includeGmailDigest, includeExtendedGmailDigest: enabled && includeGmail && row.includeGmailDigest && row.includeExtendedGmailDigest, includeCalendar, enabled, voiceCall: enabled && row.voiceCall, nextSlot: enabled ? row.nextSlot : null, nextRunAt: enabled ? row.nextRunAt : null, revision: randomUUID() }).where(eq(briefingPreferences.userId, userId));
  await tx.update(backgroundJobs).set({ status: 'cancelled', finishedAt: now }).where(and(eq(backgroundJobs.userId, userId), eq(backgroundJobs.kind, 'briefing'), eq(backgroundJobs.status, 'queued')));
}
