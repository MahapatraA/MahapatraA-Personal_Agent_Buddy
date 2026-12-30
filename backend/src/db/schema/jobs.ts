import { index, integer, pgEnum, pgTable, text, timestamp, unique, uuid } from 'drizzle-orm/pg-core';
import { users } from './users';

export const jobKind = pgEnum('background_job_kind', ['maintenance', 'reminder', 'briefing', 'job_monitor', 'notification_retry']);
export const jobStatus = pgEnum('background_job_status', ['queued', 'running', 'completed', 'failed', 'cancelled']);
export const backgroundJobs = pgTable('background_jobs', {
  id: uuid('id').primaryKey().defaultRandom(),
  userId: uuid('user_id').references(() => users.id, { onDelete: 'cascade' }),
  requestId: uuid('request_id'),
  scheduleKey: text('schedule_key').unique(),
  kind: jobKind('kind').notNull(),
  status: jobStatus('status').notNull().default('queued'),
  scheduledAt: timestamp('scheduled_at', { withTimezone: true }).notNull(),
  nextAttemptAt: timestamp('next_attempt_at', { withTimezone: true }).notNull(),
  attempts: integer('attempts').notNull().default(0),
  maxAttempts: integer('max_attempts').notNull(),
  leaseExpiresAt: timestamp('lease_expires_at', { withTimezone: true }),
  errorCode: text('error_code'),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  finishedAt: timestamp('finished_at', { withTimezone: true })
}, t => [
  unique('background_jobs_request_uq').on(t.userId, t.requestId),
  index('background_jobs_due_idx').on(t.status, t.nextAttemptAt),
  index('background_jobs_lease_idx').on(t.status, t.leaseExpiresAt),
  index('background_jobs_owner_idx').on(t.userId, t.createdAt)
]);
