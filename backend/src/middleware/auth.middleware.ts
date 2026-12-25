import { isActiveSession } from '../services/session.service';
import { NextFunction, Request, Response } from 'express';
import { unauthorized } from '../errors/http-error';
import { verifyAccessToken } from '../utils/jwt';

export const authenticate = async (req: Request, _res: Response, next: NextFunction): Promise<void> => {
  const header = req.headers.authorization;

  if (typeof header !== 'string') {
    throw unauthorized();
  }

  const [scheme, token, ...rest] = header.split(' ');

  if (scheme !== 'Bearer' || token === undefined || token === '' || token.length > 2048 || rest.length > 0) {
    throw unauthorized();
  }

  const payload = verifyAccessToken(token);

  if (!await isActiveSession(payload.sub, payload.sid)) throw unauthorized('Session expired or revoked.');
  req.user = { id: payload.sub, sessionId: payload.sid };
  next();
};
