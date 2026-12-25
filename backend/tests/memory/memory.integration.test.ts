import { randomUUID } from 'node:crypto';
import { inArray } from 'drizzle-orm';
import request from 'supertest';
import { afterAll, afterEach, describe, expect, it, vi } from 'vitest';
import { createApp } from '../../src/app';
import { ChatService } from '../../src/services/chat.service';
import type { AIProvider } from '../../src/ai/types';
import { closeDatabase, getDatabase } from '../../src/db/client';
import { memories, users, refreshTokens } from '../../src/db/schema';
import { signAccessToken } from '../../src/utils/jwt';
import { MemoryRepository, MAX_MEMORIES } from '../../src/memory/repository';
const ids: string[] = [];
const repo = new MemoryRepository();
const setup = () => {
  const generate = vi.fn<AIProvider['generate']>().mockResolvedValue({ content: 'generic response', toolCalls: [] });
  return { app: createApp(new ChatService(() => ({ generate }))), generate };
};
async function account() {
  const userId = randomUUID(); ids.push(userId);
  await getDatabase().insert(users).values({ id: userId, email: userId + '@example.org', passwordHash: 'test' });
  const familyId = randomUUID();
  await getDatabase().insert(refreshTokens).values({ userId, familyId, tokenHash: randomUUID(), expiresAt: new Date(Date.now() + 3600000) });
  return { userId, auth: 'Bearer ' + signAccessToken(userId, familyId) };
}
describe('M12 persistent memory', () => {
  afterEach(async () => { if (ids.length) await getDatabase().delete(users).where(inArray(users.id, ids.splice(0))); });
  afterAll(closeDatabase);
  it('persists, searches, updates and removes only owner records, no automatic storage', async () => {
    const { app } = setup(), a = await account(), b = await account();
    const input = { title: 'Tea', content: 'Assam', consent: true };
    const created = await request(app).post('/api/memory').set('Authorization', a.auth).send(input);
    expect(created.status).toBe(201);
    const path = '/api/memory/' + created.body.id;
    expect((await request(app).get(path).set('Authorization', b.auth)).status).toBe(404);
    expect((await request(app).put(path).set('Authorization', b.auth).send(input)).status).toBe(404);
    expect((await request(app).delete(path).set('Authorization', b.auth)).status).toBe(404);
    expect((await request(app).post('/api/memory/search').set('Authorization', b.auth).send({ query: 'Tea' })).body.items).toEqual([]);
    expect((await request(app).post('/api/memory/search').set('Authorization', a.auth).send({ query: 'Tea' })).body.items).toHaveLength(1);
    expect((await request(app).put(path).set('Authorization', a.auth).send({ ...input, content: 'Darjeeling' })).body.content).toBe('Darjeeling');
    expect((await request(app).delete('/api/memory').set('Authorization', b.auth)).status).toBe(204);
    expect((await request(app).get(path).set('Authorization', a.auth)).status).toBe(200);
    expect((await request(app).delete(path).set('Authorization', a.auth)).status).toBe(204);
    expect((await request(app).get(path).set('Authorization', a.auth)).status).toBe(404);
  });
  it('strictly bounds user capacity under concurrent creates and deduplicates exact retries', async () => {
    const { userId } = await account();
    await getDatabase().insert(memories).values(Array.from({ length: MAX_MEMORIES - 1 }, (_, i) => ({ userId, title: 'item ' + i, content: 'value' })));
    const input = { title: 'Final', content: 'value' };
    const pair = await Promise.all([repo.create(userId, input), repo.create(userId, input)]);
    expect(pair[0].id).toBe(pair[1].id);
    expect(await repo.list(userId)).toHaveLength(MAX_MEMORIES);
    await expect(repo.create(userId, { title: 'Over limit', content: 'value' })).rejects.toMatchObject({ status: 409 });
    await repo.clear(userId); expect(await repo.list(userId)).toEqual([]);
  });
  it('recalls only relevant owner data when explicitly enabled; idempotent replay never re-discloses; deletion stops future recall', async () => {
    const { app, generate } = setup(), a = await account(), b = await account();
    const own = await repo.create(a.userId, { title: 'Tea', content: 'OWNER_ASSAM' });
    await repo.create(a.userId, { title: 'Music', content: 'IRRELEVANT_CHESS' });
    await repo.create(b.userId, { title: 'Tea', content: 'OTHER_PERSON' });
    const conversation = (await request(app).post('/api/conversations').set('Authorization', a.auth).send({ title: 'Memory test' })).body.id;
    const chat = (useMemory: boolean, requestId = randomUUID()) => request(app).post('/api/chat').set('Authorization', a.auth).send({ conversationId: conversation, requestId, message: 'Tea preference?', useMemory });
    expect((await chat(false)).status).toBe(200);
    expect(JSON.stringify(generate.mock.calls[0][0].messages)).not.toContain('OWNER_ASSAM');
    const id = randomUUID();
    expect((await chat(true, id)).body.run.useMemory).toBe(true);
    const recalled = JSON.stringify(generate.mock.calls[1][0].messages);
    expect(recalled).toContain('OWNER_ASSAM'); expect(recalled).not.toContain('OTHER_PERSON'); expect(recalled).not.toContain('IRRELEVANT_CHESS');
    expect((await chat(true, id)).body.replayed).toBe(true);
    expect((await chat(false, id)).status).toBe(409);
    expect(generate).toHaveBeenCalledTimes(2);
    await repo.remove(a.userId, own.id);
    expect((await chat(true)).status).toBe(200);
    expect(JSON.stringify(generate.mock.calls[2][0].messages)).not.toContain('OWNER_ASSAM');
    expect(await repo.list(a.userId)).toHaveLength(1);
  });
});
