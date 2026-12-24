import { boolean, date, index, jsonb, pgTable, primaryKey, text, timestamp, uuid } from 'drizzle-orm/pg-core';
import { users } from './users';

export type BriefingEmail = { id: string; from: string; subject: string; date: string };
export const briefingPreferences = pgTable('briefing_preferences', {
  userId: uuid('user_id').primaryKey().references(() => users.id, { onDelete: 'cascade' }),
  enabled: boolean('enabled').notNull(),
  time: text('time').notNull(),
  timezone: text('timezone').notNull(),
  push: boolean('push').notNull(),
  revision: uuid('revision').notNull().defaultRandom(),
  nextRunAt: timestamp('next_run_at', { withTimezone: true }),
}, t => [index('briefing_preferences_due_idx').on(t.enabled, t.nextRunAt)]);

export const dailyBriefings = pgTable('daily_briefings', {
  userId: uuid('user_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
  localDate: date('local_date').notNull(),
  generatedAt: timestamp('generated_at', { withTimezone: true }).notNull(),
  sourceStatus: text('source_status').$type<'available' | 'unavailable'>().notNull(),
  emails: jsonb('emails').$type<BriefingEmail[]>().notNull(),
  truncated: boolean('truncated').notNull()
}, t => [primaryKey({ columns: [t.userId, t.localDate] }), index('daily_briefings_retention_idx').on(t.generatedAt)]);
