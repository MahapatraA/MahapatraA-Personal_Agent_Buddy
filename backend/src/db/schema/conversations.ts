import { pgTable, pgEnum, uuid, varchar, text, timestamp, integer, boolean, jsonb, index, unique, foreignKey } from 'drizzle-orm/pg-core';
import type { ToolResultContext } from '../../agents/tool-context';
import { users } from './users';

export const runStatus = pgEnum('agent_run_status', ['running', 'completed', 'failed', 'cancelled']);
export const messageRole = pgEnum('conversation_message_role', ['user', 'assistant']);
export const conversations = pgTable('conversations', {
  id: uuid('id').primaryKey().defaultRandom(),
  userId: uuid('user_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
  title: varchar('title', { length: 160 }).notNull().default('New conversation'),
  nextSequence: integer('next_sequence').notNull().default(1),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow()
}, t => [index('conversations_owner_created_idx').on(t.userId, t.createdAt, t.id)]);

export const agentRuns = pgTable('agent_runs', {
  id: uuid('id').primaryKey().defaultRandom(),
  conversationId: uuid('conversation_id').notNull().references(() => conversations.id, { onDelete: 'cascade' }),
  requestId: uuid('request_id').notNull(),
  status: runStatus('status').notNull().default('running'),
  errorCode: varchar('error_code', { length: 64 }),
  allowActions: boolean('allow_actions').notNull().default(false),
  useMemory: boolean('use_memory').notNull().default(false),
  briefingReferenceHash: text('briefing_reference_hash'),
  requestIdentity: text('request_identity'),
  sessionId: uuid('session_id'),
  actionsGrant: uuid('actions_grant'),
  memoryGrant: uuid('memory_grant'),
  localCommand: varchar('local_command', { length: 32 }),
  providerCalls: integer('provider_calls').notNull().default(0),
  toolCalls: integer('tool_calls').notNull().default(0),
  inputTokens: integer('input_tokens'),
  outputTokens: integer('output_tokens'),
  leaseExpiresAt: timestamp('lease_expires_at', { withTimezone: true }).notNull(),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  finishedAt: timestamp('finished_at', { withTimezone: true })
}, t => [
  unique('agent_runs_conversation_request_uq').on(t.conversationId, t.requestId),
  unique('agent_runs_conversation_run_uq').on(t.conversationId, t.id),
  index('agent_runs_conversation_status_idx').on(t.conversationId, t.status)
]);
export const agentToolContexts = pgTable('agent_tool_contexts', {
  runId: uuid('run_id').primaryKey().references(() => agentRuns.id, { onDelete: 'cascade' }),
  context: jsonb('context').$type<ToolResultContext>().notNull(),
  expiresAt: timestamp('expires_at', { withTimezone: true }).notNull()
}, t => [index('agent_tool_contexts_expiry_idx').on(t.expiresAt)]);
export const messages = pgTable('messages', {
  id: uuid('id').primaryKey().defaultRandom(),
  conversationId: uuid('conversation_id').notNull().references(() => conversations.id, { onDelete: 'cascade' }),
  runId: uuid('run_id').notNull(),
  sequence: integer('sequence').notNull(),
  role: messageRole('role').notNull(),
  content: text('content').notNull(),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow()
}, t => [
  unique('messages_conversation_sequence_uq').on(t.conversationId, t.sequence),
  unique('messages_run_role_uq').on(t.runId, t.role),
  foreignKey({ columns: [t.conversationId, t.runId], foreignColumns: [agentRuns.conversationId, agentRuns.id] }).onDelete('cascade')
]);

export type Conversation = typeof conversations.$inferSelect;
export type AgentRun = typeof agentRuns.$inferSelect;
export type Message = typeof messages.$inferSelect;
