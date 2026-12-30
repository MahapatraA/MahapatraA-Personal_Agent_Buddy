import { createHash } from 'node:crypto';
import { z } from 'zod';
import { monitorActionInput } from '../monitoring/types';
import { recurrenceSchema } from '../agents/recurring-alarm';
import { eventInput } from '../integrations/calendar/event';

export const memoryActionInput = z.strictObject({
  title: z.string().trim().min(1).max(80).refine(s => !s.includes('\0')),
  content: z.string().trim().min(1).max(500).refine(s => !s.includes('\0'))
});
export const reminderActionInput = z.strictObject({ scheduledAt: z.iso.datetime({ offset: true }) });
// The LLM registry keeps the original strict generic reminder schema. Only the
// deterministic router can add the deviceAlarm object.
const deviceReminderInput = reminderActionInput.extend({
  deviceAlarm: z.strictObject({ title: z.string().trim().min(1).max(100).refine(s => !/[\p{Cc}\p{Cf}]/u.test(s)), recurrence: recurrenceSchema.optional() }).optional()
});
export const actionSchema = z.discriminatedUnion('kind', [
  memoryActionInput.extend({ kind: z.literal('memory_store') }),
  deviceReminderInput.extend({ kind: z.literal('schedule_reminder') }),
  eventInput.extend({ kind: z.literal('calendar_create') }),
  monitorActionInput.extend({ kind: z.literal('job_monitor_configure') })
]);
export type ApprovalAction = z.infer<typeof actionSchema>;
export type ApprovalKind = ApprovalAction['kind'];
export function parseAction(kind: string, input: unknown): ApprovalAction {
  if (kind === 'memory_store') return { kind, ...memoryActionInput.parse(input) };
  if (kind === 'schedule_reminder') {
    const { scheduledAt, deviceAlarm } = deviceReminderInput.parse(input);
    return { kind, scheduledAt: new Date(scheduledAt).toISOString(), ...(deviceAlarm ? { deviceAlarm } : {}) };
  }
  if (kind === 'calendar_create') return { kind, ...eventInput.parse(input) };
  if (kind === 'job_monitor_configure') return { kind, ...monitorActionInput.parse(input) };
  throw new Error('Unsupported approval action.');
}
export function actionFingerprint(id: string, userId: string, runId: string, action: ApprovalAction) {
  // Fixed field order survives JSONB key reordering; the random approval ID binds this exact preview.
  return createHash('sha256').update(JSON.stringify(['buddy-approval-v1', id, userId, runId, action.kind,
    ...(action.kind === 'memory_store' ? [action.title, action.content] : action.kind === 'calendar_create' ? [action.title, action.start, action.end, action.timezone, action.reminderMinutes, action.connectionId] : action.kind === 'job_monitor_configure' ? [action.query, action.location, action.time, action.timezone, action.push, action.sourceFingerprint, action.sources.map(s => [s.provider, s.board, s.company])] : [action.scheduledAt, ...(action.deviceAlarm ? ['device-alarm-v1', action.deviceAlarm.title,...(action.deviceAlarm.recurrence?['recurrence-v1',action.deviceAlarm.recurrence.zone,action.deviceAlarm.recurrence.time,action.deviceAlarm.recurrence.days]:[])] : [])])])).digest('hex');
}

/** Salted separately from exact approval fingerprints. Equivalent display
 * spelling and ISO offsets can deduplicate without changing the approved
 * preview or retaining private payloads after execution. Keep distinct titles,
 * duration, reminders, connection and local-vs-push behavior separate. */
const semanticTitle=(value:string)=>value.normalize('NFC').trim().replace(/\s+/gu,' ').toLowerCase().replace(/[.!?]+$/,'').trim();
export function semanticActionFingerprint(id:string,userId:string,action:ApprovalAction):string|null{
  const title=semanticTitle;
  const fields=action.kind==='calendar_create'?[action.kind,title(action.title),Date.parse(action.start),Date.parse(action.end),action.reminderMinutes,action.connectionId]:
    action.kind==='schedule_reminder'?[action.kind,Date.parse(action.scheduledAt),action.deviceAlarm?['device',title(action.deviceAlarm.title),...(action.deviceAlarm.recurrence?['recurrence-v1',action.deviceAlarm.recurrence.zone,action.deviceAlarm.recurrence.time,action.deviceAlarm.recurrence.days]:[])]:['push']]:null;
  return fields?createHash('sha256').update(JSON.stringify(['buddy-semantic-action-v1',id,userId,fields])).digest('hex'):null;
}

/** Stable owner-scoped index; the exact approval fingerprint remains separate. */
export function semanticActionIdentity(userId:string,action:ApprovalAction):string|null {
  return semanticActionFingerprint('owner-index-v2',userId,action);
}

/** A legacy terminal row has only its exact salted fingerprint. Match a
 * bounded set of canonical spellings of the proposed action, never guess
 * an unrelated title, time, connection, reminder or delivery mechanism.
 * If no witness matches, equivalence of erased data is not knowable. */
export function legacyEquivalentFingerprint(id:string,userId:string,runId:string,fingerprint:string,action:ApprovalAction):boolean{
  const original=action.kind==='calendar_create'?action.title:action.kind==='schedule_reminder'?action.deviceAlarm?.title:undefined;
  if(!original)return false;
  const normalized=semanticTitle(original);
  if(!normalized)return false;
  const base=[original.normalize('NFC').trim().replace(/\s+/gu,' '),normalized,normalized.toUpperCase(),
    normalized.replace(/(^| )\p{L}/gu,w=>w.toUpperCase()),normalized[0]!.toUpperCase()+normalized.slice(1)];
  const variants=new Set(base.flatMap(s=>[s,s+'.',s+'!',s+'?']).filter(s=>semanticTitle(s)===normalized));
  for(const title of variants){
    const candidate=action.kind==='calendar_create'?{...action,title}:
      action.kind==='schedule_reminder'&&action.deviceAlarm?{...action,deviceAlarm:{...action.deviceAlarm,title}}:null;
    if(candidate&&actionFingerprint(id,userId,runId,candidate)===fingerprint)return true;
  }
  return false;
}
