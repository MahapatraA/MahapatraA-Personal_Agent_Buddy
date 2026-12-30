import { pgTable, uuid, text, timestamp, index, boolean, primaryKey } from 'drizzle-orm/pg-core';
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


// Durable direct (manual or locked-voice) dispatch claims. A lost response
// never creates a second provider event. No event body is retained here.
export const calendarActionClaims=pgTable('calendar_action_claims',{
  userId:uuid('user_id').notNull().references(()=>users.id,{onDelete:'cascade'}),
  id:uuid('id').notNull(),
  identity:text('identity').notNull(),
  exact:text('exact').notNull(),
  resultId:text('result_id'),
  createdAt:timestamp('created_at',{withTimezone:true}).notNull().defaultNow(),
  eventEnd:timestamp('event_end',{withTimezone:true}).notNull()
}, t=>[primaryKey({columns:[t.userId,t.id]}),index('calendar_action_owner_identity_idx').on(t.userId,t.identity),index('calendar_action_end_idx').on(t.eventEnd)]);
