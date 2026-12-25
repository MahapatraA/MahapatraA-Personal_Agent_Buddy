import { telemetry } from '../observability/telemetry';
import { NextFunction, Request, Response } from 'express';
import { env } from '../config/env';

interface HttpError extends Error {
  status?: number;
}

export const errorHandler = (
  error: HttpError,
  _req: Request,
  res: Response,
  _next: NextFunction
): void => {
  if (res.headersSent) { telemetry.record('service_event', 'api', 'failed'); res.destroy(); return; }
  const status = typeof error.status === 'number' && Number.isInteger(error.status) && error.status >= 400 && error.status <= 599 ? error.status : 500;
  const isServerError = status >= 500;
  const hideDetails = isServerError && env.isProduction;

  const body = {
    error: {
      status,
      requestId: res.getHeader('X-Request-ID'),
      message: hideDetails ? 'Internal server error' : error.message,
      stack: env.isProduction ? undefined : error.stack
    }
  };

  res.status(status).json(body);
};
