import { randomUUID } from 'node:crypto';
import { eq, inArray } from 'drizzle-orm';
import { afterAll, afterEach, describe, expect, it, vi } from 'vitest';
import { closeDatabase, getDatabase } from '../../src/db/client';
import { googleConnections, googleOAuthAttempts, users } from '../../src/db/schema';
import { GoogleService } from '../../src/integrations/google/service';
import { GoogleClient } from '../../src/integrations/google/client';
import { GMAIL_SCOPE } from '../../src/integrations/google/config';

const cfg = { clientId: 'id', clientSecret: 'secret', redirectUri: 'https://example.org/api/integrations/google/callback', key: Buffer.alloc(32, 7) };
const ids: string[] = [];
async function account() {
  const id = randomUUID(); ids.push(id);
  await getDatabase().insert(users).values({ id, email: id + '@example.org', passwordHash: 'test-only' });
  return id;
}
const make = () => {
  const client = new GoogleClient(cfg);
  const exchange = vi.spyOn(client, 'exchange').mockResolvedValue({ access: 'access', refresh: 'refresh-token' });
  vi.spyOn(client, 'profile').mockResolvedValue({ emailAddress: 'gmail@example.org' });
  vi.spyOn(client, 'refresh').mockResolvedValue({ access: 'access', refresh: undefined });
  const revoke = vi.spyOn(client, 'revoke').mockResolvedValue(true);
  const read = vi.spyOn(client, 'read').mockResolvedValue({ id: 'm1', from: '', subject: '', date: '', snippet: '', text: 'hello' });
  return { service: new GoogleService(getDatabase, () => cfg, () => client, () => true), exchange, revoke, read };
};
describe('Google persistence', () => {
  afterEach(async () => { if (ids.length) await getDatabase().delete(users).where(inArray(users.id, ids.splice(0))); });
  afterAll(closeDatabase);
  it('requires browser proof and the initiating user; encrypts credentials and prevents proof/state replay', async () => {
    const a = await account(), b = await account();
    const { service, exchange, revoke, read } = make();
    const start = new URL((await service.start(a)).authorizationUrl);
    expect(start.searchParams.get('scope')).toBe(GMAIL_SCOPE);
    const state = start.searchParams.get('state')!;
    const proof = await service.callback(state, 'auth-code');
    await expect(service.complete(b, proof)).rejects.toThrow();
    await expect(service.callback(state, 'auth-code')).rejects.toThrow();
    expect(exchange).not.toHaveBeenCalled();
    expect(await service.complete(a, proof)).toEqual({ connected: true, email: 'gmail@example.org' });
    await expect(service.complete(a, proof)).rejects.toThrow();
    const [row] = await getDatabase().select().from(googleConnections).where(eq(googleConnections.userId, a));
    expect(row.refreshToken).not.toContain('refresh-token');
    expect(await service.status(b)).toMatchObject({ connected: false });
    await expect(service.read(b, 'm1')).rejects.toThrow();
    expect(read).not.toHaveBeenCalled();
    expect((await service.read(a, 'm1')).text).toBe('hello');
    expect(await service.disconnect(a)).toEqual({ disconnected: true, revoked: true });
    expect(revoke).toHaveBeenCalledWith('refresh-token');
    expect(await service.status(a)).toMatchObject({ connected: false });
  });
  it('removes stored credentials even when OAuth configuration is unavailable', async () => {
    const a = await account();
    const { service, revoke } = make();
    const state = new URL((await service.start(a)).authorizationUrl).searchParams.get('state')!;
    await service.complete(a, await service.callback(state, 'code'));
    const offline = new GoogleService(getDatabase, () => { throw new Error('missing configuration'); }, () => { throw new Error('must not construct client'); }, () => false);
    expect(await offline.disconnect(a)).toEqual({ disconnected: true, revoked: false });
    expect(revoke).not.toHaveBeenCalled();
    expect(await service.status(a)).toMatchObject({ connected: false });
    expect(await offline.disconnect(a)).toEqual({ disconnected: true, revoked: true });
  });
  it('rejects expired and superseded states and consumes a failed exchange attempt', async () => {
    const a = await account();
    const { service, exchange } = make();
    const first = new URL((await service.start(a)).authorizationUrl).searchParams.get('state')!;
    const second = new URL((await service.start(a)).authorizationUrl).searchParams.get('state')!;
    await expect(service.callback(first, 'code')).rejects.toThrow();
    await getDatabase().update(googleOAuthAttempts).set({ expiresAt: new Date(0) }).where(eq(googleOAuthAttempts.userId, a));
    await expect(service.callback(second, 'code')).rejects.toThrow();
    const third = new URL((await service.start(a)).authorizationUrl).searchParams.get('state')!;
    const proof = await service.callback(third, 'code');
    exchange.mockRejectedValueOnce(new Error('network'));
    await expect(service.complete(a, proof)).rejects.toThrow();
    await expect(service.complete(a, proof)).rejects.toThrow();
    expect(exchange).toHaveBeenCalledTimes(1);
  });
});
