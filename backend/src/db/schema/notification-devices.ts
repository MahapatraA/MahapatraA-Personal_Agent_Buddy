import { boolean, index, integer, pgTable, text, timestamp, uuid, uniqueIndex } from 'drizzle-orm/pg-core';
import { users } from './users';

export const notificationDevices = pgTable('notification_devices', {
  installationId: uuid('installation_id').primaryKey(),
  userId: uuid('user_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
  familyId: uuid('family_id').notNull(),
  tokenHash: text('token_hash').notNull().unique(),
  tokenCiphertext: text('token_ciphertext').notNull(),
  platform: text('platform', { enum: ['android', 'ios'] }).notNull(),
  tracked: boolean('tracked').notNull().default(false),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow()
}, t => [
  index('notification_devices_user_idx').on(t.userId),
  index('notification_devices_family_idx').on(t.familyId),
  index('notification_devices_updated_idx').on(t.updatedAt)
]);

// One durable send reservation per logical occurrence and authorized installation.
export const notificationDeliveries = pgTable('notification_deliveries', {
  id: uuid('id').primaryKey().defaultRandom(),
  installationId: uuid('installation_id').notNull().references(() => notificationDevices.installationId, { onDelete: 'cascade' }),
  familyId: uuid('family_id').notNull(),
  requestId: uuid('request_id').notNull(),
  kind: text('kind', { enum: ['test', 'update', 'briefing_voice', 'briefing', 'reminder'] }).notNull(),
  tokenHash: text('token_hash').notNull(),
  status: text('status', { enum: ['pending', 'accepted', 'unregistered', 'sender_mismatch', 'authorization_failed', 'quota', 'unavailable', 'failed'] }).notNull().default('pending'),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull(),
  tracked: boolean('tracked').notNull().default(false),
  attempts: integer('attempts').notNull().default(1),
  lastAttemptAt: timestamp('last_attempt_at', { withTimezone: true }),
  retryAt: timestamp('retry_at', { withTimezone: true }),
  expiresAt: timestamp('expires_at', { withTimezone: true }),
  receivedAt: timestamp('received_at', { withTimezone: true }),
  display: text('display', { enum: ['posted', 'blocked', 'unavailable', 'unknown'] })
}, t => [
  uniqueIndex('notification_delivery_request_idx').on(t.installationId, t.familyId, t.kind, t.requestId),
  index('notification_delivery_created_idx').on(t.createdAt)
]);
