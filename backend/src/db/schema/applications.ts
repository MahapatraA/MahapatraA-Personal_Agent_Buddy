import { index, jsonb, pgTable, text, timestamp, uniqueIndex, uuid } from 'drizzle-orm/pg-core';
import { users } from './users';
import type { JobSnapshot } from '../../applications/draft';

export const jobApplications = pgTable('job_applications', {
  id: uuid('id').primaryKey().defaultRandom(),
  userId: uuid('user_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
  jobKey: text('job_key').notNull(),
  job: jsonb('job').$type<JobSnapshot>().notNull(),
  requirements: text('requirements').notNull(),
  facts: text('facts').notNull(),
  coverNote: text('cover_note').notNull(),
  revision: uuid('revision').notNull().defaultRandom(),
  status: text('status').$type<'draft' | 'handoff_approved' | 'submitted_reported'>().notNull().default('draft'),
  reviewHash: text('review_hash'),
  reviewExpiresAt: timestamp('review_expires_at', { withTimezone: true }),
  approvedAt: timestamp('approved_at', { withTimezone: true }),
  submittedAt: timestamp('submitted_at', { withTimezone: true }),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull()
}, t => [uniqueIndex('job_applications_owner_job_idx').on(t.userId, t.jobKey), index('job_applications_retention_idx').on(t.updatedAt)]);
