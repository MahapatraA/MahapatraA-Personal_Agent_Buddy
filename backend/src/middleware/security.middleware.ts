import type { RequestHandler } from 'express';
import { HttpError } from '../errors/http-error';
import { env } from '../config/env';

export const securityHeaders: RequestHandler = (_req, res, next) => {
  res.set({
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
    'X-Frame-Options': 'DENY',
    'Referrer-Policy': 'no-referrer',
    'Content-Security-Policy': "default-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'",
    'Permissions-Policy': 'camera=(), microphone=(), geolocation=()'
  });
  if (env.isProduction) res.set('Strict-Transport-Security', 'max-age=31536000');
  next();
};

/** Bounds actual outstanding operations, including those whose clients disconnect. */
export function boundedWork(max: number) {
  let active = 0;
  return async <T>(work: () => Promise<T>): Promise<T> => {
    if (active >= max) throw new HttpError(503, 'Service busy. Try again shortly.');
    active++;
    try { return await work(); } finally { active--; }
  };
}

/** Admission cap for open API requests; not a replacement for an ingress connection limit. */
export function limitOpenRequests(max: number): RequestHandler {
  let active = 0;
  return (_req, res, next) => {
    if (active >= max) {
      res.set('Retry-After', '1');
      res.status(503).json({ error: { status: 503, message: 'Service busy. Try again shortly.' } });
      return;
    }
    active++;
    let released = false;
    const release = () => { if (!released) { released = true; active--; } };
    res.once('finish', release); res.once('close', release);
    next();
  };
}
