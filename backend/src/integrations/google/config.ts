import { createCipheriv, createDecipheriv, randomBytes, createHash } from 'node:crypto';
import { HttpError } from '../../errors/http-error';

export const GMAIL_SCOPE = 'https://www.googleapis.com/auth/gmail.readonly';
export interface GoogleConfig { clientId: string; clientSecret: string; redirectUri: string; key: Buffer }
export function googleConfig(source: NodeJS.ProcessEnv = process.env): GoogleConfig | null {
  const { GOOGLE_CLIENT_ID: clientId, GOOGLE_CLIENT_SECRET: clientSecret, GOOGLE_REDIRECT_URI: redirectUri, GOOGLE_TOKEN_KEY: rawKey } = source;
  if (![clientId, clientSecret, redirectUri, rawKey].some(Boolean)) return null;
  if (!clientId || !clientSecret || !redirectUri || !rawKey || !/^[a-fA-F0-9]{64}$/.test(rawKey)) throw new HttpError(503, 'Google integration configuration is incomplete.');
  let url: URL;
  try { url = new URL(redirectUri); } catch { throw new HttpError(503, 'Invalid Google callback configuration.'); }
  const local = ['localhost', '127.0.0.1'].includes(url.hostname);
  if (url.username || url.password || url.search || url.hash || url.pathname !== '/api/integrations/google/callback' ||
      !(url.protocol === 'https:' || (source.NODE_ENV !== 'production' && local && url.protocol === 'http:'))) throw new HttpError(503, 'Invalid Google callback configuration.');
  return { clientId, clientSecret, redirectUri, key: Buffer.from(rawKey, 'hex') };
}
export function requireGoogleConfig(): GoogleConfig {
  const config = googleConfig();
  if (!config) throw new HttpError(503, 'Google integration is not configured.');
  return config;
}
export const secret = () => randomBytes(32).toString('base64url');
export const hash = (s: string) => createHash('sha256').update(s).digest('base64url');
export function encrypt(key: Buffer, plaintext: string, context: string): string {
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key, iv);
  cipher.setAAD(Buffer.from(context));
  const body = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
  return [iv, cipher.getAuthTag(), body].map(b => b.toString('base64url')).join('.');
}
export function decrypt(key: Buffer, ciphertext: string, context: string): string {
  try {
    const fields = ciphertext.split('.').map(s => Buffer.from(s, 'base64url'));
    if (fields.length !== 3 || fields[0].length !== 12 || fields[1].length !== 16) throw Error();
    const decipher = createDecipheriv('aes-256-gcm', key, fields[0]);
    decipher.setAAD(Buffer.from(context));
    decipher.setAuthTag(fields[1]);
    return Buffer.concat([decipher.update(fields[2]), decipher.final()]).toString('utf8');
  } catch { throw new HttpError(503, 'Google integration credentials are unavailable.'); }
}
