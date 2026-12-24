import { index, pgTable, text, timestamp, uuid } from 'drizzle-orm/pg-core';
import { users } from './users';

export const notificationDevices = pgTable('notification_devices', {
  installationId: uuid('installation_id').primaryKey(),
  userId: uuid('user_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
  familyId: uuid('family_id').notNull(),
  tokenHash: text('token_hash').notNull().unique(),
  tokenCiphertext: text('token_ciphertext').notNull(),
  platform: text('platform', { enum: ['android', 'ios'] }).notNull(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow()
}, t => [
  index('notification_devices_user_idx').on(t.userId),
  index('notification_devices_family_idx').on(t.familyId),
  index('notification_devices_updated_idx').on(t.updatedAt)
]);
