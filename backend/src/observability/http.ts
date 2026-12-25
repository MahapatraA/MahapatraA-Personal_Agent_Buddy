import { randomUUID, createHash, timingSafeEqual } from 'node:crypto';
import type { IncomingMessage, ServerResponse } from 'node:http';
import type { RequestHandler } from 'express';
import { elapsed, requestContext, startTimer, telemetry, type Telemetry } from './telemetry';

const groups: Record<string, string> = {
  health: 'health', auth: 'auth', conversations: 'conversations', chat: 'chat',
  'integrations/calendar': 'calendar', 'integrations/google': 'google',
  notifications: 'notifications', approvals: 'approvals', memory: 'memory',
  briefings: 'briefings', applications: 'applications', 'job-monitoring': 'job_monitoring',
  'job-discovery': 'job_discovery', jobs: 'jobs'
};
export function routeGroup(path: string): string {
  const parts = path.split('/');
  if (parts[1]?.toLowerCase() !== 'api') return 'other';
  const first = (parts[2] ?? '').toLowerCase();
  const key = first === 'integrations' ? first + '/' + (parts[3] ?? '').toLowerCase() : first;
  return Object.hasOwn(groups, key) ? groups[key]! : 'other';
}
export function observeRequests(observer = telemetry): RequestHandler {
  return (req, res, next) => {
    const id = randomUUID(), group = routeGroup(req.path), start = startTimer();
    res.setHeader('X-Request-ID', id);
    let recorded = false;
    const finish = (aborted: boolean) => {
      if (recorded) return;
      recorded = true;
      requestContext.run(id, () => {
        const status = res.statusCode;
        const outcome = aborted ? 'aborted' : status >= 500 ? '5xx' : status >= 400 ? '4xx' : status >= 300 ? '3xx' : status >= 200 ? '2xx' : '1xx';
        observer.record('http_request', group, outcome, { duration: elapsed(start), ...(aborted ? {} : { status }) });
      });
    };
    res.once('finish', () => finish(false));
    res.once('close', () => finish(!res.writableFinished));
    requestContext.run(id, next);
  };
}
const digest = (value: string) => createHash('sha256').update(value).digest();
export function metricsHandler(token?: string, observer: Telemetry = telemetry) {
  const expected = token ? digest('Bearer ' + token) : undefined;
  return (req: IncomingMessage, res: ServerResponse): void => {
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    const auth = req.headers.authorization;
    if (!expected || req.method !== 'GET' || typeof auth !== 'string' ||
        !timingSafeEqual(expected, digest(auth))) {
      res.statusCode = 404; res.end(); return;
    }
    res.setHeader('Content-Type', 'text/plain; version=0.0.4; charset=utf-8');
    res.end(observer.render());
  };
}
