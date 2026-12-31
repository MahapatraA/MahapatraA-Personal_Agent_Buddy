import { randomUUID } from 'node:crypto';
import { eq, inArray } from 'drizzle-orm';
import { afterAll, afterEach, describe, expect, it, vi } from 'vitest';
import { closeDatabase, getDatabase } from '../../src/db/client';
import { googleConnections, googleOAuthAttempts, users } from '../../src/db/schema';
import { GoogleGrantRevoked } from '../../src/integrations/google/oauth-client';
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
  return { service: new GoogleService(getDatabase, () => cfg, () => client, () => true), exchange, revoke, read, client };
};
describe('Google persistence', () => {
  afterEach(async () => { if (ids.length) await getDatabase().delete(users).where(inArray(users.id, ids.splice(0))); });
  afterAll(closeDatabase);
  it('requires browser proof and the initiating user; encrypts credentials and prevents proof/state replay', async () => {
    const a = await account(), b = await account();
    const { service, exchange, revoke, read } = make();
    const start = new URL((await service.start(a, 'gmail@example.org')).authorizationUrl);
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
  it('rejects the wrong Google account before persisting or reading mail and consumes the proof', async () => {
    const a = await account();
    const { service, client, revoke, read } = make();
    const url = new URL((await service.start(a, 'secondary@example.org')).authorizationUrl);
    expect(url.searchParams.get('login_hint')).toBe('secondary@example.org');
    const proof = await service.callback(url.searchParams.get('state')!, 'code');
    await expect(service.complete(a, proof)).rejects.toThrow('does not match');
    expect(revoke).toHaveBeenCalledWith('refresh-token');
    expect(await service.status(a)).toMatchObject({ connected: false });
    await expect(service.complete(a, proof)).rejects.toThrow();
    await expect(service.read(a, 'm1')).rejects.toThrow();
    expect(client.refresh).not.toHaveBeenCalled();
    expect(read).not.toHaveBeenCalled();
    expect(await getDatabase().select().from(googleConnections).where(eq(googleConnections.userId, a))).toEqual([]);
  });
  it('blocks legacy connections from every Gmail read until explicit reconnection', async () => {
    const a = await account();
    const { service, client, read } = make();
    await getDatabase().insert(googleConnections).values({ userId: a, email: 'legacy@example.org', refreshToken: 'unverified' });
    expect(await service.status(a)).toMatchObject({ connected: false, reconnectRequired: true });
    await expect(service.read(a, 'm1')).rejects.toThrow();
    await expect(service.search(a, 'in:inbox')).rejects.toThrow();
    await expect(service.start(a, 'gmail@example.org')).rejects.toThrow('Disconnect');
    expect(client.refresh).not.toHaveBeenCalled();
    expect(read).not.toHaveBeenCalled();
    await service.disconnect(a);
    const state = new URL((await service.start(a, 'gmail@example.org')).authorizationUrl).searchParams.get('state')!;
    await service.complete(a, await service.callback(state, 'code'));
    expect(await service.status(a)).toMatchObject({ connected: true });
    const binding = await service.currentBinding(a);
    expect(binding).toBeTruthy();
    await expect(service.scanInbox(a, { from: new Date(Date.now()-3600000), to: new Date(), expectedBinding: randomUUID() })).rejects.toThrow();
    expect(client.refresh).not.toHaveBeenCalled();
  });
  it('scans oldest unread historical scope in bounded pages and carries only binding-scoped hashed IDs across continuations',async()=>{
    const a=await account(),b=await account(),{service,client,read}=make();
    for(const owner of [a,b]){
      const state=new URL((await service.start(owner,'gmail@example.org')).authorizationUrl).searchParams.get('state')!;
      await service.complete(owner,await service.callback(state,'code'));
    }
    const rows=[{id:'older',at:20},{id:'first',at:30},{id:'second',at:40},{id:'later',at:90}];
    const list=vi.spyOn(client,'listIds').mockImplementation(async(_token,query,count,page)=>{
      const start=Number(/after:(\d+)/.exec(query)?.[1]??'-1')+1,end=Number(/before:(\d+)/.exec(query)?.[1]);
      expect(query).toContain('is:unread');expect(query).toContain('from:hiring@example.org');expect(count).toBe(500);
      const matches=rows.filter(r=>r.at>=start&&r.at<end).sort((a,b)=>b.at-a.at).map(r=>r.id),skip=Number(page??0);
      return {ids:matches.slice(skip,skip+count),next:matches.length>skip+count?String(skip+count):null};
    });
    read.mockImplementation(async(_token,id)=>({id,from:'hiring@example.org',subject:'Interview '+id,date:'',snippet:'',text:'',internalDate:rows.find(r=>r.id===id)!.at*1000}));
    const window={from:new Date(25000),to:new Date(100000),historical:true as const,unreadOnly:true,oldestUnread:true as const,limit:2,filters:{sender:'hiring@example.org'}};
    const first=await service.scanInbox(a,window);
    expect(first.items.map(x=>x.id)).toEqual(['first','second']);
    expect(first.next?.reviewedHashes).toHaveLength(2);
    expect(JSON.stringify(first.next)).not.toContain('"first"');
    await expect(service.scanInbox(b,{...window,cursor:first.next,expectedBinding:first.bindingId})).rejects.toThrow();
    const second=await service.scanInbox(a,{...window,cursor:first.next,expectedBinding:first.bindingId});
    expect(second.items.map(x=>x.id)).toEqual(['later']);
    expect(second.complete).toBe(true);
    expect(read.mock.calls.map(c=>c[1])).toEqual(expect.arrayContaining(['first','second','later']));
    expect(read).toHaveBeenCalledTimes(3);
    expect(list.mock.calls.every(c=>c[2]===500)).toBe(true);
  });
  it('removes stored credentials even when OAuth configuration is unavailable', async () => {
    const a = await account();
    const { service, revoke } = make();
    const state = new URL((await service.start(a, 'gmail@example.org')).authorizationUrl).searchParams.get('state')!;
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
    const first = new URL((await service.start(a, 'gmail@example.org')).authorizationUrl).searchParams.get('state')!;
    const second = new URL((await service.start(a, 'gmail@example.org')).authorizationUrl).searchParams.get('state')!;
    await expect(service.callback(first, 'code')).rejects.toThrow();
    await getDatabase().update(googleOAuthAttempts).set({ expiresAt: new Date(0) }).where(eq(googleOAuthAttempts.userId, a));
    await expect(service.callback(second, 'code')).rejects.toThrow();
    const third = new URL((await service.start(a, 'gmail@example.org')).authorizationUrl).searchParams.get('state')!;
    const proof = await service.callback(third, 'code');
    exchange.mockRejectedValueOnce(new Error('network'));
    await expect(service.complete(a, proof)).rejects.toThrow();
    await expect(service.complete(a, proof)).rejects.toThrow();
    expect(exchange).toHaveBeenCalledTimes(1);
  });
});

describe('revoked grant processing',()=>{
  afterEach(async()=>{if(ids.length)await getDatabase().delete(users).where(inArray(users.id,ids.splice(0)));});
  afterAll(closeDatabase);
  it('erases only the revoked account and does not retry its invalid refresh credential',async()=>{
    const a=await account(), b=await account(), {service,client,read}=make();
    for(const owner of [a,b]){
      const state=new URL((await service.start(owner,'gmail@example.org')).authorizationUrl).searchParams.get('state')!;
      await service.complete(owner,await service.callback(state,'code'));
    }
    vi.mocked(client.refresh).mockRejectedValueOnce(new GoogleGrantRevoked());
    await expect(service.read(a,'m1')).rejects.toThrow('revoked');
    expect(await service.status(a)).toMatchObject({connected:false});
    expect(await service.status(b)).toMatchObject({connected:true});
    await expect(service.read(a,'m1')).rejects.toThrow();
    expect(client.refresh).toHaveBeenCalledTimes(1);
    expect(read).not.toHaveBeenCalled();
  });
});
