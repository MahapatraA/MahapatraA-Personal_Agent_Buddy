import { createPrivateKey, createCipheriv, createDecipheriv, randomBytes, createHash } from 'node:crypto';
import { HttpError } from '../../errors/http-error';

export interface FcmConfig { projectId: string; clientEmail: string; privateKey: string; tokenKey: Buffer }
export function fcmConfig(source: NodeJS.ProcessEnv = process.env): FcmConfig | null {
  if (source.FCM_ENABLED !== 'true') return null;
  const { FCM_PROJECT_ID: projectId, FCM_CLIENT_EMAIL: clientEmail, FCM_PRIVATE_KEY: raw, FCM_TOKEN_KEY: key } = source;
  const invalid = () => new HttpError(503, 'FCM configuration is incomplete.');
  if (!projectId || !/^[a-z][a-z0-9-]{4,62}$/.test(projectId) || !clientEmail || !/^[^\s@]+@[^\s@]+$/.test(clientEmail) ||
    !raw || !key || !/^[a-fA-F0-9]{64}$/.test(key)) throw invalid();
  const privateKey = raw.replace(/\\n/g, '\n');
  try { if (createPrivateKey(privateKey).asymmetricKeyType !== 'rsa') throw Error(); } catch { throw invalid(); }
  return { projectId, clientEmail, privateKey, tokenKey: Buffer.from(key, 'hex') };
}
export const tokenHash = (token: string) => createHash('sha256').update(token).digest('hex');
export function sealToken(token: string, key: Buffer, context: string) {
  const iv = randomBytes(12), cipher = createCipheriv('aes-256-gcm', key, iv);
  cipher.setAAD(Buffer.from(context));
  const body = Buffer.concat([cipher.update(token, 'utf8'), cipher.final()]);
  return [iv, cipher.getAuthTag(), body].map(v => v.toString('base64url')).join('.');
}
export function openToken(ciphertext: string, key: Buffer, context: string): string {
  try {
    const fields = ciphertext.split('.').map(s => Buffer.from(s, 'base64url'));
    const [iv, tag, body] = fields;
    if (fields.length !== 3 || iv.length !== 12 || tag.length !== 16) throw Error();
    const decipher = createDecipheriv('aes-256-gcm', key, iv);
    decipher.setAAD(Buffer.from(context)); decipher.setAuthTag(tag);
    return Buffer.concat([decipher.update(body), decipher.final()]).toString('utf8');
  } catch { throw new HttpError(503, 'Device credential unavailable. Re-register the device.'); }
}
