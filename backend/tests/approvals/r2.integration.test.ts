import { randomUUID } from 'node:crypto';
import { eq, inArray } from 'drizzle-orm';
import request from 'supertest';
import { afterAll, afterEach, describe, expect, it, vi } from 'vitest';
import { createApp } from '../../src/app';
import { ChatService } from '../../src/services/chat.service';
import { closeDatabase, getDatabase } from '../../src/db/client';
import { backgroundJobs, users, refreshTokens } from '../../src/db/schema';
import { signAccessToken } from '../../src/utils/jwt';
import { createConversation } from '../../src/repositories/conversation.repository';

const ids: string[] = [];
async function account() {
  const userId = randomUUID(), familyId = randomUUID(); ids.push(userId);
  await getDatabase().insert(users).values({ id: userId, email: userId + '@example.org', passwordHash: 'test' });
  await getDatabase().insert(refreshTokens).values({ userId, familyId, tokenHash: randomUUID(), expiresAt: new Date(Date.now() + 3600000) });
  return { userId, auth: 'Bearer ' + signAccessToken(userId, familyId), conversationId: (await createConversation(getDatabase(), userId)).id };
}
describe('R2 briefing action and standalone reminder authorization', () => {
  afterEach(async () => { if (ids.length) await getDatabase().delete(users).where(inArray(users.id, ids.splice(0))); });
  afterAll(closeDatabase);
  it('asks for time, proposes only exact local action, refuses stale/cross-owner/legacy approval and creates no push job', async () => {
    const a = await account(), b = await account();
    const provider = vi.fn(() => { throw Error('Scoped briefing action must not load an AI provider'); });
    const app = createApp(new ChatService(provider));
    const chat = (message: string, allowActions = true, useMemory = false) => request(app).post('/api/chat').set('Authorization', a.auth).send({
      conversationId:a.conversationId, requestId:randomUUID(), message, useMemory, allowActions, deviceTimezone:'Asia/Kolkata', briefingActionOnly:true
    });
    expect((await chat('Remind me to prepare interview', false)).status).toBe(400);
    expect((await chat('Remind me to prepare interview', true, true)).status).toBe(400);
    expect((await chat('Save tea preference')).body.message.content).toContain('Nothing was scheduled');
    expect((await chat('Remind me to prepare interview')).body.message.content).toContain('When should');
    const response = await chat('In 30 minutes');
    expect(response.status).toBe(200);
    expect(response.body.message.content).toContain('No alarm was scheduled');
    const list = await request(app).get('/api/approvals').set('Authorization', a.auth);
    const [row] = list.body.items;
    expect(list.body.items).toHaveLength(1);
    expect(row).toMatchObject({status:'pending', runId:response.body.run.id, payload:{kind:'schedule_reminder', deviceAlarm:{title:'prepare interview'}}});
    expect(await getDatabase().select().from(backgroundJobs).where(eq(backgroundJobs.userId,a.userId))).toEqual([]);
    const url = '/api/approvals/' + row.id + '/approve';
    const body = {fingerprint:row.fingerprint, consent:true, deviceAlarmConsent:true};
    expect((await request(app).post(url).set('Authorization',b.auth).send(body)).status).toBe(404);
    expect((await request(app).post(url).set('Authorization',a.auth).send({fingerprint:row.fingerprint,consent:true})).status).toBe(409);
    expect((await request(app).post(url).set('Authorization',a.auth).send({...body,fingerprint:'0'.repeat(64)})).status).toBe(409);
    const result = await request(app).post(url).set('Authorization',a.auth).send(body);
    expect(result.body).toMatchObject({status:'executed',resultId:row.id,payload:null});
    expect((await request(app).post(url).set('Authorization',a.auth).send(body)).body.resultId).toBe(row.id);
    expect(await getDatabase().select().from(backgroundJobs).where(eq(backgroundJobs.userId,a.userId))).toEqual([]);
    expect(provider).not.toHaveBeenCalled();
  });
  it('combines general AI and deterministic alarm proposals without exposing action tools to the model', async () => {
    const a = await account();
    const generate = vi.fn().mockResolvedValue({content:'A general answer.',toolCalls:[]});
    const app = createApp(new ChatService(() => ({generate})));
    const chat = (message: string, allowActions=true, useMemory=false) => request(app).post('/api/chat').set('Authorization',a.auth).send({
      conversationId:a.conversationId,requestId:randomUUID(),message,allowActions,useMemory,deviceTimezone:'Asia/Kolkata',briefingUnified:true
    });
    expect((await chat('What is the Taj Mahal?')).body.message.content).toBe('A general answer.');
    expect(generate).toHaveBeenCalledOnce();
    expect(JSON.stringify(generate.mock.calls[0])).not.toContain('memory_store');
    expect(JSON.stringify(generate.mock.calls[0])).not.toContain('schedule_reminder');
    expect((await chat('Set an alarm in 30 minutes',false)).body.message.content).toContain('Enable action');
    const action = await chat('Set an alarm in 30 minutes');
    expect(action.status).toBe(200);
    expect(action.body.message.content).toContain('No alarm was scheduled');
    expect(generate).toHaveBeenCalledOnce();
    const list = await request(app).get('/api/approvals').set('Authorization',a.auth);
    expect(list.body.items).toHaveLength(1);
    expect(list.body.items[0]).toMatchObject({status:'pending',runId:action.body.run.id});
    const other = await chat('Summarise my emails');
    expect(other.body.message.content).toContain('Nothing was scheduled');
    expect(generate).toHaveBeenCalledOnce();
  });

});
