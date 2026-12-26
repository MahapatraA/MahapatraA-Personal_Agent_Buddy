import { pgTable, uuid, text, timestamp, index, boolean } from 'drizzle-orm/pg-core';
import { users } from './users';

export const calendarConnections = pgTable('calendar_connections', {
  userId: uuid('user_id').primaryKey().references(() => users.id, { onDelete: 'cascade' }),
  connectionId: uuid('connection_id').notNull().defaultRandom(),
  writeAccess: boolean('write_access').notNull().default(false),
  refreshToken: text('refresh_token_ciphertext').notNull(),
  connectedAt: timestamp('connected_at', { withTimezone: true }).notNull().defaultNow()
});
export const calendarOAuthAttempts = pgTable('calendar_oauth_attempts', {
  userId: uuid('user_id').primaryKey().references(() => users.id, { onDelete: 'cascade' }),
  writeAccess: boolean('write_access').notNull().default(false),
  stateHash: text('state_hash').notNull().unique(),
  verifier: text('verifier_ciphertext').notNull(),
  code: text('code_ciphertext'),
  proofHash: text('proof_hash'),
  expiresAt: timestamp('expires_at', { withTimezone: true }).notNull()
}, t => [index('calendar_oauth_expiry_idx').on(t.expiresAt)]);
