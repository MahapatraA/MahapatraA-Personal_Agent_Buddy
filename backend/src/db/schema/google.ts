import { pgTable, uuid, text, timestamp, index, jsonb, primaryKey, boolean } from 'drizzle-orm/pg-core';
import type { IncrementalCursor } from '../../integrations/gmail-digest/incremental';
import { users } from './users';

export const googleConnections = pgTable('google_connections', {
  userId: uuid('user_id').primaryKey().references(() => users.id, { onDelete: 'cascade' }),
  refreshToken: text('refresh_token_ciphertext').notNull(),
  email: text('email').notNull(),
  bindingId: uuid('binding_id'), // null for legacy, unverified connections
  connectedAt: timestamp('connected_at', { withTimezone: true }).notNull().defaultNow()
});

export const googleOAuthAttempts = pgTable('google_oauth_attempts', {
  userId: uuid('user_id').primaryKey().references(() => users.id, { onDelete: 'cascade' }),
  stateHash: text('state_hash').notNull().unique(),
  intendedEmail: text('intended_email'),
  verifier: text('verifier_ciphertext').notNull(),
  code: text('code_ciphertext'),
  proofHash: text('proof_hash'),
  expiresAt: timestamp('expires_at', { withTimezone: true }).notNull()
}, t => [index('google_oauth_expiry_idx').on(t.expiresAt)]);

export const gmailBriefingCheckpoints = pgTable('gmail_briefing_checkpoints', {
  userId: uuid('user_id').primaryKey().references(() => googleConnections.userId, { onDelete: 'cascade' }),
  bindingId: uuid('binding_id').notNull(),
  cursor: jsonb('cursor').$type<IncrementalCursor>().notNull(),
  revision: uuid('revision').notNull().defaultRandom()
});
export const gmailBriefingReviewed = pgTable('gmail_briefing_reviewed', {
  userId: uuid('user_id').notNull().references(() => googleConnections.userId, { onDelete: 'cascade' }),
  bindingId: uuid('binding_id').notNull(),
  messageId: text('message_id').notNull(),
  presentedAt: timestamp('presented_at', {withTimezone:true}),
  securityRedacted: boolean('security_redacted').notNull().default(false),
  lastOfferedAt: timestamp('last_offered_at', {withTimezone:true}).notNull().defaultNow()
}, t => [primaryKey({ columns: [t.userId, t.bindingId, t.messageId] })]);
