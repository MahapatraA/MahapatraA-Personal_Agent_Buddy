import '../config/env';
import { AsyncLocalStorage } from 'node:async_hooks';
import { performance } from 'node:perf_hooks';
import { observabilityConfig, type LogLevel } from './config';

const levels = { info: 0, warn: 1, error: 2, off: 3 } as const;
// Static event and label allowlists. Never serialize an Error, request, provider result or arbitrary context.
const groups = {
  http_request: ['health', 'auth', 'conversations', 'chat', 'calendar', 'google', 'notifications', 'approvals', 'memory', 'briefings', 'applications', 'job_monitoring', 'job_discovery', 'jobs', 'other'],
  agent_run: ['chat'],
  model_usage: ['reported','unavailable'],
  agent_tool: ['current_time', 'memory_store', 'schedule_reminder', 'web_search', 'unknown'],
  job_attempt: ['maintenance', 'reminder', 'briefing', 'job_monitor', 'notification_retry'],
  dispatch_tick: ['scheduler'],
  service_event: ['api', 'worker', 'database', 'redis', 'queue', 'maintenance']
} as const;
type Event = keyof typeof groups;
const outcomes = ['ok', 'failed', 'cancelled', 'unconfirmed', 'persistence_failed', 'rejected', 'aborted', '1xx', '2xx', '3xx', '4xx', '5xx', 'started', 'stopped', 'unavailable', 'fatal'] as const;
type Outcome = typeof outcomes[number];
const codes = ['invalid_input', 'invalid_response', 'limit', 'cancelled', 'provider_failed', 'provider_unconfigured', 'run_expired'] as const;
const buckets = [0.005, 0.025, 0.1, 0.25, 0.5, 1, 2.5, 5, 15, 30, 60, 120];
const context = new AsyncLocalStorage<string>();
export const requestContext = context;
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const elapsed = (start: number) => Math.max(0, (performance.now() - start) / 1000);
export const startTimer = () => performance.now();

interface Fields {
  duration?: number; runId?: string; jobId?: string; status?: number; code?: string;
  providerCalls?: number; toolCalls?: number; inputTokens?: number | null; outputTokens?: number | null;
}
interface Series { event: Event; group: string; outcome: Outcome; count: number; sum: number; timed: number; buckets: number[] }
const finite = (v: unknown, max: number): v is number => typeof v === 'number' && Number.isFinite(v) && v >= 0 && v <= max;

function stdoutSink(line: string): void {
  // Drop logs under backpressure instead of allowing unbounded buffering.
  if (!process.stdout.destroyed && !process.stdout.writableNeedDrain) process.stdout.write(line + '\n');
}
export class Telemetry {
  private readonly series = new Map<string, Series>();
  private lastDispatch = 0;
  constructor(private readonly level: LogLevel, private readonly sink: (line: string) => void = stdoutSink) {}

  record(event: Event, group: string, outcome: Outcome, fields: Fields = {}, quiet = false): void {
    // Defense in depth even for incorrectly typed callers.
    if (!Object.hasOwn(groups, event) || !outcomes.includes(outcome)) return;
    if (!(groups[event] as readonly string[]).includes(group)) {
      if (event !== 'agent_tool') return;
      group = 'unknown';
    }
    const key = [event, group, outcome].join(':');
    let series = this.series.get(key);
    if (!series) {
      series = { event, group, outcome, count: 0, sum: 0, timed: 0, buckets: buckets.map(() => 0) };
      this.series.set(key, series);
    }
    series.count++;
    if (finite(fields.duration, 86400)) {
      series.timed++; series.sum += fields.duration;
      buckets.forEach((bound, i) => { if (fields.duration! <= bound) series!.buckets[i]!++; });
    }
    if (event === 'dispatch_tick' && outcome === 'ok') this.lastDispatch = Date.now() / 1000;
    const level: LogLevel = ['failed', '5xx', 'persistence_failed', 'unavailable', 'fatal'].includes(outcome) ? 'error'
      : ['unconfirmed', 'rejected', 'aborted'].includes(outcome) ? 'warn' : 'info';
    if (quiet || levels[level] < levels[this.level] || this.level === 'off') return;
    const entry: Record<string, unknown> = { timestamp: new Date().toISOString(), level, event, group, outcome };
    const requestId = context.getStore();
    if (requestId && uuid.test(requestId)) entry.requestId = requestId;
    for (const name of ['runId', 'jobId'] as const) if (typeof fields[name] === 'string' && uuid.test(fields[name])) entry[name] = fields[name];
    if (finite(fields.duration, 86400)) entry.durationMs = Math.round(fields.duration * 1000);
    if (Number.isInteger(fields.status) && fields.status! >= 100 && fields.status! <= 599) entry.status = fields.status;
    if ((codes as readonly string[]).includes(fields.code ?? '')) entry.code = fields.code;
    for (const name of ['providerCalls', 'toolCalls', 'inputTokens', 'outputTokens'] as const) {
      if (finite(fields[name], 100000000) && Number.isInteger(fields[name])) entry[name] = fields[name];
    }
    // Logging must not affect delivery, transaction outcome or request success.
    try { this.sink(JSON.stringify(entry)); } catch { /* diagnostic sink unavailable */ }
  }

  render(): string {
    const lines = ['# HELP buddy_events_total Observed events in this process.', '# TYPE buddy_events_total counter'];
    const series = [...this.series.values()];
    const labels = (s: Series) => `event="${s.event}",group="${s.group}",outcome="${s.outcome}"`;
    for (const s of series) lines.push(`buddy_events_total{${labels(s)}} ${s.count}`);
    lines.push('# HELP buddy_event_duration_seconds Observed operation duration in seconds.', '# TYPE buddy_event_duration_seconds histogram');
    for (const s of series.filter(s => s.timed)) {
      for (let i = 0; i < buckets.length; i++) lines.push(`buddy_event_duration_seconds_bucket{${labels(s)},le="${buckets[i]}"} ${s.buckets[i]}`);
      lines.push(`buddy_event_duration_seconds_bucket{${labels(s)},le="+Inf"} ${s.timed}`,
        `buddy_event_duration_seconds_count{${labels(s)}} ${s.timed}`, `buddy_event_duration_seconds_sum{${labels(s)}} ${s.sum}`);
    }
    lines.push('# TYPE buddy_process_uptime_seconds gauge', `buddy_process_uptime_seconds ${process.uptime()}`,
      '# TYPE buddy_process_resident_memory_bytes gauge', `buddy_process_resident_memory_bytes ${process.memoryUsage().rss}`,
      '# TYPE buddy_last_dispatch_success_timestamp_seconds gauge', `buddy_last_dispatch_success_timestamp_seconds ${this.lastDispatch}`);
    return lines.join('\n') + '\n';
  }
}
// Async EPIPE or a closed log collector must not crash a running request.
process.stdout.on('error', () => undefined);
export const telemetry = new Telemetry(observabilityConfig().level);
