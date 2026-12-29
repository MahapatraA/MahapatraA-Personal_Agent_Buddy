import { randomUUID } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import request from 'supertest';
import { createApp } from '../../src/app';
import { GoogleGrantRevoked } from '../../src/integrations/google/oauth-client';
import { ExpiredInboxCursor } from '../../src/integrations/gmail-digest/incremental';
import { GoogleClient } from '../../src/integrations/google/client';
import { decrypt, encrypt, GMAIL_SCOPE, googleConfig, hash, secret } from '../../src/integrations/google/config';
import { GoogleService } from '../../src/integrations/google/service';
import { signAccessToken } from '../../src/utils/jwt';
import { registerGmailTools } from '../../src/tools/gmail';
import { ToolRegistry } from '../../src/tools/registry';
import { ToolExecutor } from '../../src/tools/executor';
import { PolicyEngine } from '../../src/tools/policy';

const cfg = { clientId: 'test-client', clientSecret: 'secret', redirectUri: 'https://example.org/api/integrations/google/callback', key: Buffer.alloc(32, 42) };
const response = (value: unknown, status = 200) => new Response(JSON.stringify(value), { status });
const token = { access_token: 'access', refresh_token: 'refresh', scope: GMAIL_SCOPE, token_type: 'Bearer' };
const fetchWith = (fn: (url: string, init?: RequestInit) => Response | Promise<Response>) =>
  vi.fn(async (url: string | URL | Request, init?: RequestInit) => fn(String(url), init));

