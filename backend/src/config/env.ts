import dotenv from 'dotenv';
import { parseDatabaseUrl, validateProductionDatabaseUrl } from './database-url';
export { parseDatabaseUrl } from './database-url';

dotenv.config({ path: ['.env', '../.env'], quiet: true });

export interface Env {
  nodeEnv: string;
  port: number;
  isProduction: boolean;
  databaseUrl: string | undefined;
  jwtSecret: string | undefined;
}

const DEFAULT_PORT = 3000;
const MIN_PRODUCTION_JWT_SECRET_LENGTH = 32;

export function parsePort(value: string | undefined): number {
  if (value === undefined || value.trim() === '') {
    return DEFAULT_PORT;
  }

  const port = Number(value);

  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error('Invalid PORT value: expected an integer between 1 and 65535.');
  }

  return port;
}

export function parseJwtSecret(value: string | undefined): string | undefined {
  if (value === undefined || value.trim() === '') {
    return undefined;
  }

  return value;
}

export function loadEnv(source: NodeJS.ProcessEnv = process.env): Env {
  const nodeEnv = source.NODE_ENV ?? 'development';
  if (!['development', 'test', 'production'].includes(nodeEnv)) throw new Error('Invalid NODE_ENV.');
  const isProduction = nodeEnv === 'production';
  const jwtSecret = parseJwtSecret(source.JWT_SECRET);

  if (isProduction && jwtSecret === undefined) {
    throw new Error('JWT_SECRET must be explicitly configured in production.');
  }

  if (isProduction && jwtSecret !== undefined && jwtSecret.length < MIN_PRODUCTION_JWT_SECRET_LENGTH) {
    throw new Error(
      `JWT_SECRET must be at least ${MIN_PRODUCTION_JWT_SECRET_LENGTH} characters long in production.`
    );
  }

  const databaseUrl = parseDatabaseUrl(source.DATABASE_URL);
  if (isProduction && !databaseUrl) {
    throw new Error('DATABASE_URL must be configured in production.');
  }
  if (isProduction) {
    validateProductionDatabaseUrl(databaseUrl!, source);
    if (source.METRICS_TOKEN && source.METRICS_TOKEN === jwtSecret) throw new Error('METRICS_TOKEN must be independent of JWT_SECRET.');
    const keys = [source.GOOGLE_TOKEN_KEY, source.CALENDAR_TOKEN_KEY, source.FCM_TOKEN_KEY, source.EMAIL_AI_CONSENT_KEY]
      .filter((key): key is string => !!key).map(key => key.toLowerCase());
    if (new Set(keys).size !== keys.length) throw new Error('Integration encryption and consent keys must be independent.');
  }
  return {
    nodeEnv,
    port: parsePort(source.PORT),
    isProduction,
    databaseUrl,
    jwtSecret
  };
}

export const env: Env = loadEnv();
