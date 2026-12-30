import express from 'express';
import request from 'supertest';
import { createLockedVoiceRouter } from '../../src/routes/locked-voice.routes';
import { errorHandler } from '../../src/middleware/error.middleware';
import { describe, expect, it, vi } from 'vitest';
import { LockedVoiceService, requiresUnlock, validVoiceLease } from '../../src/voice/locked-voice';
import { verifyAccessToken } from '../../src/utils/jwt';
import type { AIRequest, AIResponse } from '../../src/ai/types';

const fixture = () => {
  let now = 1000;
  const generate = vi.fn<(r: AIRequest) => Promise<AIResponse>>().mockResolvedValue({ content: 'The answer.', toolCalls: [] });
  const active = vi.fn().mockResolvedValue(true);
  const service = new LockedVoiceService(() => ({ generate }), active, () => now);
  const { token } = service.issue('owner', 'family');
  return { service, generate, active, token, advance: (ms: number) => { now += ms; } };
};
describe('public voice capability', () => {
  it('enforces the dedicated HTTP route, refuses anonymous issuance and supports revocation', async () => {
    const f = fixture();
    const app = express();
    app.use(express.json());
    app.use('/api/locked-voice', createLockedVoiceRouter(f.service));
    app.use(errorHandler);
    const base = '/api/locked-voice';
    expect((await request(app).post(base + '/lease').send({ consent: true })).status).toBe(401);
    expect((await request(app).post(base + '/answer').send({ question: 'Hello' })).status).toBe(401);
    const header = 'Bearer ' + f.token;
    expect((await request(app).post(base + '/lease').set('Authorization', header).send({ consent: true })).status).toBe(401);
    expect((await request(app).post(base + '/answer').set('Authorization', header).send({ question: 'x'.repeat(351) })).status).toBe(400);
    const res = await request(app).post(base + '/answer').set('Authorization', header).send({ question: 'Hello' });
    expect(res.status).toBe(200);
    expect(res.headers['cache-control']).toBe('no-store');
    expect(res.body).toEqual({ reply: 'The answer.' });
    expect((await request(app).delete(base + '/lease').set('Authorization', header)).status).toBe(204);
    expect((await request(app).post(base + '/answer').set('Authorization', header).send({ question: 'Hello' })).status).toBe(401);
  });
  it('uses an opaque credential that the main API cannot accept and sends no tools or account context', async () => {
    const f = fixture();
    expect(f.token).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(() => verifyAccessToken(f.token)).toThrow();
    expect(await f.service.answer(f.token, 'What is the Taj Mahal?')).toBe('The answer.');
    expect(f.active).toHaveBeenCalledWith('owner', 'family');
    expect(f.generate.mock.calls[0]![0].tools).toEqual([]);
    expect(JSON.stringify(f.generate.mock.calls[0]![0].messages)).not.toContain('owner');
    await f.service.answer(f.token, 'Who built it?');
    expect(f.generate.mock.calls[1]![0].messages.map(m => m.role)).toEqual(['system', 'user', 'assistant', 'user']);
    f.service.revoke(f.token);
    await expect(f.service.answer(f.token, 'Again?')).rejects.toMatchObject({ status: 401 });
  });
  it('does not send recognized account requests to the model', async () => {
    const f = fixture();
    for (const text of ['Call Maa', 'Can you call Maa', 'Summarise Gmail', 'What is on my calendar?', 'Set alarm for seven']) {
      expect(requiresUnlock(text)).toBe(true);
      expect(await f.service.answer(f.token, text)).toContain('unlock');
    }
    expect(f.generate).not.toHaveBeenCalled();
    expect(requiresUnlock('What is the Taj Mahal?')).toBe(false);
    f.service.revoke(f.token);
  });
  it('rejects after expiry, replacement or account logout', async () => {
    const f = fixture();
    f.advance(900001);
    await expect(f.service.answer(f.token, 'Hello')).rejects.toMatchObject({ status: 401 });
    const next = f.service.issue('owner', 'family').token;
    const replacement = f.service.issue('owner', 'family').token;
    await expect(f.service.answer(next, 'Hello')).rejects.toMatchObject({ status: 401 });
    f.active.mockResolvedValue(false);
    await expect(f.service.answer(replacement, 'Hello')).rejects.toMatchObject({ status: 401 });
    expect(f.generate).not.toHaveBeenCalled();
  });
  it('enforces turn limits and never executes provider tool calls', async () => {
    const f = fixture();
    f.generate.mockResolvedValue({ content: 'done', toolCalls: [{ id: '1', name: 'call', arguments: '{}' }] });
    for (let i = 0; i < 12; i++) expect(await f.service.answer(f.token, 'Hello')).toContain('unlock');
    await expect(f.service.answer(f.token, 'Hello')).rejects.toMatchObject({ status: 429 });
    f.service.revoke(f.token);
  });
  it('allows only explicitly selected duration and power combinations', () => {
    for (const [minutes, chargingOnly] of [[15, false], [30, false], [60, false], [120, false], [240, false], [480, false], [60, true], [240, true], [480, true]] as const)
      expect(validVoiceLease({ autoRearm: true, minutes, chargingOnly })).toBe(true);
    expect(validVoiceLease({ autoRearm: true, minutes: 481, chargingOnly: false })).toBe(false);
    expect(validVoiceLease({ autoRearm: false, minutes: 60, chargingOnly: true })).toBe(false);
    expect(validVoiceLease({ autoRearm: true, minutes: 0, chargingOnly: true })).toBe(false);
  });
  it('does not send natural historical inbox questions to the public model', async () => {
    const f=fixture();
    for (const question of ['What emails did I receive from recruiter@example.org yesterday?', 'Search emails from recruiter@example.org', 'Show me Calendar events between 2026-12-01 and 2026-12-10']) {
      expect(await f.service.answer(f.token,question)).toContain('unlock Buddy');
    }
    expect(f.generate).not.toHaveBeenCalled();
  });
  it('clears conversation context on rearm without extending time or total quota', async () => {
    const f = fixture();
    const { token, expiresInSeconds } = f.service.issue('owner', 'family', { autoRearm: true, minutes: 30, chargingOnly: false });
    expect(expiresInSeconds).toBe(1800);
    await f.service.answer(token, 'First conversation');
    await f.service.answer(token, 'Follow up');
    expect(f.generate.mock.calls[1]![0].messages).toHaveLength(4);
    await f.service.resetConversation(token);
    await f.service.answer(token, 'New conversation');
    expect(f.generate.mock.calls[2]![0].messages).toHaveLength(2);
    for (let i = 3; i < 60; i++) {
      await f.service.resetConversation(token);
      await f.service.answer(token, 'Question');
    }
    await expect(f.service.resetConversation(token)).rejects.toMatchObject({ status: 429 });
    await expect(f.service.answer(token, 'Question')).rejects.toMatchObject({ status: 429 });
    f.service.revoke(token);
  });
  it('resumes bounded public conversation after calls without extending the conversation quota', async () => {
    const f=fixture();
    const {token}=f.service.issue('owner','family',{autoRearm:true,minutes:30,chargingOnly:false});
    const app=express(); app.use(express.json()); app.use('/voice',createLockedVoiceRouter(f.service));app.use(errorHandler);
    await f.service.answer(token,'Explain a binary tree');
    expect((await request(app).post('/voice/conversation/resume-after-call').set('Authorization','Bearer '+token)).status).toBe(204);
    await f.service.answer(token,'What is the height?');
    expect(f.generate.mock.calls[1]![0].messages).toHaveLength(4);
    expect(f.generate.mock.calls[1]![0].messages[1]?.content).toBe('Explain a binary tree');
    for(let i=2;i<12;i++) await f.service.answer(token,'General question');
    await expect(f.service.resetConversation(token,true)).rejects.toMatchObject({status:429});
    await f.service.resetConversation(token);
    await f.service.answer(token,'New conversation');
    expect(f.generate.mock.calls.at(-1)?.[0].messages).toHaveLength(2);
    f.active.mockResolvedValue(false);
    await expect(f.service.resetConversation(token,true)).rejects.toMatchObject({status:401});
  });
  it('reset requires an active persistent lease and is refused while busy or expired', async () => {
    const f = fixture();
    await expect(f.service.resetConversation(f.token)).rejects.toMatchObject({ status: 401 });
    const { token } = f.service.issue('owner', 'family', { autoRearm: true, minutes: 15, chargingOnly: false });
    let resolve!: (r: AIResponse) => void;
    f.generate.mockReturnValue(new Promise(r => { resolve = r; }));
    const answering = f.service.answer(token, 'Question');
    await vi.waitFor(() => expect(f.generate).toHaveBeenCalledOnce());
    await expect(f.service.resetConversation(token)).rejects.toMatchObject({ status: 429 });
    resolve({ content: 'Answer', toolCalls: [] });
    await answering;
    f.advance(899999);
    await f.service.resetConversation(token);
    f.advance(2);
    await expect(f.service.resetConversation(token)).rejects.toMatchObject({ status: 401 });
    const second = f.service.issue('owner', 'family', { autoRearm: true, minutes: 15, chargingOnly: false }).token;
    f.active.mockResolvedValue(false);
    await expect(f.service.resetConversation(second)).rejects.toMatchObject({ status: 401 });
  });
  it('bounds silent activations even when no question is sent', async () => {
    const f = fixture();
    const { token } = f.service.issue('owner', 'family', { autoRearm: true, minutes: 240, chargingOnly: true });
    for (let i = 0; i < 120; i++) await f.service.resetConversation(token);
    await expect(f.service.resetConversation(token)).rejects.toMatchObject({ status: 429 });
    expect(f.generate).not.toHaveBeenCalled();
    f.service.revoke(token);
  });
  it('expires an eight-hour lease without extending it during reset', async () => {
    const f = fixture();
    const {token,expiresInSeconds}=f.service.issue('owner','family',{autoRearm:true,minutes:480,chargingOnly:true});
    expect(expiresInSeconds).toBe(28800);
    f.advance(28799999);
    await f.service.resetConversation(token);
    f.advance(2);
    await expect(f.service.answer(token,'Question')).rejects.toMatchObject({status:401});
  });
  it('enforces conversation turn limit separately from persistent quota', async () => {
    const f = fixture();
    const { token } = f.service.issue('owner', 'family', { autoRearm: true, minutes: 15, chargingOnly: false });
    for (let i = 0; i < 12; i++) await f.service.answer(token, 'Question');
    await expect(f.service.answer(token, 'Question')).rejects.toMatchObject({ status: 429 });
    const app = express();
    app.use(express.json());
    app.use('/api/locked-voice', createLockedVoiceRouter(f.service));
    app.use(errorHandler);
    expect((await request(app).post('/api/locked-voice/conversation/end')).status).toBe(401);
    expect((await request(app).post('/api/locked-voice/conversation/end').set('Authorization', 'Bearer ' + token)).status).toBe(204);
    expect(await f.service.answer(token, 'Question')).toBe('The answer.');
    f.service.revoke(token);
  });
  it('rejects overlapping questions, and revoking aborts/discards the in-flight response', async () => {
    const f = fixture();
    let resolve!: (r: AIResponse) => void;
    f.generate.mockReturnValue(new Promise(r => { resolve = r; }));
    const request = f.service.answer(f.token, 'Hello');
    await vi.waitFor(() => expect(f.generate).toHaveBeenCalledOnce());
    await expect(f.service.answer(f.token, 'Again?')).rejects.toMatchObject({ status: 429 });
    f.service.revoke(f.token);
    expect(f.generate.mock.calls[0]![0].signal.aborted).toBe(true);
    const rejected = expect(request).rejects.toMatchObject({ status: 401 });
    resolve({ content: 'Late reply', toolCalls: [] });
    await rejected;
  });
});
