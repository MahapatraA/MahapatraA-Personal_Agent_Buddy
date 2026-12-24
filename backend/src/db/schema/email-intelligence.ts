import { index, pgTable, text, timestamp, uuid } from 'drizzle-orm/pg-core';
import { users } from './users';

export const emailAnalysisRequests = pgTable('email_analysis_requests', {
  id: uuid('id').primaryKey().defaultRandom(),
  userId: uuid('user_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
  fingerprint: text('fingerprint').notNull(),
  destination: text('destination').notNull(),
  model: text('model').notNull(),
  expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
  consentedAt: timestamp('consented_at', { withTimezone: true })
}, t => [
  index('email_analysis_requests_user_idx').on(t.userId),
  index('email_analysis_requests_expiry_idx').on(t.expiresAt),
  index('email_analysis_requests_consent_idx').on(t.consentedAt)
]);
