import { pgTable, uuid, text, timestamp, primaryKey } from 'drizzle-orm/pg-core';
import { users } from './users';

// Revoked scoped grants contain no personal content. A refresh-family rotation
// retains its family ID; another account/device cannot revoke this grant.
export const revokedChatGrants = pgTable('revoked_chat_grants', {
  userId: uuid('user_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
  sessionId: uuid('session_id').notNull(),
  scope: text('scope').notNull(),
  grant: uuid('grant').notNull(),
  revokedAt: timestamp('revoked_at', { withTimezone: true }).notNull().defaultNow()
}, t => [primaryKey({ columns: [t.userId,t.sessionId,t.scope,t.grant] })]);
