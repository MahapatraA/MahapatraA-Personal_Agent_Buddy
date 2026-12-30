import { setTimeout as sleep } from 'node:timers/promises';
import { JWT } from 'google-auth-library';
import { z } from 'zod';
import { withAbort } from '../../agents/abort';
import type { FcmConfig } from './config';

export type DeliveryResult = 'accepted' | 'unregistered' | 'sender_mismatch' | 'authorization_failed' | 'quota' | 'unavailable' | 'failed';
export type NotificationKind = 'test' | 'update' | 'briefing_voice' | 'briefing' | 'reminder';
const templates: Record<NotificationKind, { title: string; body: string }> = {
  test: { title: 'Buddy', body: 'Test notification. Your device is connected.' },
  briefing_voice: { title: 'Buddy briefing ready', body: 'Open Buddy to answer and listen to your briefing.' },
  briefing: { title: 'Buddy briefing ready', body: 'Open Buddy to view your briefing.' },
  reminder: { title: 'Buddy reminder', body: 'You have a scheduled reminder. Open Buddy to view it.' },
  update: { title: 'Buddy', body: 'You have a new update. Open Buddy to view it.' }
};

function accessProvider(cfg: FcmConfig) {
  const auth = new JWT({ email: cfg.clientEmail, key: cfg.privateKey, scopes: ['https://www.googleapis.com/auth/firebase.messaging'] });
  return async () => {
    const token = await auth.getAccessToken();
    if (!token.token) throw Error('FCM authorization unavailable');
    return token.token;
  };
}
export interface TrackedDelivery { binding: string; id: string; current: () => Promise<boolean> }
/** Only an explicit, structured provider rejection may enter the durable queue. */
export type RetryRejection = { reason: 'quota' | 'unavailable'; delayMs: number };
export interface DeferredDelivery { current: () => Promise<boolean>; rejected: (rejection: RetryRejection) => void }
export function providerRetryDelay(header: string | null, now: number, minimum: number): number | null {
  const delay = !header ? 0 : /^\d+$/.test(header) ? Number(header) * 1000 : Date.parse(header) - now;
  return Number.isSafeInteger(delay) ? Math.max(minimum, delay) : null;
}
export class FcmClient {
  constructor(private readonly cfg: FcmConfig, private readonly tokenProvider = accessProvider(cfg), private readonly fetcher: typeof fetch = fetch, private readonly pause: (ms: number) => Promise<unknown> = sleep) {}
  async send(token: string, kind: NotificationKind, testId?: string, expiresAt?: Date, tracked?: TrackedDelivery, deferred?: DeferredDelivery): Promise<DeliveryResult> {
    const deadline = expiresAt ?? new Date(Date.now() + 300000);
    let retryDelay: number | undefined;
    const first = await this.attempt(token, kind, testId, expiresAt, tracked, rejection => {
      if (deferred) deferred.rejected(rejection);
      else if (rejection.reason === 'unavailable') retryDelay = rejection.delayMs;
    }, deferred?.current);
    // A trustworthy explicit UNAVAILABLE rejection is retryable. A timeout, malformed
    // response or transport failure is ambiguous; never retry it. Quota requests
    // need at least one minute backoff and are reported, not retried in a short job.
    if (deferred || first !== 'unavailable' || !tracked || retryDelay === undefined ||
        retryDelay > 15000 || Date.now() + retryDelay + 10000 >= deadline.getTime()) return first;
    await this.pause(retryDelay);
    if (!await tracked.current()) return 'failed';
    return this.attempt(token, kind, testId, deadline, tracked, () => undefined);
  }
  private async attempt(token: string, kind: NotificationKind, testId: string | undefined, expiresAt: Date | undefined,
    tracked: TrackedDelivery | undefined, retry: (rejection: RetryRejection) => void, guard?: () => Promise<boolean>): Promise<DeliveryResult> {
    const signal = AbortSignal.timeout(10000);
    try {
      let access: string;
      try { access = await withAbort(signal, this.tokenProvider); }
      catch { return 'authorization_failed'; }
      // Recheck after authorization, since a worker can finish near the delivery deadline.
      const current = guard ?? tracked?.current;
      if (current && !await current()) return 'failed';
      const now = Date.now();
      const ttl = expiresAt ? Math.min(300, Math.floor((expiresAt.getTime() - now) / 1000)) : 300;
      if (!Number.isFinite(ttl) || ttl <= 0) return 'failed';
      const briefing = kind === 'briefing_voice' || kind === 'briefing';
      const response = await this.fetcher('https://fcm.googleapis.com/v1/projects/' + encodeURIComponent(this.cfg.projectId) + '/messages:send', {
        method: 'POST', redirect: 'error', signal,
        headers: { Authorization: 'Bearer ' + access, 'Content-Type': 'application/json' },
        body: JSON.stringify({ message: tracked ? {
          token, data: { kind, deliveryId: tracked.id, binding: tracked.binding, expiresAt: String(now + ttl * 1000),
            ...(kind === 'test' && z.uuid().safeParse(testId).success ? { testId } : {}) },
          android: { ttl: ttl + 's', priority: 'HIGH' }
        } : { token, notification: templates[kind], ...((briefing || kind === 'reminder') ? { data: { kind } } : kind === 'test' && z.uuid().safeParse(testId).success ? { data: { kind: 'test', testId } } : {}), android: { ttl: ttl + 's', priority: 'HIGH', notification: { channel_id: briefing ? 'buddy_briefings' : 'buddy_updates', sound: 'default', visibility: 'PRIVATE' } },
          apns: { headers: { 'apns-expiration': String(Math.floor(now / 1000) + ttl) }, payload: { aps: { sound: 'default' } } } } })
      });
      if (!response.body) return 'failed';
      const reader = response.body.getReader(); let size = 0; const chunks: Uint8Array[] = [];
      try {
        for (;;) {
          const { done, value } = await reader.read(); if (done) break;
          size += value.byteLength; if (size > 32768) return 'failed'; chunks.push(value);
        }
      } finally { await reader.cancel().catch(() => undefined); reader.releaseLock(); }
      const payload: unknown = JSON.parse(Buffer.concat(chunks).toString('utf8'));
      if (response.ok) return z.object({ name: z.string().min(1) }).safeParse(payload).success ? 'accepted' : 'failed';
      const error = z.object({ error: z.object({ status: z.string().optional(), details: z.array(z.object({ '@type': z.string(), errorCode: z.string().optional() })).optional() }) }).safeParse(payload);
      // Only the documented FCM-specific UNREGISTERED result is safe to prune.
      const hasCode = (code: string) => error.success && error.data.error.details?.some(d => d['@type'] === 'type.googleapis.com/google.firebase.fcm.v1.FcmError' && d.errorCode === code);
      if (response.status === 404 && hasCode('UNREGISTERED')) return 'unregistered';
      if (response.status === 403 && hasCode('SENDER_ID_MISMATCH')) return 'sender_mismatch';
      if (response.status === 401 || response.status === 403) return 'authorization_failed';
      if (response.status === 429) {
        if (error.success && (error.data.error.status === 'RESOURCE_EXHAUSTED' || hasCode('QUOTA_EXCEEDED'))) {
          const delayMs = providerRetryDelay(response.headers.get('retry-after'), Date.now(), 60000);
          if (delayMs !== null) retry({ reason: 'quota', delayMs });
        }
        return 'quota';
      }
      if (response.status >= 500) {
        if (response.status === 503 && error.success && error.data.error.status === 'UNAVAILABLE') {
          const delayMs = providerRetryDelay(response.headers.get('retry-after'), Date.now(), 10000);
          if (delayMs !== null) retry({ reason: 'unavailable', delayMs });
        }
        return 'unavailable';
      }
      return 'failed';
    } catch { return 'failed'; } // No provider error text, token, or payload is logged.
  }
}
