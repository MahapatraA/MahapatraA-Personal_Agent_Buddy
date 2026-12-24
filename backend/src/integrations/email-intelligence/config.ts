import { HttpError } from '../../errors/http-error';

export interface EmailAIConfig {
  baseUrl: string;
  apiKey: string;
  model: string;
  consentKey: Buffer;
}

/** Policy attestation is an operator gate, not automatic provider compliance verification. */
export function emailAIConfig(source: NodeJS.ProcessEnv = process.env): EmailAIConfig | null {
  if (source.EMAIL_AI_ENABLED !== 'true' || source.EMAIL_AI_POLICY_ACKNOWLEDGED !== 'true') return null;
  const { EMAIL_AI_BASE_URL: baseUrl, EMAIL_AI_API_KEY: apiKey, EMAIL_AI_MODEL: model, EMAIL_AI_CONSENT_KEY: key } = source;
  const invalid = () => new HttpError(503, 'Email intelligence configuration is incomplete.');
  if (!baseUrl || !apiKey?.trim() || !model?.trim() || model.length > 200 || !key || !/^[a-fA-F0-9]{64}$/.test(key)) throw invalid();
  let url: URL;
  try { url = new URL(baseUrl); } catch { throw invalid(); }
  if (url.protocol !== 'https:' || url.username || url.password || url.search || url.hash || url.toString().length > 500) throw invalid();
  url.pathname = url.pathname.replace(/\/$/, '');
  return { baseUrl: url.toString().replace(/\/$/, ''), apiKey, model, consentKey: Buffer.from(key, 'hex') };
}
