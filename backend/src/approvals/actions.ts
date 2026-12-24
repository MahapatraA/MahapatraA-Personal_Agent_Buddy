import { createHash } from 'node:crypto';
import { z } from 'zod';

export const memoryActionInput = z.strictObject({
  title: z.string().trim().min(1).max(80).refine(s => !s.includes('\0')),
  content: z.string().trim().min(1).max(500).refine(s => !s.includes('\0'))
});
export const reminderActionInput = z.strictObject({ scheduledAt: z.iso.datetime({ offset: true }) });
export const actionSchema = z.discriminatedUnion('kind', [
  memoryActionInput.extend({ kind: z.literal('memory_store') }),
  reminderActionInput.extend({ kind: z.literal('schedule_reminder') })
]);
export type ApprovalAction = z.infer<typeof actionSchema>;
export type ApprovalKind = ApprovalAction['kind'];
export function parseAction(kind: string, input: unknown): ApprovalAction {
  if (kind === 'memory_store') return { kind, ...memoryActionInput.parse(input) };
  if (kind === 'schedule_reminder') {
    const { scheduledAt } = reminderActionInput.parse(input);
    return { kind, scheduledAt: new Date(scheduledAt).toISOString() };
  }
  throw new Error('Unsupported approval action.');
}
export function actionFingerprint(id: string, userId: string, runId: string, action: ApprovalAction) {
  // Fixed field order survives JSONB key reordering; the random approval ID binds this exact preview.
  return createHash('sha256').update(JSON.stringify(['buddy-approval-v1', id, userId, runId, action.kind,
    ...(action.kind === 'memory_store' ? [action.title, action.content] : [action.scheduledAt])])).digest('hex');
}
