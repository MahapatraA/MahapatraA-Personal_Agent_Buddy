import { boolean, date, index, integer, jsonb, pgTable, primaryKey, text, timestamp, uuid } from 'drizzle-orm/pg-core';
import type { GmailDigest } from '../../integrations/gmail-digest/digest';
import type { CalendarEvent } from '../../integrations/calendar/client';
import { users } from './users';

export type BriefingJob = { title: string; company: string; location: string };
export type BriefingEmail = { id: string; from: string; subject: string; date: string };
export const briefingPreferences = pgTable('briefing_preferences', {
  userId: uuid('user_id').primaryKey().references(() => users.id, { onDelete: 'cascade' }),
  enabled: boolean('enabled').notNull(),
  time: text('time').notNull(),
  times: jsonb('times').$type<string[]>().notNull().default([]),
  nextSlot: text('next_slot'),
  voiceCall: boolean('voice_call').notNull().default(false),
  timezone: text('timezone').notNull(),
  push: boolean('push').notNull(),
  includeGmail: boolean('include_gmail').notNull().default(true),
  includeGmailDigest: boolean('include_gmail_digest').notNull().default(false),
  includeExtendedGmailDigest: boolean('include_extended_gmail_digest').notNull().default(false),
  includeReminders: boolean('include_reminders').notNull().default(false),
  incrementalGmailBatch: integer('incremental_gmail_batch'),
  includeJobs: boolean('include_jobs').notNull().default(false),
  includeCalendar: boolean('include_calendar').notNull().default(false),
  includeExtendedCalendar: boolean('include_extended_calendar').notNull().default(false),
  revision: uuid('revision').notNull().defaultRandom(),
  nextRunAt: timestamp('next_run_at', { withTimezone: true }),
}, t => [index('briefing_preferences_due_idx').on(t.enabled, t.nextRunAt)]);

export const dailyBriefings = pgTable('daily_briefings', {
  userId: uuid('user_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
  localDate: date('local_date').notNull(),
  slot: text('slot').notNull().default('legacy'),
  generatedAt: timestamp('generated_at', { withTimezone: true }).notNull(),
  sourceStatus: text('source_status').$type<'available' | 'unavailable' | 'not_requested'>().notNull(),
  emails: jsonb('emails').$type<BriefingEmail[]>().notNull(),
  truncated: boolean('truncated').notNull(),
  gmailBindingId: uuid('gmail_binding_id'),
  gmailDigest: jsonb('gmail_digest').$type<GmailDigest>(),
  calendarStatus: text('calendar_status').$type<'available' | 'unavailable' | 'not_requested'>().notNull().default('not_requested'),
  events: jsonb('events').$type<CalendarEvent[]>().notNull().default([]),
  incrementalReview: jsonb('incremental_review').$type<{ previouslyReviewed: number; newReviewed: number; newlyReceived?:number; previouslyPresented?:number;pendingReoffered?:number; revision?:string; sweepComplete: boolean }>(),
  reminders: jsonb('reminders').$type<{id: string; at: string}[]>(),
  reminderStatus: text('reminder_status').$type<'available' | 'unavailable' | 'not_requested'>(),
  jobsStatus: text('jobs_status').$type<'available' | 'unavailable' | 'not_requested'>().notNull().default('not_requested'),
  jobs: jsonb('jobs').$type<BriefingJob[]>().notNull().default([]),
  jobsTruncated: boolean('jobs_truncated').notNull().default(false),
  calendarTruncated: boolean('calendar_truncated').notNull().default(false)
}, t => [primaryKey({ columns: [t.userId, t.localDate, t.slot] }), index('daily_briefings_retention_idx').on(t.generatedAt)]);