describe('Google OAuth and read-only Gmail', () => {
  it('disables unconfigured integration and requires HTTPS production callback and a dedicated key', () => {
    expect(googleConfig({})).toBeNull();
    const env = { GOOGLE_CLIENT_ID: 'id', GOOGLE_CLIENT_SECRET: 's', GOOGLE_TOKEN_KEY: 'a'.repeat(64), GOOGLE_REDIRECT_URI: 'http://localhost:3000/api/integrations/google/callback' };
    expect(googleConfig(env)?.key.length).toBe(32);
    expect(() => googleConfig({ ...env, NODE_ENV: 'production' })).toThrow();
    expect(() => googleConfig({ ...env, GOOGLE_TOKEN_KEY: 'bad' })).toThrow();
    expect(() => googleConfig({ ...env, GOOGLE_REDIRECT_URI: 'https://example.org/other' })).toThrow();
  });
  it('encrypts with unique nonces, authenticates associated identity and rejects tampering', () => {
    const a = encrypt(cfg.key, 'refresh-token', 'user-a:refresh');
    expect(a).not.toContain('refresh-token');
    expect(a).not.toEqual(encrypt(cfg.key, 'refresh-token', 'user-a:refresh'));
    expect(decrypt(cfg.key, a, 'user-a:refresh')).toBe('refresh-token');
    expect(() => decrypt(cfg.key, a, 'user-b:refresh')).toThrow();
    const fields = a.split('.'); fields[1] = Buffer.alloc(16).toString('base64url');
    expect(() => decrypt(cfg.key, fields.join('.'), 'user-a:refresh')).toThrow();
  });
  it('requests only Gmail read-only offline access with state and PKCE S256', () => {
    const state = secret(), verifier = secret();
    const url = new URL(new GoogleClient(cfg).authorizationUrl(state, verifier));
    expect(url.origin).toBe('https://accounts.google.com');
    expect(url.searchParams.get('scope')).toBe(GMAIL_SCOPE);
    expect(url.searchParams.get('state')).toBe(state);
    expect(url.searchParams.get('code_challenge')).toBe(hash(verifier));
    expect(url.searchParams.get('code_challenge_method')).toBe('S256');
    expect(url.searchParams.get('access_type')).toBe('offline');
    expect(url.searchParams.has('client_secret')).toBe(false);
  });
  it('exchanges code with verifier and rejects broader scopes or missing refresh consent', async () => {
    const fetcher = fetchWith((_url, init) => {
      expect(init?.method).toBe('POST');
      expect((init?.body as URLSearchParams).get('code_verifier')).toBe('verifier');
      return response(token);
    });
    expect(await new GoogleClient(cfg, fetcher).exchange('code', 'verifier')).toEqual({ access: 'access', refresh: 'refresh' });
    for (const value of [{ ...token, scope: GMAIL_SCOPE + ' https://www.googleapis.com/auth/gmail.send' }, { ...token, refresh_token: undefined }]) {
      await expect(new GoogleClient(cfg, fetchWith(() => response(value))).exchange('code', 'verifier')).rejects.toThrow();
    }
  });
  it('reads only bounded plain text and excludes attachments/HTML', async () => {
    const fetcher = fetchWith((url, init) => {
      expect(new URL(url).pathname).toBe('/gmail/v1/users/me/messages/m1');
      expect(init?.method).toBe('GET');
      expect(init?.headers).toEqual({ Authorization: 'Bearer access' });
      return response({ id: 'm1', snippet: 'preview', payload: { headers: [{ name: 'Subject', value: 'Test' }], parts: [
        { mimeType: 'text/html', body: { data: Buffer.from('<script>bad</script>').toString('base64url') } },
        { mimeType: 'text/plain', filename: 'secret.txt', body: { data: Buffer.from('attachment').toString('base64url') } },
        { mimeType: 'text/plain', body: { data: Buffer.from('hello').toString('base64url') } }
      ] } });
    });
    const result = await new GoogleClient(cfg, fetcher).read('access', 'm1');
    expect(result).toMatchObject({ text: 'hello', subject: 'Test' });
    await expect(new GoogleClient(cfg, fetcher).read('access', '../profile')).rejects.toThrow();
    expect(fetcher).toHaveBeenCalledTimes(1);
  });
  it('searches using encoded query and fetches metadata only', async () => {
    const fetcher = fetchWith((url, init) => {
      const u = new URL(url);
      expect(init?.method).toBe('GET');
      if (u.pathname.endsWith('/messages')) {
        expect(u.searchParams.get('q')).toBe('from:a@example.org & x');
        expect(u.searchParams.get('maxResults')).toBe('5');
        return response({ messages: [{ id: 'm1' }], nextPageToken: 'next' });
      }
      expect(u.searchParams.get('format')).toBe('metadata');
      return response({ id: 'm1', payload: { headers: [{ name: 'From', value: 'A' }] } });
    });
    const result = await new GoogleClient(cfg, fetcher).search('access', 'from:a@example.org & x');
    expect(result).toMatchObject({ items: [{ id: 'm1', from: 'A', text: '' }], nextPageToken: 'next' });
  });
  it('rejects oversized Google responses without leaking provider error details', async () => {
    const client = new GoogleClient(cfg, fetchWith(() => response({ body: 'a'.repeat(1024 * 1024) })));
    await expect(client.profile('access')).rejects.toThrow('size limit');
    await expect(new GoogleClient(cfg, fetchWith(() => response({ error: 'private-secret' }, 403))).profile('access')).rejects.not.toThrow('private-secret');
  });
  it('authenticates all API routes, uses server user ID, and callback never returns tokens', async () => {
    const userId = randomUUID();
    const service = new GoogleService();
    const status = vi.spyOn(service, 'status').mockResolvedValue({ configured: true, connected: false, email: null });
    const start = vi.spyOn(service, 'start').mockResolvedValue({ authorizationUrl: 'https://accounts.google.com/o/oauth2/v2/auth' });
    const callback = vi.spyOn(service, 'callback').mockResolvedValue(secret());
    const app = createApp(undefined, service);
    expect((await request(app).get('/api/integrations/google/status')).status).toBe(401);
    expect((await request(app).delete('/api/integrations/google/connection')).status).toBe(401);
    const auth = 'Bearer ' + signAccessToken(userId, randomUUID());
    expect((await request(app).get('/api/integrations/google/status').set('Authorization', auth)).status).toBe(200);
    expect(status).toHaveBeenCalledWith(userId);
    for (const body of [{}, { intendedEmail: 'secondary@example.org' }, { intendedEmail: 'invalid', secondaryConsent: true }]) {
      await request(app).post('/api/integrations/google/start').set('Authorization', auth).send(body).expect(400);
    }
    expect(start).not.toHaveBeenCalled();
    await request(app).post('/api/integrations/google/start').set('Authorization', auth).send({ intendedEmail: 'secondary@example.org', secondaryConsent: true }).expect(200);
    expect(start).toHaveBeenCalledExactlyOnceWith(userId, 'secondary@example.org');
    const invalid = await request(app).get('/api/integrations/google/callback?state=bad&code=x');
    expect(invalid.status).toBe(400);
    expect(callback).not.toHaveBeenCalled();
    const result = await request(app).get('/api/integrations/google/callback').query({ state: secret(), code: 'authorization-code' });
    expect(result.status).toBe(200); expect(result.text).not.toContain('authorization-code');
    expect(result.headers['cache-control']).toBe('no-store');
    expect(result.headers['referrer-policy']).toBe('no-referrer');
  });
  it('requires explicit tool policy permission and binds calls to trusted context identity', async () => {
    const read = vi.fn().mockResolvedValue({ id: 'm1', from: '', subject: '', date: '', snippet: '', text: 'hello' });
    const search = vi.fn();
    const registry = new ToolRegistry(); registerGmailTools(registry, { read, search });
    const ctx = { userId: randomUUID(), runId: randomUUID(), signal: new AbortController().signal };
    const call = { id: '1', name: 'gmail_read', arguments: '{"id":"m1"}' };
    expect(await new ToolExecutor(registry, new PolicyEngine([])).execute(call, ctx)).toEqual({ ok: false, error: 'tool_not_permitted' });
    expect(read).not.toHaveBeenCalled();
    expect((await new ToolExecutor(registry, new PolicyEngine(['gmail_read'])).execute(call, ctx)).ok).toBe(true);
    expect(read).toHaveBeenCalledWith(ctx.userId, 'm1', expect.any(AbortSignal));
    expect(registry.list().every(tool => tool.risk === 'read')).toBe(true);
  });
});

it('retries a safe GET once, identifies expired list tokens and never retries revoked refresh',async()=>{
  let count=0;
  const client=new GoogleClient(cfg,fetchWith(()=>++count===1?response({},503):response({messages:[{id:'m1'}]})));
  expect(await client.listIds('access','is:unread',2)).toEqual({ids:['m1'],next:null});
  expect(count).toBe(2);
  const invalidPage=new GoogleClient(cfg,fetchWith(()=>response({},400)));
  await expect(invalidPage.listIds('access','is:unread',2,'expired')).rejects.toBeInstanceOf(ExpiredInboxCursor);
  const fetcher=fetchWith(()=>response({error:'invalid_grant'},400));
  await expect(new GoogleClient(cfg,fetcher).refresh('revoked')).rejects.toBeInstanceOf(GoogleGrantRevoked);
  expect(fetcher).toHaveBeenCalledTimes(1);
});
