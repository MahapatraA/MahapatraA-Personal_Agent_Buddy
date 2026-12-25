import jwt, { JwtPayload } from 'jsonwebtoken';
import { env } from '../config/env';
import { ACCESS_TOKEN_TTL_SECONDS } from '../config/auth';
import { unauthorized } from '../errors/http-error';

const JWT_ALGORITHM = 'HS256';
const JWT_ISSUER = 'buddy';
const JWT_AUDIENCE = 'buddy-api';

export function getJwtSecret(): string {
  if (env.jwtSecret === undefined) {
    throw new Error('JWT_SECRET is not configured. Set it to sign and verify access tokens.');
  }

  return env.jwtSecret;
}

export interface AccessTokenPayload extends JwtPayload {
  sub: string;
  sid: string;
}

export function signAccessToken(userId: string, familyId: string): string {
  return jwt.sign({ sub: userId, sid: familyId }, getJwtSecret(), {
    algorithm: JWT_ALGORITHM,
    expiresIn: ACCESS_TOKEN_TTL_SECONDS,
    issuer: JWT_ISSUER,
    audience: JWT_AUDIENCE
  });
}

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function verifyAccessToken(token: string): AccessTokenPayload {
  let payload: string | JwtPayload;

  try {
    payload = jwt.verify(token, getJwtSecret(), { algorithms: [JWT_ALGORITHM], issuer: JWT_ISSUER, audience: JWT_AUDIENCE });
  } catch {
    throw unauthorized('Invalid or expired access token.');
  }

  if (typeof payload === 'string' || typeof payload.sub !== 'string' || !UUID_PATTERN.test(payload.sub) || typeof payload.exp !== 'number' ||
      (typeof payload.sid !== 'string' || !UUID_PATTERN.test(payload.sid)) ||
      !Number.isInteger(payload.iat) || !Number.isInteger(payload.exp) || payload.exp <= payload.iat! ||
      payload.exp - payload.iat! > ACCESS_TOKEN_TTL_SECONDS || payload.iat! > Math.floor(Date.now() / 1000) + 5) {
    throw unauthorized('Invalid or expired access token.');
  }

  return payload as AccessTokenPayload;
}
