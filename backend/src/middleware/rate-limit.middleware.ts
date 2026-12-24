import type { RequestHandler, Request } from 'express';
import { createHash } from 'node:crypto';

interface Bucket { count: number; expiresAt: number }
export function rateLimit(options: {
  max: number; windowMs: number; key: (req: Request) => string;
  maxKeys?: number; now?: () => number;
}): RequestHandler {
  const buckets = new Map<string, Bucket>();
  const maxKeys = options.maxKeys ?? 10000;
  const clock = options.now ?? Date.now;
  let nextSweep = 0;
  return (req, res, next) => {
    const now = clock();
    if (now >= nextSweep) {
      for (const [key, bucket] of buckets) if (bucket.expiresAt <= now) buckets.delete(key);
      nextSweep = now + options.windowMs;
    }
    const key = options.key(req);
    let bucket = buckets.get(key);
    if (!bucket || bucket.expiresAt <= now) {
      if (!bucket && buckets.size >= maxKeys) {
        res.set('Retry-After', String(Math.ceil(options.windowMs / 1000)));
        res.status(429).json({ error: { status: 429, message: 'Too many requests.' } });
        return;
      }
      bucket = { count: 0, expiresAt: now + options.windowMs };
      buckets.set(key, bucket);
    }
    if (++bucket.count > options.max) {
      res.set('Retry-After', String(Math.ceil((bucket.expiresAt - now) / 1000)));
      res.status(429).json({ error: { status: 429, message: 'Too many requests.' } });
      return;
    }
    next();
  };
}
export const authIpLimit = rateLimit({
  max: 120, windowMs: 60000, key: (req) => req.ip ?? 'unknown'
});
export const authAccountLimit = rateLimit({
  max: 10, windowMs: 60000,
  key: (req) => createHash('sha256').update(typeof req.body?.email === 'string' ? req.body.email.trim().toLowerCase() : 'invalid').digest('hex')
});
