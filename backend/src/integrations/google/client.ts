import { z } from 'zod';
import { HttpError } from '../../errors/http-error';
import { GMAIL_SCOPE, hash, type GoogleConfig } from './config';

const tokenSchema = z.object({ access_token: z.string().min(1).max(8192), refresh_token: z.string().min(1).max(8192).optional(),
  scope: z.string().optional(), token_type: z.string().refine(t => t.toLowerCase() === 'bearer') });
const messageId = z.string().regex(/^[A-Za-z0-9_-]{1,128}$/);
const headerSchema = z.object({ name: z.string(), value: z.string() });
type Part = { mimeType?: string; filename?: string; headers?: z.infer<typeof headerSchema>[]; body?: { data?: string }; parts?: Part[] };
const partSchema: z.ZodType<Part> = z.object({ mimeType: z.string().optional(), filename: z.string().optional(),
  headers: z.array(headerSchema).optional(), body: z.object({ data: z.string().optional() }).optional(),
  get parts() { return z.array(partSchema).optional(); } });
const messageSchema = z.object({ id: messageId, snippet: z.string().optional(), payload: partSchema.optional() });
export const mailSchema = z.strictObject({ id: messageId, from: z.string(), subject: z.string(), date: z.string(), snippet: z.string(), text: z.string() });
export const searchSchema = z.strictObject({ items: z.array(mailSchema).max(5), nextPageToken: z.string().nullable() });
export type Mail = z.infer<typeof mailSchema>;

function plainText(part?: Part): string {
  if (!part || part.filename) return '';
  if (part.mimeType?.toLowerCase() === 'text/plain' && part.body?.data) return Buffer.from(part.body.data, 'base64url').toString('utf8').slice(0, 6000);
  return (part.parts ?? []).map(plainText).filter(Boolean).join('\n').slice(0, 6000);
}
function checked<S extends z.ZodType>(schema: S, value: unknown): z.output<S> {
  const result = schema.safeParse(value);
  if (!result.success) throw new HttpError(502, 'Unexpected Google response.');
  return result.data;
}
export class GoogleClient {
  constructor(private readonly cfg: GoogleConfig, private readonly fetcher: typeof fetch = fetch) {}
  authorizationUrl(state: string, verifier: string) {
    const url = new URL('https://accounts.google.com/o/oauth2/v2/auth');
    url.search = new URLSearchParams({ client_id: this.cfg.clientId, redirect_uri: this.cfg.redirectUri, response_type: 'code',
      scope: GMAIL_SCOPE, access_type: 'offline', prompt: 'consent select_account', state, code_challenge: hash(verifier), code_challenge_method: 'S256' }).toString();
    return url.toString();
  }
  private async request(url: string, init: RequestInit, signal?: AbortSignal): Promise<unknown> {
    const timeout = AbortSignal.timeout(7000);
    try {
      const response = await this.fetcher(url, { ...init, redirect: 'error', signal: signal ? AbortSignal.any([signal, timeout]) : timeout });
      if (!response.ok) {
        if (response.status === 400 || response.status === 401 || response.status === 403) throw new HttpError(409, 'Google authorization is invalid or unavailable. Reconnect if needed.');
        throw new HttpError(502, 'Google request failed.');
      }
      if (!response.body) return null;
      const reader = response.body.getReader();
      const chunks: Uint8Array[] = [];
      let size = 0;
      try {
        for (;;) {
          const { done, value } = await reader.read();
          if (done) break;
          size += value.byteLength;
          if (size > 1024 * 1024) { await reader.cancel(); throw new HttpError(502, 'Google response exceeds size limit.'); }
          chunks.push(value);
        }
      } finally { reader.releaseLock(); }
      if (!size) return null;
      return JSON.parse(Buffer.concat(chunks).toString('utf8')) as unknown;
    } catch (e) { if (e instanceof HttpError) throw e; throw new HttpError(502, 'Google request failed.'); }
  }
  private async token(fields: Record<string, string>, signal?: AbortSignal) {
    const result = checked(tokenSchema, await this.request('https://oauth2.googleapis.com/token', {
      method: 'POST', body: new URLSearchParams({ ...fields, client_id: this.cfg.clientId, client_secret: this.cfg.clientSecret }) }, signal));
    // Reject broader scopes, including tokens issued with previously granted write access.
    if (result.scope !== undefined && (result.scope.trim().split(/\s+/).length !== 1 || result.scope.trim() !== GMAIL_SCOPE))
      throw new HttpError(409, 'Google granted unexpected permissions. Revoke access and reconnect.');
    return result;
  }
  async exchange(code: string, verifier: string) {
    const result = await this.token({ grant_type: 'authorization_code', code, code_verifier: verifier, redirect_uri: this.cfg.redirectUri });
    if (!result.refresh_token || result.scope !== GMAIL_SCOPE) throw new HttpError(409, 'Google did not grant offline read-only access.');
    return { access: result.access_token, refresh: result.refresh_token };
  }
  async refresh(refresh: string, signal?: AbortSignal) {
    const result = await this.token({ grant_type: 'refresh_token', refresh_token: refresh }, signal);
    return { access: result.access_token, refresh: result.refresh_token };
  }
  async revoke(token: string): Promise<boolean> {
    try {
      await this.request('https://oauth2.googleapis.com/revoke', { method: 'POST', body: new URLSearchParams({ token }) });
      return true;
    } catch { return false; }
  }
  private gmail(path: string, access: string, signal?: AbortSignal) {
    return this.request('https://gmail.googleapis.com/gmail/v1/users/me' + path, { method: 'GET', headers: { Authorization: 'Bearer ' + access } }, signal);
  }
  async profile(access: string) {
    return checked(z.object({ emailAddress: z.email().max(320) }), await this.gmail('/profile', access));
  }
  async read(access: string, id: string, signal?: AbortSignal, metadata = false): Promise<Mail> {
    const safeId = checked(messageId, id);
    const params = new URLSearchParams({ format: metadata ? 'metadata' : 'full' });
    if (metadata) for (const name of ['From', 'Subject', 'Date']) params.append('metadataHeaders', name);
    const result = checked(messageSchema, await this.gmail('/messages/' + encodeURIComponent(safeId) + '?' + params, access, signal));
    const header = (name: string) => (result.payload?.headers?.find(h => h.name.toLowerCase() === name)?.value ?? '').slice(0, 500);
    return { id: result.id, from: header('from'), subject: header('subject'), date: header('date'), snippet: (result.snippet ?? '').slice(0, 500), text: metadata ? '' : plainText(result.payload) };
  }
  async search(access: string, query: string, pageToken?: string, signal?: AbortSignal) {
    const params = new URLSearchParams({ maxResults: '5', q: query });
    if (pageToken) params.set('pageToken', pageToken);
    const result = checked(z.object({ messages: z.array(z.object({ id: messageId })).max(5).optional(), nextPageToken: z.string().max(2048).optional() }),
      await this.gmail('/messages?' + params, access, signal));
    const items = await Promise.all((result.messages ?? []).map(m => this.read(access, m.id, signal, true)));
    return { items, nextPageToken: result.nextPageToken ?? null };
  }
}
