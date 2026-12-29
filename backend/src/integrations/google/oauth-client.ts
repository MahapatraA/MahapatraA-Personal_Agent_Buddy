import { z } from 'zod';
import { HttpError } from '../../errors/http-error';
import { hash, type GoogleConfig } from './config';

const tokenSchema = z.object({ access_token: z.string().min(1).max(8192), refresh_token: z.string().min(1).max(8192).optional(),
  scope: z.string().optional(), token_type: z.string().refine(t => t.toLowerCase() === 'bearer') });
function checked<S extends z.ZodType>(schema: S, value: unknown): z.output<S> {
  const result = schema.safeParse(value);
  if (!result.success) throw new HttpError(502, 'Unexpected Google response.');
  return result.data;
}
export class GoogleOAuthClient {
  constructor(private readonly cfg: GoogleConfig, private readonly scope: string, private readonly fetcher: typeof fetch = fetch) {}
  authorizationUrl(state: string, verifier: string, loginHint?: string) {
    const url = new URL('https://accounts.google.com/o/oauth2/v2/auth');
    url.search = new URLSearchParams({ client_id: this.cfg.clientId, redirect_uri: this.cfg.redirectUri, response_type: 'code',
      scope: this.scope, include_granted_scopes: 'false', access_type: 'offline', prompt: 'consent select_account', state, code_challenge: hash(verifier), code_challenge_method: 'S256', ...(loginHint ? { login_hint: loginHint } : {}) }).toString();
    return url.toString();
  }
  protected async request(url: string, init: RequestInit, signal?: AbortSignal): Promise<unknown> {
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
    if (result.scope !== undefined && (result.scope.trim().split(/\s+/).length !== 1 || result.scope.trim() !== this.scope))
      throw new HttpError(409, 'Google granted unexpected permissions. Revoke access and reconnect.');
    return result;
  }
  async exchange(code: string, verifier: string) {
    const result = await this.token({ grant_type: 'authorization_code', code, code_verifier: verifier, redirect_uri: this.cfg.redirectUri });
    if (!result.refresh_token || result.scope !== this.scope) throw new HttpError(409, 'Google did not grant the requested offline access.');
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
}
