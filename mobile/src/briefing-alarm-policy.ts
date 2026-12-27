import type { Briefing, BriefingSettings } from './api';
export type AlarmInvitation = { id: string; at: number; date: string; slot: string };
export function validAlarmInvitation(raw: unknown): raw is AlarmInvitation {
  if (!raw || typeof raw !== 'object') return false;
  const item = raw as Partial<AlarmInvitation>;
  return typeof item.id === 'string' && /^[0-9a-f-]{36}$/.test(item.id) &&
    typeof item.at === 'number' && Number.isFinite(item.at) && item.at > 0 &&
    typeof item.date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(item.date) &&
    typeof item.slot === 'string' && /^([01]\d|2[0-3]):[0-5]\d$/.test(item.slot);
}
export function matchAlarmBriefing(invite: AlarmInvitation, settings: BriefingSettings, items: Briefing[], now = Date.now()) {
  if (!settings.enabled || !(settings.times ?? [settings.time]).includes(invite.slot) || now < invite.at || now - invite.at >= 300000) return undefined;
  return items.find(item => item.localDate === invite.date && item.slot === invite.slot &&
    Date.parse(item.generatedAt) >= invite.at - 60000 && Date.parse(item.generatedAt) <= now);
}
