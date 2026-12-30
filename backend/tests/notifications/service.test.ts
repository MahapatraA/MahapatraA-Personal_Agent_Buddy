import jwt from 'jsonwebtoken';
import { getJwtSecret } from '../../src/utils/jwt';
import { generateKeyPairSync, randomUUID } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import request from 'supertest';
import { createApp } from '../../src/app';
import { signAccessToken, verifyAccessToken } from '../../src/utils/jwt';
import { fcmConfig, openToken, sealToken, tokenHash, type FcmConfig } from '../../src/integrations/notifications/config';
import { FcmClient } from '../../src/integrations/notifications/fcm';
import { NotificationService } from '../../src/integrations/notifications/service';
import type { DeviceRecord, DeviceStore } from '../../src/integrations/notifications/repository';

const cfg: FcmConfig = { projectId: 'buddy-test', clientEmail: 'test@example.org', privateKey: 'mock', tokenKey: Buffer.alloc(32, 9) };
const session = { userId: randomUUID(), familyId: randomUUID() }, id = randomUUID(), token = 'mock-token:not-a-real-fcm-token';
const json = (value: unknown, status = 200) => new Response(JSON.stringify(value), { status });

function fixture() {
  let device: DeviceRecord | null = null;
  const store: DeviceStore = {
    register: vi.fn(async (actor, input, now) => { device = { ...actor, ...input, tracked: input.tracked ?? false, updatedAt: now }; }),
    owned: vi.fn(async (actor, install) => device && actor.userId === device.userId && actor.familyId === device.familyId && install === device.installationId ? device : null),
    remove: vi.fn(async () => { device = null; }),
    active: vi.fn(async userId => device && device.userId === userId ? [device] : []),
    prune: vi.fn(async () => { device = null; }),
    reserve: vi.fn(async () => ({ id: randomUUID(), fresh: true, status: 'pending' as const })),
    finish: vi.fn(async () => undefined),
    claimRetry: vi.fn(async () => null), retrySource: vi.fn(async () => null),
    receipts: vi.fn(async () => undefined),
    deliveries: vi.fn(async () => [])
  };
  const send = vi.fn< FcmClient['send']>().mockResolvedValue('accepted');
  const service = new NotificationService(store, () => cfg, () => ({ send }));
  return { service, store, send, record: () => device };
}
describe('FCM notifications', () => {
  it('requires explicit enablement and valid service account key plus encryption key', () => {
    expect(fcmConfig({ FCM_PROJECT_ID: 'buddy-test' })).toBeNull();
    const { privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048, privateKeyEncoding: { type: 'pkcs8', format: 'pem' }, publicKeyEncoding: { type: 'spki', format: 'pem' } });
    const env = { FCM_ENABLED: 'true', FCM_PROJECT_ID: cfg.projectId, FCM_CLIENT_EMAIL: cfg.clientEmail, FCM_PRIVATE_KEY: privateKey.replace(/\n/g, '\\n'), FCM_TOKEN_KEY: 'a'.repeat(64) };
    expect(fcmConfig(env)?.projectId).toBe(cfg.projectId);
    expect(() => fcmConfig({ ...env, FCM_TOKEN_KEY: 'bad' })).toThrow();
    expect(() => fcmConfig({ ...env, FCM_PRIVATE_KEY: 'bad' })).toThrow();
    expect(() => fcmConfig({ ...env, FCM_PROJECT_ID: '../other' })).toThrow();
  });
  it('authenticates encrypted tokens to an installation/session and uses a unique nonce', () => {
    const encrypted = sealToken(token, cfg.tokenKey, 'binding');
    expect(encrypted).not.toContain(token);
    expect(encrypted).not.toBe(sealToken(token, cfg.tokenKey, 'binding'));
    expect(openToken(encrypted, cfg.tokenKey, 'binding')).toBe(token);
    expect(() => openToken(encrypted, cfg.tokenKey, 'other')).toThrow();
  });
  it('uses fixed FCM http v1 endpoint, OAuth bearer, and generic notification payload', async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(json({ name: 'projects/buddy-test/messages/test' }));
    const client = new FcmClient(cfg, async () => 'access', fetcher);
    expect(await client.send(token, 'test')).toBe('accepted');
    const [url, init] = fetcher.mock.calls[0];
    expect(url).toBe('https://fcm.googleapis.com/v1/projects/buddy-test/messages:send');
    expect(init?.headers).toMatchObject({ Authorization: 'Bearer access' });
    expect(JSON.parse(String(init?.body)).message).toMatchObject({ token, notification: { title: 'Buddy', body: 'Test notification. Your device is connected.' } });
    expect(JSON.parse(String(init?.body)).message).not.toHaveProperty('data');
  });
  it('sends a fixed voice invitation without briefing contents or account identifiers', async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(json({name:'projects/buddy-test/messages/test'}));
    const client = new FcmClient(cfg,async ()=>'access',fetcher);
    expect(await client.send(token,'briefing_voice')).toBe('accepted');
    const {message} = JSON.parse(String(fetcher.mock.calls[0][1]?.body));
    expect(message.data).toEqual({kind:'briefing_voice'});
    expect(message.notification).toEqual({title:'Buddy briefing ready',body:'Open Buddy to answer and listen to your briefing.'});
    expect(message.android.ttl).toBe('300s');
    expect(message.android.priority).toBe('HIGH');
    expect(message.android.notification.channel_id).toBe('buddy_briefings');
    expect(JSON.stringify(message)).not.toContain(session.userId);
  });
  it('uses the scheduled briefing channel and bounds transport lifetime by the deadline', async () => {
    const fetcher = vi.fn<typeof fetch>().mockImplementation(async () => json({ name: 'accepted' }));
    const client = new FcmClient(cfg, async () => 'access', fetcher);
    const deadline = new Date(Date.now() + 60000);
    expect(await client.send(token, 'briefing', undefined, deadline)).toBe('accepted');
    const { message } = JSON.parse(String(fetcher.mock.calls[0][1]?.body));
    expect(message.data).toEqual({ kind: 'briefing' });
    expect(message.android.notification.channel_id).toBe('buddy_briefings');
    expect(Number.parseInt(message.android.ttl)).toBeLessThanOrEqual(60);
    expect(Number(message.apns.headers['apns-expiration'])).toBeLessThanOrEqual(Math.floor(deadline.getTime()/1000));
    expect(await client.send(token, 'reminder', undefined, new Date(Date.now()-1000))).toBe('failed');
    expect(fetcher).toHaveBeenCalledOnce();
  });
  it('isolates one device failure and does not request devices after a deadline', async () => {
    const f = fixture();
    await f.service.register(session, id, { platform: 'android', token });
    vi.mocked(f.store.active).mockResolvedValue([f.record()!, f.record()!]);
    f.send.mockRejectedValueOnce(Error('transport')).mockResolvedValueOnce('accepted');
    expect(await f.service.sendUpdate(session.userId, 'reminder', new Date(Date.now()+30000))).toEqual({ attempted: 2, accepted: 1 });
    expect(await f.service.sendUpdate(session.userId, 'reminder', new Date(Date.now()-1000))).toEqual({ attempted: 0, accepted: 0 });
    expect(f.store.active).toHaveBeenCalledOnce();
  });
  it('prunes only exact FCM UNREGISTERED errors, not unrelated bad requests or auth failures', async () => {
    const fetcher = vi.fn<typeof fetch>();
    const client = new FcmClient(cfg, async () => 'access', fetcher);
    fetcher.mockResolvedValueOnce(json({ error: { details: [{ '@type': 'type.googleapis.com/google.firebase.fcm.v1.FcmError', errorCode: 'UNREGISTERED' }] } }, 404));
    expect(await client.send(token, 'update')).toBe('unregistered');
    fetcher.mockResolvedValueOnce(json({ error: { details: [{ '@type': 'type.googleapis.com/google.firebase.fcm.v1.FcmError', errorCode: 'INVALID_ARGUMENT' }] } }, 400));
    expect(await client.send(token, 'update')).toBe('failed');
    fetcher.mockResolvedValueOnce(json({ error: { message: 'private details' } }, 401));
    expect(await client.send(token, 'update')).toBe('authorization_failed');
  });
  it('correlates only valid test UUIDs and classifies Firebase failures safely', async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(json({ name: 'projects/buddy-test/messages/test' }));
    const client = new FcmClient(cfg, async () => 'access', fetcher);
    const testId = randomUUID();
    expect(await client.send(token, 'test', testId)).toBe('accepted');
    expect(JSON.parse(String(fetcher.mock.calls[0][1]?.body)).message.data).toEqual({ kind: 'test', testId });
    fetcher.mockResolvedValueOnce(json({ error: { details: [{ '@type': 'type.googleapis.com/google.firebase.fcm.v1.FcmError', errorCode: 'SENDER_ID_MISMATCH' }] } }, 403));
    expect(await client.send(token, 'test', testId)).toBe('sender_mismatch');
    fetcher.mockResolvedValueOnce(json({}, 429));
    expect(await client.send(token, 'test')).toBe('quota');
    fetcher.mockResolvedValueOnce(json({}, 503));
    expect(await client.send(token, 'test')).toBe('unavailable');
  });
  it('encrypts registrations and restricts test/updates to authorized devices', async () => {
    const f = fixture();
    await f.service.register(session, id, { platform: 'android', token });
    expect(f.record()?.tokenHash).toBe(tokenHash(token));
    expect(f.record()?.tokenCiphertext).not.toContain(token);
    await expect(f.service.test({ ...session, familyId: randomUUID() }, id)).rejects.toThrow('No active');
    expect(await f.service.sendUpdate(randomUUID())).toEqual({ attempted: 0, accepted: 0 });
    expect(await f.service.test(session, id)).toEqual({ accepted: true });
    expect(f.send).toHaveBeenCalledWith(token, 'test');
    expect(await f.service.sendUpdate(session.userId)).toEqual({ attempted: 1, accepted: 1 });
    expect(f.send).toHaveBeenLastCalledWith(token, 'update');
  });
  it('reports definitely no delivery when push is disabled, without reading tokens or calling a provider', async () => {
    const f = fixture(), service = new NotificationService(f.store, () => null, () => ({ send: f.send }));
    expect(await service.sendUpdate(session.userId)).toEqual({ attempted: 0, accepted: 0 });
    expect(f.store.active).not.toHaveBeenCalled();
    expect(f.send).not.toHaveBeenCalled();
    await expect(service.test(session, id)).rejects.toThrow('not configured');
  });
  it('persists a provider rejection through the reservation without inline retry or changed identity',async()=>{
    const f=fixture();await f.service.register(session,id,{platform:'android',token,tracked:true});
    const deadline=new Date(Date.now()+300000),requestId=randomUUID();
    f.send.mockImplementation(async(_token,_kind,_test,_expiry,tracked,deferred)=>{
      expect(tracked?.id).toBeTruthy();
      expect(await deferred?.current()).toBe(true);
      deferred?.rejected({reason:'quota',delayMs:60000});
      return 'quota';
    });
    expect(await f.service.sendUpdate(session.userId,'reminder',deadline,requestId)).toEqual({attempted:1,accepted:0});
    expect(f.store.reserve).toHaveBeenCalledWith(expect.anything(),'reminder',requestId,expect.any(Date));
    expect(f.store.finish).toHaveBeenCalledWith(expect.any(String),'quota',{at:expect.any(Date),deadline,attempt:2});
    expect(f.send).toHaveBeenCalledOnce();
  });
  it('removes confirmed invalid tokens only after provider response', async () => {
    const f = fixture(); await f.service.register(session, id, { platform: 'ios', token });
    f.send.mockResolvedValueOnce('failed');
    await expect(f.service.test(session, id)).rejects.toThrow('could not be accepted');
    expect(f.store.prune).not.toHaveBeenCalled();
    f.send.mockResolvedValueOnce('unregistered');
    await expect(f.service.test(session, id)).rejects.toThrow('expired');
    expect(f.store.prune).toHaveBeenCalledOnce();
  });

  it('data-only tracked messages contain no user data, reuse the reservation and retry explicit UNAVAILABLE only', async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValueOnce(new Response(JSON.stringify({ error: { status: 'UNAVAILABLE' } }), { status: 503, headers: { 'Retry-After': '12' } }))
      .mockResolvedValueOnce(json({ name: 'accepted' }));
    const pause = vi.fn(async () => undefined), current = vi.fn(async () => true);
    const client = new FcmClient(cfg, async () => 'access', fetcher, pause);
    const tracked = { binding: 'a'.repeat(64), id: randomUUID(), current };
    expect(await client.send(token, 'reminder', undefined, new Date(Date.now()+60000), tracked)).toBe('accepted');
    expect(pause).toHaveBeenCalledExactlyOnceWith(12000);
    for (const [, init] of fetcher.mock.calls) {
      const { message } = JSON.parse(String(init?.body));
      expect(message).not.toHaveProperty('notification');
      expect(message.data).toMatchObject({ kind: 'reminder', deliveryId: tracked.id, binding: tracked.binding });
      expect(JSON.stringify(message)).not.toContain(session.userId);
    }
  });
  it('does not retry stale authorization, ambiguous transport or an excessive provider backoff', async () => {
    const fetcher = vi.fn<typeof fetch>(), pause = vi.fn(async () => undefined);
    const client = new FcmClient(cfg, async () => 'access', fetcher, pause);
    const current = vi.fn(async () => true);
    const tracked = { id: randomUUID(), binding: 'a'.repeat(64), current };
    fetcher.mockRejectedValueOnce(Error('transport'));
    expect(await client.send(token, 'update', undefined, undefined, tracked)).toBe('failed');
    expect(fetcher).toHaveBeenCalledTimes(1);
    fetcher.mockResolvedValueOnce(new Response(JSON.stringify({ error: { status: 'UNAVAILABLE' } }), { status: 503, headers: { 'Retry-After': '120' } }));
    expect(await client.send(token, 'update', undefined, undefined, tracked)).toBe('unavailable');
    expect(pause).not.toHaveBeenCalled();
    current.mockResolvedValueOnce(true).mockResolvedValueOnce(false);
    fetcher.mockResolvedValueOnce(json({ error: { status: 'UNAVAILABLE' } },503));
    expect(await client.send(token, 'update', undefined, undefined, tracked)).toBe('failed');
    expect(fetcher).toHaveBeenCalledTimes(3);
  });
  it('returns a family/token-bound tracking epoch and never repeats a reserved delivery', async () => {
    const f = fixture(), requestId = randomUUID();
    const a = await f.service.register(session,id,{token,platform:'android',tracked:true});
    expect(a.deliveryBinding).toMatch(/^[a-f0-9]{64}$/);
    expect((await f.service.register(session,id,{token,platform:'android',tracked:true})).deliveryBinding).toBe(a.deliveryBinding);
    expect((await f.service.register(session,id,{token:token+'2',platform:'android',tracked:true})).deliveryBinding).not.toBe(a.deliveryBinding);
    const deliveryId = randomUUID();
    vi.mocked(f.store.reserve).mockResolvedValueOnce({ id:deliveryId, fresh:true, status:'pending' })
      .mockResolvedValueOnce({ id:deliveryId, fresh:false, status:'accepted' });
    await f.service.test(session,id,requestId);
    await f.service.test(session,id,requestId);
    expect(f.send).toHaveBeenCalledTimes(1);
    expect(f.send.mock.calls[0][4]).toMatchObject({ id:deliveryId });
    expect(f.store.finish).toHaveBeenCalledWith(deliveryId,'accepted');
    await f.service.register({...session,familyId:randomUUID()},id,{token,platform:'android',tracked:true});
    await expect(f.service.test(session,id,requestId)).rejects.toThrow('No active');
  });
  it('requires authentication, session claim and explicit opt-in, rejects arbitrary notification content', async () => {
    const f = fixture(), app = createApp(undefined, undefined, undefined, f.service);
    const path = '/api/notifications/devices/' + id;
    const auth = 'Bearer ' + signAccessToken(session.userId, session.familyId);
    expect(verifyAccessToken(auth.slice(7)).sid).toBe(session.familyId);
    expect((await request(app).put(path).send({ token, platform: 'android', consent: true })).status).toBe(401);
    expect((await request(app).put(path).set('Authorization', 'Bearer ' + jwt.sign({ sub: session.userId }, getJwtSecret(), { algorithm: 'HS256', issuer: 'buddy', audience: 'buddy-api', expiresIn: 60 })).send({ token, platform: 'android', consent: true })).status).toBe(401);
    expect((await request(app).put(path).set('Authorization', auth).send({ token, platform: 'android', consent: false })).status).toBe(400);
    const res = await request(app).put(path).set('Authorization', auth).send({ token, platform: 'android', consent: true });
    expect(res.status).toBe(200); expect(res.body).toEqual({ registered: true }); expect(res.headers['cache-control']).toBe('no-store');
    expect((await request(app).post(path + '/test').set('Authorization', auth).send({ body: 'custom' })).status).toBe(400);
    expect((await request(app).post(path + '/test').set('Authorization', auth).send({})).body).toEqual({ accepted: true });
    const testId = randomUUID();
    expect((await request(app).post(path + '/test').set('Authorization', auth).send({ testId })).body).toEqual({ accepted: true, testId });
    expect(f.send).toHaveBeenLastCalledWith(token, 'test', testId);
    const other = { userId: randomUUID(), familyId: randomUUID() };
    const otherAuth = 'Bearer ' + signAccessToken(other.userId, other.familyId);
    await f.service.register(other, id, { token, platform: 'android' });
    expect((await request(app).post(path + '/test').set('Authorization', otherAuth).send({ testId: 'bad' })).status).toBe(400);
    f.send.mockResolvedValueOnce('sender_mismatch');
    const failure = await request(app).post(path + '/test').set('Authorization', otherAuth).send({ testId });
    expect(failure.body.diagnostic).toBe('sender_mismatch');
    expect(failure.body).not.toHaveProperty('token');
    expect(f.store.prune).not.toHaveBeenCalled();
  });
});
