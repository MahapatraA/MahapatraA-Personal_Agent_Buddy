import { telemetry } from '../observability/telemetry';
import type { NextFunction, Request, Response } from 'express';
import { HttpError } from '../errors/http-error';

const messages: Record<number, string> = {
  400: 'Invalid request.', 401: 'Authentication required.', 403: 'Forbidden.',
  404: 'Not found.', 413: 'Request body too large.', 415: 'Unsupported request encoding.',
  429: 'Too many requests.', 503: 'Service unavailable.'
};

export const errorHandler = (error: unknown, _req: Request, res: Response, _next: NextFunction): void => {
  if (res.headersSent) { telemetry.record('service_event', 'api', 'failed'); res.destroy(); return; }
  const candidate = error instanceof Error ? (error as Error & { status?: unknown }).status : undefined;
  const status = typeof candidate === 'number' && Number.isInteger(candidate) && candidate >= 400 && candidate <= 599 ? candidate : 500;
  // Framework errors can include input fragments, paths, or provider/driver details.
  // Only explicitly constructed application 4xx messages may reach the client.
  const message = error instanceof HttpError && status < 500 ? error.message :
    messages[status] ?? (status >= 500 ? 'Internal server error' : 'Invalid request.');
  res.status(status).json({ error: { status, requestId: res.getHeader('X-Request-ID'), message } });
};
