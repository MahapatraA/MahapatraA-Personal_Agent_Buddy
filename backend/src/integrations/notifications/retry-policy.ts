import type { RetryRejection, NotificationKind } from './fcm';
import type { BackgroundJob } from '../../jobs/repository';

export const MAX_DELIVERY_ATTEMPTS = 3;
export type RetrySchedule = { at: Date; deadline: Date; attempt: number };
export function nextDeliveryRetry(rejection: RetryRejection, attempt: number, now: Date, deadline: Date, jitterMs = 0): RetrySchedule | undefined {
  if (!Number.isInteger(attempt) || attempt < 1 || attempt >= MAX_DELIVERY_ATTEMPTS ||
      !Number.isSafeInteger(rejection.delayMs) || rejection.delayMs < 0 || !Number.isFinite(now.getTime()) || !Number.isFinite(deadline.getTime())) return;
  const minimum = rejection.reason === 'quota' ? 60000 : 10000;
  const delay = Math.max(rejection.delayMs, minimum * 2 ** (attempt - 1)) + Math.max(0, Math.min(5000, Math.floor(jitterMs)));
  const at = new Date(now.getTime() + delay);
  if (!Number.isFinite(at.getTime()) || at.getTime() + 10000 >= deadline.getTime()) return;
  return { at, deadline, attempt: attempt + 1 };
}
/** Retry only a real original scheduled occurrence, never a test, monitor or fresh briefing. */
export function retrySourceAuthorized(source: BackgroundJob, userId: string, kind: NotificationKind, deadline: Date, now: Date) {
  const reminder = kind === 'reminder' && source.kind === 'reminder';
  const briefing = (kind === 'briefing' || kind === 'briefing_voice') && source.kind === 'briefing';
  return source.userId === userId && (reminder || briefing) &&
    (source.status === 'running' || source.status === 'completed' || (source.status === 'failed' && source.errorCode === 'delivery_unconfirmed')) &&
    deadline.getTime() <= source.scheduledAt.getTime() + (reminder ? 86400000 : 300000) && deadline > now;
}
export const retryKey = (id: string, attempt: number) => 'notification-retry:' + id + ':' + attempt;
