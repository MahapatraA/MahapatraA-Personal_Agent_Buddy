import { index, pgTable, primaryKey, text, timestamp, uuid } from 'drizzle-orm/pg-core';
import { users } from './users';

export const discoveryState = pgTable('discovery_state', {
  userId: uuid('user_id').primaryKey().references(() => users.id, { onDelete: 'cascade' }),
  revision: uuid('revision').notNull().defaultRandom(),
  lastSearchAt: timestamp('last_search_at', { withTimezone: true })
});
export const discoveredJobs = pgTable('discovered_jobs', {
  userId: uuid('user_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
  key: text('key').notNull(),
  provider: text('provider').$type<'greenhouse' | 'lever'>().notNull(),
  board: text('board').notNull(),
  company: text('company').notNull(),
  title: text('title').notNull(),
  location: text('location').notNull(),
  url: text('url').notNull(),
  observedAt: timestamp('observed_at', { withTimezone: true }).notNull(),
  discoveredAt: timestamp('discovered_at', { withTimezone: true }).notNull()
}, t => [primaryKey({ columns: [t.userId, t.key] }), index('discovered_jobs_seen_idx').on(t.userId, t.observedAt), index('discovered_jobs_retention_idx').on(t.observedAt)]);
