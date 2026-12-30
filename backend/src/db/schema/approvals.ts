import { index, jsonb, pgEnum, pgTable, text, timestamp, unique, uuid } from 'drizzle-orm/pg-core';
import { users } from './users';
import { agentRuns } from './conversations';
import type { ApprovalAction } from '../../approvals/actions';

export const approvalKind = pgEnum('approval_kind', ['memory_store', 'schedule_reminder', 'calendar_create', 'job_monitor_configure']);
export const approvalStatus = pgEnum('approval_status', ['pending', 'executed', 'rejected', 'expired', 'failed', 'cancelled']);
export const approvals = pgTable('approvals', {
  id: uuid('id').primaryKey().defaultRandom(),
  userId: uuid('user_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
  runId: uuid('run_id').notNull().references(() => agentRuns.id, { onDelete: 'cascade' }),
  callId: text('call_id').notNull(),
  kind: approvalKind('kind').notNull(),
  status: approvalStatus('status').notNull().default('pending'),
  payload: jsonb('payload').$type<ApprovalAction>(),
  fingerprint: text('fingerprint').notNull(),
  semanticFingerprint: text('semantic_fingerprint'),
  semanticIdentity: text('semantic_identity'),
  resultId: uuid('result_id'),
  errorCode: text('error_code'),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
  decidedAt: timestamp('decided_at', { withTimezone: true }),
}, t => [unique('approvals_run_call_uq').on(t.runId, t.callId),
  index('approvals_owner_status_idx').on(t.userId, t.status, t.createdAt),
  index('approvals_owner_semantic_idx').on(t.userId, t.kind, t.semanticIdentity),
  index('approvals_expiry_idx').on(t.status, t.expiresAt)]);
