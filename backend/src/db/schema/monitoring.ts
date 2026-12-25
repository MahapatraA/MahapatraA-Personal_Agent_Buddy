import { boolean, index, jsonb, pgTable, text, timestamp, uuid } from 'drizzle-orm/pg-core';
import { users } from './users';
import type { MonitorSummary } from '../../monitoring/types';

export const jobMonitoring = pgTable('job_monitoring', {
  userId: uuid('user_id').primaryKey().references(() => users.id, { onDelete: 'cascade' }),
  enabled: boolean('enabled').notNull().default(false),
  query: text('query').notNull().default(''),
  location: text('location').notNull().default(''),
  time: text('time').notNull().default('08:00'),
  timezone: text('timezone').notNull().default('UTC'),
  push: boolean('push').notNull().default(false),
  sourceFingerprint: text('source_fingerprint').notNull().default(''),
  revision: uuid('revision').notNull().defaultRandom(),
  nextRunAt: timestamp('next_run_at', { withTimezone: true }),
  lastRunId: uuid('last_run_id'),
  lastRun: jsonb('last_run').$type<MonitorSummary>()
}, t => [index('job_monitoring_due_idx').on(t.enabled, t.nextRunAt)]);
