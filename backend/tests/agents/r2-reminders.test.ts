import { describe, it, expect, vi } from 'vitest';
import { stepReminderDraft, resolveReminderTime } from '../../src/agents/reminder-draft';
import { planWithContext, type ContextTurn } from '../../src/agents/context';
import { planRequest, restrictBriefingActionPlan } from '../../src/agents/planner';
import { CommandRouter } from '../../src/agents/commands';
import { parseAction, actionFingerprint, reminderActionInput } from '../../src/approvals/actions';

const now = new Date('2031-01-01T00:00:00Z');
const zone = 'Asia/Kolkata';
const turn = (content: string, localCommand: string, finishedAt = now): ContextTurn => ({ content, localCommand, status: 'completed', finishedAt, createdAt: finishedAt });

describe('R2 standalone native reminders', () => {
  it.each([
    ['Hey Buddy, remind me to drink water in twenty minutes', 'drink water', 'in 20 minutes'],
    ['Remind me tomorrow at 10 AM to check my interview', 'check my interview', 'tomorrow at 10 am'],
    ['Set an alarm for 10 AM', 'Reminder', 'at 10 am'],
    ['Set an alarm for 15 minutes', 'Reminder', 'in 15 minutes'],
    ['Remind me in 30 minutes', 'Reminder', 'in 30 minutes'],
    ['Set a reminder in 20 minutes', 'Reminder', 'in 20 minutes'],
    ['Set a Buddy alarm tomorrow at 10 AM', 'Reminder', 'tomorrow at 10 am'],
    ['Remind me to check my interview at 10 AM tomorrow', 'check my interview', 'tomorrow at 10 am']
  ])('routes %s with user-authored title/time', (message, title, when) => {
    const result = planWithContext(message, [], now);
    expect(result).toMatchObject({kind: 'single', command: {kind:'reminder', deviceAlarm:{ title, when: expect.stringMatching(new RegExp('^'+when+'$', 'i')) }}});
  });
  it('collects title, day and AM/PM over multiple recent turns, then forgets completed drafts', () => {
    const first = 'Remind me to prepare for my interview';
    expect(planWithContext(first, [], now)).toMatchObject({kind:'clarify',content:expect.stringContaining('When should')});
    const history = [turn(first,'agent'),turn('Tomorrow','agent'),turn('At 6','agent')];
    expect(planWithContext('At 6', history.slice(0,2), now)).toMatchObject({kind:'clarify',content:expect.stringContaining('AM or PM')});
    const completed = planWithContext('PM', history, now);
    expect(completed).toMatchObject({kind:'single',command:{kind:'reminder',deviceAlarm:{title:'prepare for my interview', when:'tomorrow at 6 pm'}}});
    const plan = completed as Extract<typeof completed,{kind:'single'}>;
    expect(plan.command.kind === 'reminder' && resolveReminderTime(plan.command.deviceAlarm!.when, now, zone, plan.command.deviceAlarm!.dayEnteredAt)).toBe('2031-01-02T12:30:00.000Z');
    expect(planWithContext('At 7 PM', [...history,turn('PM','reminder')], now).kind).not.toBe('single');
    expect(planWithContext('At 7 PM', [turn(first,'agent',new Date(+now-31*60000))], now).kind).not.toBe('single');
    expect(planWithContext('Cancel', [turn(first,'agent')], now)).toMatchObject({kind:'clarify',content:expect.stringContaining('cancelled')});
  });
  it('never grants a mixed action, implicit yes, invalid time, expired date, or DST overlap', () => {
    expect(planRequest('Set an alarm tomorrow at 10 AM and send an email').kind).toBe('clarify');
    expect(stepReminderDraft('Remind me to call Maa', undefined, +now)?.kind).toBe('collect');
    expect(planWithContext('Yes', [turn('Remind me to call Maa','agent')], now).kind).toBe('clarify');
    for (const value of ['in 0 minutes','in 721 hours','at 25:00','at 6','2031-02-30 at 10 AM','yesterday at 10 AM']) expect(resolveReminderTime(value, now, zone)).toBeNull();
    expect(resolveReminderTime('2031-11-02 at 1:30 AM', new Date('2031-11-01'), 'America/New_York')).toBeNull();
    expect(resolveReminderTime('tomorrow at 10 AM', new Date(+now+86400000), zone,+now)).toBeNull();
  });
  it('routes a proposal without background jobs, requires opt-in and binds the exact label and time', async () => {
    const propose = vi.fn();
    const router = new CommandRouter({ now: () => now, jobsEnabled: () => false, approvals: { propose } });
    const command = { kind: 'reminder' as const, request:'request', deviceAlarm:{title:'drink water',when:'in 20 minutes'} };
    expect(await router.execute(command,'owner',undefined,{id:'run',allowActions:false,deviceTimezone:zone})).toContain('No reminder was scheduled');
    expect(propose).not.toHaveBeenCalled();
    expect(await router.execute(command,'owner',undefined,{id:'run',allowActions:true,deviceTimezone:zone})).toContain('No alarm was scheduled');
    const input = {scheduledAt:'2031-01-01T00:20:00.000Z',deviceAlarm:{title:'drink water'}};
    expect(propose).toHaveBeenCalledExactlyOnceWith('owner','run','device-reminder','schedule_reminder',input);
    expect(reminderActionInput.safeParse(input).success).toBe(false);
    const parsed = parseAction('schedule_reminder',input);
    expect(actionFingerprint('id','owner','run',parsed)).not.toBe(actionFingerprint('id','owner','run',parseAction('schedule_reminder',{...input,deviceAlarm:{title:'other'}})));
    expect(actionFingerprint('id','owner','run',parsed)).not.toBe(actionFingerprint('id','owner','run',parseAction('schedule_reminder',{scheduledAt:input.scheduledAt})));
  });
  it('scopes briefing actions to only deterministic local Calendar and standalone alarm proposals', () => {
    for (const text of ['Search web for weather','Find software developer jobs','Save my preference','Summarize my emails','Schedule a generic reminder in 30 minutes','Call Maa','Approve that'])
      expect(restrictBriefingActionPlan(planRequest(text)).kind).toBe('clarify');
    expect(restrictBriefingActionPlan(planRequest('Set an alarm in 30 minutes')).kind).toBe('single');
    expect(restrictBriefingActionPlan(planRequest('Schedule OA tomorrow at 6 pm remind me 15 minutes before')).kind).toBe('single');
  });
});
