import { pgTable, uuid, text, timestamp, index } from 'drizzle-orm/pg-core';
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
