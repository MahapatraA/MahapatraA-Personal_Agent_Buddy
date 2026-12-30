import { randomUUID } from 'node:crypto';
import { afterEach, afterAll, describe, it, expect } from 'vitest';
import { inArray, eq } from 'drizzle-orm';
import { closeDatabase, getDatabase } from '../../src/db/client';
import { users, notificationDevices, refreshTokens,backgroundJobs,notificationDeliveries } from '../../src/db/schema';
import { register, refresh, logout, login } from '../../src/services/auth.service';
import { verifyAccessToken } from '../../src/utils/jwt';
import { DatabaseDeviceStore, cleanupNotificationDevices } from '../../src/integrations/notifications/repository';
import { JobRepository } from '../../src/jobs/repository';
import { retryKey } from '../../src/integrations/notifications/retry-policy';
import { tokenHash } from '../../src/integrations/notifications/config';

const ids: string[] = [];
const pw = 'StrongPassword123!';
async function account() {
  const result = await register({ email: randomUUID() + '@example.org', password: pw });
  ids.push(result.user.id);
  return { result, session: { userId: result.user.id, familyId: verifyAccessToken(result.accessToken).sid! } };
}
const deviceInput = (installationId = randomUUID(), token = randomUUID()) => ({ installationId, tokenHash: tokenHash(token), tokenCiphertext: 'ciphertext', platform: 'android' as const });
describe('notification registration database', () => {
  afterEach(async () => { if (ids.length) await getDatabase().delete(users).where(inArray(users.id, ids.splice(0))); });
  afterAll(closeDatabase);
  it('binds registration to the active family, preserves it on rotation, removes it on logout', async () => {
    const { result, session } = await account(), store = new DatabaseDeviceStore(), input = deviceInput();
    const other = await login({ email: result.user.email, password: pw });
    const otherSession = { userId: session.userId, familyId: verifyAccessToken(other.accessToken).sid! };
    await store.register(session, input, new Date());
    expect(await store.owned(otherSession, input.installationId, new Date())).toBeNull();
    expect(await store.active(session.userId, new Date())).toHaveLength(1);
    const rotated = await refresh({ refreshToken: result.refreshToken });
    expect(verifyAccessToken(rotated.accessToken).sid).toBe(session.familyId);
    expect(await store.owned(session, input.installationId, new Date())).not.toBeNull();
    await logout({ refreshToken: rotated.refreshToken });
    expect(await store.active(session.userId, new Date())).toEqual([]);
    await expect(store.register(session, input, new Date())).rejects.toThrow('expired');
    await store.register(otherSession, input, new Date());
    expect(await store.active(session.userId, new Date())).toHaveLength(1);
  });
  it('revokes devices on replay, prevents duplicate token registration and ignores late prune for newer token', async () => {
    const a = await account(), b = await account(), store = new DatabaseDeviceStore(), old = deviceInput();
    await store.register(a.session, old, new Date());
    await expect(store.register(b.session, { ...old, installationId: randomUUID() }, new Date())).rejects.toThrow('already registered');
    await expect(store.register(b.session, deviceInput(old.installationId), new Date())).rejects.toThrow('another account');
    const previous = (await store.owned(a.session, old.installationId, new Date()))!;
    const next = deviceInput(old.installationId);
    await store.register(a.session, next, new Date());
    await store.prune(previous);
    expect((await store.owned(a.session, old.installationId, new Date()))?.tokenHash).toBe(next.tokenHash);
    await refresh({ refreshToken: a.result.refreshToken });
    await expect(refresh({ refreshToken: a.result.refreshToken })).rejects.toThrow();
    expect(await store.active(a.session.userId, new Date())).toHaveLength(0);
  });
  it('reserves an occurrence once across callers, records only matching token/family receipts, and removes them on logout', async () => {
    const a = await account(), b = await account(), store = new DatabaseDeviceStore(), now = new Date();
    const input = { ...deviceInput(), tracked: true };
    await store.register(a.session,input,now);
    const device = (await store.owned(a.session,input.installationId,now))!;
    const requestId = randomUUID();
    const results = await Promise.all([store.reserve(device,'reminder',requestId,now),store.reserve(device,'reminder',requestId,now)]);
    expect(results.filter(r=>r?.fresh)).toHaveLength(1);
    const id = results[0]!.id;
    expect(results[1]?.id).toBe(id);
    await store.finish(id,'accepted');
    const receipt = { deliveryId:id,receivedAt:now.getTime()+1000,display:'posted' as const };
    await expect(store.receipts(b.session,input.installationId,[receipt],now)).rejects.toThrow('No active');
    await store.receipts(a.session,input.installationId,[{ ...receipt, deliveryId:randomUUID() },receipt],now);
    await store.receipts(a.session,input.installationId,[{...receipt,display:'blocked'}],now);
    expect(await store.deliveries(a.session,input.installationId,now)).toEqual([expect.objectContaining({id,status:'accepted',display:'posted',receivedAt:new Date(receipt.receivedAt)})]);
    await store.register(a.session,{...input,tokenHash:tokenHash(randomUUID())},now);
    expect(await store.deliveries(a.session,input.installationId,now)).toEqual([]);
    await store.receipts(a.session,input.installationId,[receipt],now);
    await logout({refreshToken:a.result.refreshToken});
    await expect(store.deliveries(a.session,input.installationId,now)).rejects.toThrow('expired');
  });
  it('durably schedules explicit rejection, recovers an unclaimed retry lease, and fences simultaneous or ambiguous delivery',async()=>{
    const a=await account(),store=new DatabaseDeviceStore(),jobs=new JobRepository(),now=new Date();
    const input={...deviceInput(),tracked:true};
    await store.register(a.session,input,now);
    const device=(await store.owned(a.session,input.installationId,now))!;
    const [source]=await getDatabase().insert(backgroundJobs).values({userId:a.session.userId,kind:'reminder',status:'running',scheduledAt:now,nextAttemptAt:now,maxAttempts:1}).returning();
    const reservation=(await store.reserve(device,'reminder',source.id,now))!;
    const due=new Date(+now+60000),deadline=new Date(+now+86400000);
    const key=retryKey(reservation.id,2);
    try {
      await store.finish(reservation.id,'quota',{at:due,deadline,attempt:2});
      const [retry]=await getDatabase().select().from(backgroundJobs).where(eq(backgroundJobs.scheduleKey,key));
      expect(retry).toMatchObject({userId:null,kind:'notification_retry',status:'queued',nextAttemptAt:due});
      expect(await store.claimRetry(reservation.id,2,now)).toBeNull();
      expect(await jobs.claim({id:retry.id,attempt:1},due)).not.toBeNull();
      const recoveredAt=new Date(+due+120001);
      await jobs.recover(recoveredAt);
      const [recovered]=await getDatabase().select().from(backgroundJobs).where(eq(backgroundJobs.id,retry.id));
      expect(recovered.status).toBe('queued');
      const when=recovered.nextAttemptAt;
      const running=(await jobs.claim({id:retry.id,attempt:2},when))!;
      const claims=await Promise.all([store.claimRetry(reservation.id,2,when),store.claimRetry(reservation.id,2,when)]);
      expect(claims.filter(Boolean)).toHaveLength(1);
      expect(claims.find(Boolean)?.delivery).toMatchObject({status:'pending',attempts:2,lastAttemptAt:when,retryAt:null});
      await jobs.finish(running,'delivery_unconfirmed',when);
      expect(await store.claimRetry(reservation.id,2,when)).toBeNull();
      await store.finish(reservation.id,'accepted');
      await store.receipts(a.session,input.installationId,[{deliveryId:reservation.id,receivedAt:+when+1000,display:'posted'}],when);
      expect(await store.deliveries(a.session,input.installationId,when)).toEqual([expect.objectContaining({attempts:2,status:'accepted',display:'posted'})]);
    } finally {await getDatabase().delete(backgroundJobs).where(eq(backgroundJobs.scheduleKey,key));}
  });
  it('cancels queued retry on token rotation and never authorizes cancelled/foreign sources',async()=>{
    const a=await account(),b=await account(),store=new DatabaseDeviceStore(),now=new Date();
    const input=deviceInput();await store.register(a.session,input,now);
    const device=(await store.owned(a.session,input.installationId,now))!;
    const [source]=await getDatabase().insert(backgroundJobs).values({userId:a.session.userId,kind:'reminder',status:'running',scheduledAt:now,nextAttemptAt:now,maxAttempts:1}).returning();
    const [foreign]=await getDatabase().insert(backgroundJobs).values({userId:b.session.userId,kind:'reminder',status:'running',scheduledAt:now,nextAttemptAt:now,maxAttempts:1}).returning();
    const r=(await store.reserve(device,'reminder',source.id,now))!, f=(await store.reserve(device,'reminder',foreign.id,now))!;
    const due=new Date(+now+60000),schedule={at:due,deadline:new Date(+now+86400000),attempt:2};
    try {
      await store.finish(r.id,'unavailable',schedule);
      await store.finish(f.id,'unavailable',schedule);
      expect((await getDatabase().select().from(notificationDeliveries).where(eq(notificationDeliveries.id,f.id)))[0].retryAt).toBeNull();
      await store.register(a.session,{...input,tokenHash:tokenHash(randomUUID())},now);
      expect(await store.claimRetry(r.id,2,due)).toBeNull();
      expect((await getDatabase().select().from(notificationDeliveries).where(eq(notificationDeliveries.id,r.id)))[0].retryAt).toBeNull();
    } finally {await getDatabase().delete(backgroundJobs).where(eq(backgroundJobs.scheduleKey,retryKey(r.id,2)));}
  });
  it('excludes and cleans stale devices or expired refresh families', async () => {
    const a = await account(), b = await account(), store = new DatabaseDeviceStore(), now = new Date();
    const first = deviceInput(), second = deviceInput();
    await store.register(a.session, first, now);
    await store.register(b.session, second, now);
    await getDatabase().update(notificationDevices).set({ updatedAt: new Date(now.getTime() - 31*86400000) }).where(eq(notificationDevices.installationId, first.installationId));
    await getDatabase().update(refreshTokens).set({ expiresAt: new Date(now.getTime() - 10000) }).where(eq(refreshTokens.familyId, b.session.familyId));
    expect(await store.active(a.session.userId, now)).toHaveLength(0);
    expect(await store.active(b.session.userId, now)).toHaveLength(0);
    await cleanupNotificationDevices(getDatabase(), now);
    expect(await getDatabase().select().from(notificationDevices).where(inArray(notificationDevices.installationId, [first.installationId, second.installationId]))).toHaveLength(0);
  });
});
