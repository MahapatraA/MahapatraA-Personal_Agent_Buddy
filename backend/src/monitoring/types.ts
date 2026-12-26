import { createHash } from 'node:crypto';
import { z } from 'zod';
import { validTimezone } from '../briefings/schedule';
import { MATCHER_VERSION } from '../discovery/ranking';
import { sourceSchema, type Source, type SourceResult } from '../discovery/source';

export const monitoringSettingsSchema = z.strictObject({
  query: z.string().trim().min(1).max(100).refine(value => !/[\u0000-\u001f\u007f]/.test(value)),
  location: z.string().trim().max(100).refine(value => !/[\u0000-\u001f\u007f]/.test(value)),
  time: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/),
  timezone: z.string().max(64).refine(validTimezone),
  push: z.boolean(),
  sourceFingerprint: z.string().regex(/^[a-f0-9]{64}$/),
  consent: z.literal(true)
});
export const monitorActionInput = monitoringSettingsSchema.omit({ consent: true }).extend({ sources: z.array(sourceSchema).min(1).max(5) });
export type MonitorInput = Omit<z.infer<typeof monitoringSettingsSchema>, 'consent'>;
export type MonitorSummary = {
  scheduledAt: string; completedAt: string;
  sources: (Source & { status: SourceResult['status'] })[];
  newCount: number; truncated: boolean; storageFull: boolean;
  notification: 'not_requested' | 'no_new_jobs' | 'unconfirmed' | 'accepted';
};
export function sourceFingerprint(sources: Source[]) {
  const canonical = sources.map(s => [s.provider, s.board, s.company]).sort((a, b) => JSON.stringify(a) < JSON.stringify(b) ? -1 : JSON.stringify(a) > JSON.stringify(b) ? 1 : 0);
  return createHash('sha256').update(JSON.stringify([MATCHER_VERSION, canonical])).digest('hex');
}
