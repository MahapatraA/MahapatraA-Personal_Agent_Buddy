import type { Approval, BuddyApi } from './api';
import { eventAlarm,type RecurrenceRule } from './event-alarm';

export function isDeviceReminder(payload: Approval['payload']): payload is Extract<NonNullable<Approval['payload']>, { kind: 'schedule_reminder' }> & { deviceAlarm: { title: string; recurrence?:RecurrenceRule } } {
  return payload?.kind === 'schedule_reminder' && !!payload.deviceAlarm;
}
export function approvalAlarmDetail(payload: NonNullable<Approval['payload']>): string {
  if (isDeviceReminder(payload)) return payload.deviceAlarm.title + '\n' + new Date(payload.scheduledAt).toLocaleString() + ' (device time)' + (payload.deviceAlarm.recurrence?'\nRepeats '+payload.deviceAlarm.recurrence.days.map(d=>['Mon','Tue','Wed','Thu','Fri','Sat','Sun'][d-1]).join(', ')+' at '+payload.deviceAlarm.recurrence.time+' ('+payload.deviceAlarm.recurrence.zone+') until cancelled.':'')+'\nLocal Buddy ringing alarm; no Calendar event or push job.';
  if (payload.kind === 'calendar_create') {
    const format = (time: string) => new Date(time).toLocaleString('en-GB', { timeZone: payload.timezone });
    return payload.title + '\n' + format(payload.start) + ' – ' + format(payload.end) + ' (' + payload.timezone + ')\nGoogle Calendar reminder: ' + payload.reminderMinutes + ' minutes before.';
  }
  return '';
}

/** Capture the live grant at the moment a specific preview becomes visible.
 * Manual explicit approval and per-turn voice permission do not require a
 * persistent opt-in, but any subsequent withdrawal invalidates this preview. */
export function approvalAuthority(api:Pick<BuddyApi,'consentVersion'>,active:()=>boolean,decision:'approve'|'reject'){
  const version=api.consentVersion('actions');
  return ()=>active()&&(decision==='reject'||api.consentVersion('actions')===version);
}

export async function decideWithAlarm(api: BuddyApi, owner: string, item: Approval, decision: 'approve' | 'reject', withCalendarAlarm: boolean, current: () => boolean): Promise<{ result: Approval; notice: string }> {
  if (!current() || item.status !== 'pending' || !item.payload || item.payload.kind !== item.kind) throw Error('Approval is no longer active.');
  const payload = item.payload;
  const standalone = isDeviceReminder(payload);
  if (decision === 'approve' && (standalone || withCalendarAlarm)) {
    const status = await eventAlarm.status(owner);
    if (!status.supported || !status.exact || !status.notifications || (standalone && (!status.standaloneSupported || !status.audible || (!!payload.deviceAlarm.recurrence && !status.recurringSupported))))
      throw Error('Enable Buddy alarm permissions and sound on this device before approving.');
    if (!current()) throw Error('Approval is no longer active.');
  }
  let result:Approval;
  try{
    result=standalone && payload.deviceAlarm.recurrence && decision==='approve'?await api.decideApproval(item.id,item.fingerprint,decision,true,true):await api.decideApproval(item.id, item.fingerprint, decision, standalone && decision === 'approve');
  }catch(error){
    if(!current())throw Error('Consent or session changed; server outcome is unconfirmed. Check Approvals before retrying. No device registration was attempted.');
    throw error;
  }
  if (result.id !== item.id || result.kind !== item.kind || result.fingerprint !== item.fingerprint) throw Error('Approval response could not be verified. Check Approvals before retrying.');
  if (result.status !== 'executed' || decision !== 'approve') return { result, notice: result.status === 'rejected' ? 'Proposal rejected.' : 'Action not completed. Check Approvals.' };
  if (standalone) {
    if (!current() || result.resultId !== item.id) return { result, notice: 'Alarm authorization recorded, but device registration was not confirmed. Check Calendar & alarms; request a new alarm if needed.' };
    try {
      await eventAlarm.addStandalone(owner, item.id, payload.deviceAlarm.title, payload.scheduledAt,...(payload.deviceAlarm.recurrence?[payload.deviceAlarm.recurrence]:[]));
      return { result, notice: 'Buddy alarm registered on this phone.' };
    } catch { return { result, notice: 'Alarm authorization recorded, but device registration was not confirmed. Check Calendar & alarms; request a new alarm if needed.' }; }
  }
  if (withCalendarAlarm && payload.kind === 'calendar_create') {
    if (!current() || !result.resultId) return { result, notice: 'Calendar created; Buddy alarm registration not confirmed. Check Calendar & alarms.' };
    try {
      await eventAlarm.add(owner, result.resultId.replace(/-/g, ''), payload.start, payload.reminderMinutes);
      return { result, notice: 'Calendar event created and Buddy alarm scheduled on this phone.' };
    } catch { return { result, notice: 'Calendar event created, but Buddy alarm not confirmed. Check Calendar & alarms.' }; }
  }
  return { result, notice: current()?'Action completed.':'Server action completed before consent changed; no further device work was attempted.' };
}
