import express from 'express';
import request from 'supertest';
import { randomUUID } from 'node:crypto';
import { createLockedVoiceRouter } from '../../src/routes/locked-voice.routes';
import { errorHandler } from '../../src/middleware/error.middleware';
import { signAccessToken } from '../../src/utils/jwt';
import { describe, expect, it, vi } from 'vitest';
import { LockedVoiceService } from '../../src/voice/locked-voice';
import { parseLockedEvent } from '../../src/voice/locked-tools';
import type { CalendarService } from '../../src/integrations/calendar/service';
import type { WebSearchService } from '../../src/integrations/web-search/service';

const connectionId = '10000000-0000-4000-8000-000000000001';
const initial = Date.parse('2026-12-28T10:00:00Z');
const command = 'Buddy, I have an interview tomorrow at ten am remind me before fifteen minutes';
const zone = 'Asia/Kolkata';
function fixture(calendar = true, web = true, reminders = false, recurringAlarms = false) {
  let now = initial;
  const previewVoice = vi.fn<CalendarService['previewVoice']>().mockImplementation(async (_owner, text, timezone, date) => parseLockedEvent(text, date, timezone, connectionId));
  const createVoice = vi.fn<CalendarService['createVoice']>().mockImplementation(async (_owner, _req, _event, auth) => {
    await auth.check(); auth.signal.throwIfAborted();
    return { id: 'abc123' };
  });
  const webAnswer = vi.fn<WebSearchService['answer']>().mockResolvedValue('Based on public sources, example answer.');
  const generate = vi.fn().mockResolvedValue({ content: 'Ordinary answer.', toolCalls: [] });
  const active = vi.fn().mockResolvedValue(true);
  const service = new LockedVoiceService(() => ({ generate }), active, () => now, { previewVoice, createVoice }, { answer: webAnswer });
  const token = service.issue('owner', 'family', { autoRearm: true, minutes: 30, chargingOnly: false, tools: { calendar, web, reminders, recurringAlarms, timezone: zone } }).token;
  return { service, token, previewVoice, createVoice, webAnswer, generate, active,
    ask: (text: string) => service.answerResult(token, text), advance: (ms: number) => { now += ms; } };
}
describe('locked tool execution', () => {
  it('validates authenticated tool consent and returns structured preview and alarm over the dedicated route', async () => {
    const f = fixture();
    const app = express();
    app.use(express.json()); app.use('/voice', createLockedVoiceRouter(f.service)); app.use(errorHandler);
    const owner = randomUUID(), header = 'Bearer ' + signAccessToken(owner, randomUUID());
    const options = { consent: true, tools: { calendar: true, web: false, timezone: zone } };
    expect((await request(app).post('/voice/lease').send(options)).status).toBe(401);
    expect((await request(app).post('/voice/lease').set('Authorization', header).send({ ...options, consent: false })).status).toBe(400);
    expect((await request(app).post('/voice/lease').set('Authorization', header).send({ ...options, tools: { ...options.tools, email: true } })).status).toBe(400);
    const issued = await request(app).post('/voice/lease').set('Authorization', header).send(options);
    expect(issued.status).toBe(200);
    const capability = 'Bearer ' + issued.body.token;
    const send = (question: string) => request(app).post('/voice/answer').set('Authorization', capability).send({ question });
    expect((await send(command)).body.confirmationRequired).toBe(true);
    expect(f.previewVoice.mock.calls[0]![0]).toBe(owner);
    const confirmed = await send('confirm event');
    expect(confirmed.body.alarm.eventId).toBe('abc123');
    expect(confirmed.headers['cache-control']).toBe('no-store');
    expect((await send('Search the web for cricket')).body.reply).toContain('off');
    expect((await request(app).post('/voice/lease').set('Authorization', capability).send(options)).status).toBe(401);
  });
  it('requires explicit scoped permission and never calls account tools by default', async () => {
    const f = fixture(false, false);
    expect((await f.ask(command)).reply).toContain('unlock');
    expect((await f.ask('confirm event')).reply).toContain('No active');
    expect((await f.ask('Search the web for India cricket')).reply).toContain('off');
    expect(f.previewVoice).not.toHaveBeenCalled();
    expect(f.createVoice).not.toHaveBeenCalled();
    expect(f.webAnswer).not.toHaveBeenCalled();
  });
  it('parses numeric and spoken dates/times, checks reminder and timezone, rejects ambiguity', () => {
    const now = new Date(initial);
    const parsed = parseLockedEvent(command, now, zone, connectionId);
    expect(parsed).toMatchObject({ title: 'interview', start: '2026-12-29T04:30:00.000Z', end: '2026-12-29T05:00:00.000Z', reminderMinutes: 15, timezone: zone });
    expect(parseLockedEvent('Schedule coding test tomorrow at six thirty pm and remind me twenty minutes before', now, zone, connectionId)).toMatchObject({ start: '2026-12-29T13:00:00.000Z', reminderMinutes: 20 });
    expect(parseLockedEvent('Schedule interview on 3 January 2027 at 10 am remind me 15 minutes before', now, zone, connectionId)?.start).toBe('2027-01-03T04:30:00.000Z');
    for (const text of ['schedule interview tomorrow at 10 remind me 15 minutes before','schedule interview at 10 am remind me 15 minutes before',
      'schedule interview yesterday at 10 am remind me 15 minutes before',
      'schedule interview tomorrow at 10 am','schedule interview tomorrow at 10 am invite others remind me 15 minutes before'])
      expect(parseLockedEvent(text, now, zone, connectionId), text).toBeNull();
    expect(parseLockedEvent('schedule interview 2027-03-14 at 2:30 am remind me 15 minutes before', now, 'America/New_York', connectionId)).toBeNull();
  });
  it('reads the exact preview, creates only once on explicit confirmation and returns alarm data', async () => {
    const f = fixture();
    const preview = await f.ask(command);
    expect(preview.confirmationRequired).toBe(true);
    expect(preview.reply).toContain('Asia/Kolkata');
    expect(preview.reply).toContain('09:45');
    expect(f.createVoice).not.toHaveBeenCalled();
    const created = await f.ask('confirm event');
    expect(created).toEqual({ reply: 'Google Calendar event created.', alarm: { eventId: 'abc123', start: Date.parse('2026-12-29T04:30:00Z'), at: Date.parse('2026-12-29T04:15:00Z') } });
    expect(f.createVoice).toHaveBeenCalledOnce();
    expect(f.createVoice.mock.calls[0]![0]).toBe('owner');
    expect(f.generate).not.toHaveBeenCalled();
    expect((await f.ask('confirm event')).reply).toContain('No active');
    expect(f.createVoice).toHaveBeenCalledOnce();
  });
  it('collects missing locked Calendar details locally across utterances and requires the exact preview confirmation', async () => {
    const f = fixture();
    expect((await f.ask('Schedule my interview')).reply).toContain('What date?');
    expect((await f.ask('Tomorrow')).reply).toContain('exact start time');
    expect((await f.ask('Ten am')).reply).toContain('How many minutes');
    expect(f.previewVoice).not.toHaveBeenCalled();
    expect(f.createVoice).not.toHaveBeenCalled();
    expect(f.generate).not.toHaveBeenCalled();
    const preview = await f.ask('Fifteen minutes before');
    expect(preview).toMatchObject({ confirmationRequired: true, reply: expect.stringContaining('09:45') });
    expect(f.previewVoice).toHaveBeenCalledExactlyOnceWith('owner',
      'Schedule a calendar event called interview tomorrow at 10 am remind me 15 minutes before', zone, new Date(initial));
    expect(f.createVoice).not.toHaveBeenCalled();
    expect((await f.ask('confirm event')).alarm).toEqual({ eventId: 'abc123', start: Date.parse('2026-12-29T04:30:00Z'), at: Date.parse('2026-12-29T04:15:00Z') });
    expect(f.createVoice).toHaveBeenCalledOnce();
  });
  it('bounds partial locked drafts by consent, timeout, cancellation, reset and independent session', async () => {
    const disabled = fixture(false);
    expect((await disabled.ask('Schedule interview')).reply).toContain('unlock');
    expect(disabled.previewVoice).not.toHaveBeenCalled();
    for (const interruption of ['cancel event', 'other', 'confirm event', 'expire', 'reset', 'revoke']) {
      const f = fixture();
      await f.ask('Schedule interview tomorrow at 10 am');
      if (interruption === 'expire') f.advance(120_001);
      else if (interruption === 'reset') await f.service.resetConversation(f.token);
      else if (interruption === 'revoke') f.service.revoke(f.token);
      else await f.ask(interruption);
      if (interruption === 'revoke') await expect(f.ask('15 minutes before')).rejects.toMatchObject({ status: 401 });
      else {
        expect((await f.ask('15 minutes before')).confirmationRequired).toBeUndefined();
        expect((await f.ask('confirm event')).reply).toContain('No active');
      }
      expect(f.previewVoice).not.toHaveBeenCalled();
      expect(f.createVoice).not.toHaveBeenCalled();
    }
    const f = fixture();
    await f.ask('Schedule interview tomorrow at 10 am');
    const token = f.service.issue('other', 'family2', { autoRearm: true, minutes: 30, chargingOnly: false, tools: { calendar: true, web: true, timezone: zone } }).token;
    expect((await f.service.answerResult(token, '15 minutes before')).confirmationRequired).toBeUndefined();
    expect(f.previewVoice).not.toHaveBeenCalled();
  });
  it('discards server-side draft and preview after an intervening native-only utterance', async () => {
    const f = fixture();
    const app = express();
    app.use(express.json()); app.use('/voice', createLockedVoiceRouter(f.service)); app.use(errorHandler);
    const send = (question: string, discardDraft?: boolean) => request(app).post('/voice/answer')
      .set('Authorization', 'Bearer ' + f.token).send({ question, ...(discardDraft === undefined ? {} : { discardDraft }) });
    await send('Schedule interview tomorrow at 10 am').expect(200);
    const discarded = await send('15 minutes before', true).expect(200);
    expect(discarded.body.confirmationRequired).toBeUndefined();
    expect(f.previewVoice).not.toHaveBeenCalled();
    expect((await send(command).expect(200)).body.confirmationRequired).toBe(true);
    expect((await send('confirm event', true).expect(200)).body.reply).toContain('No active');
    expect(f.createVoice).not.toHaveBeenCalled();
    // The flag clears old context, but a genuinely new full request still works.
    expect((await send(command, true).expect(200)).body.confirmationRequired).toBe(true);
    expect((await send('confirm event').expect(200)).body.alarm.eventId).toBe('abc123');
  });
  it('invalidates confirmation with cancellation, another question, timeout, rearm or revocation', async () => {
    for (const interruption of ['cancel event', 'yes', 'other', 'expire', 'reset', 'logout']) {
      const f = fixture();
      await f.ask(command);
      if (interruption === 'expire') f.advance(90_001);
      else if (interruption === 'reset') await f.service.resetConversation(f.token);
      else if (interruption === 'logout') f.active.mockResolvedValue(false);
      else await f.ask(interruption);
      if (interruption === 'logout') await expect(f.ask('confirm event')).rejects.toMatchObject({ status: 401 });
      else expect((await f.ask('confirm event')).reply).toContain('No active');
      expect(f.createVoice).not.toHaveBeenCalled();
    }
  });
  it('does not claim an alarm when Google creation fails, bounds attempts, and never retries an uncertain insert', async () => {
    const f = fixture();
    f.createVoice.mockRejectedValue(Error('failure'));
    for (let i = 0; i < 3; i++) {
      await f.ask(command);
      const reply = await f.ask('confirm event');
      expect(reply.reply).toContain('could not be confirmed');
      expect(reply.alarm).toBeUndefined();
    }
    expect((await f.ask(command)).reply).toContain('limit');
    expect(f.createVoice).toHaveBeenCalledTimes(3);
  });
  it('rechecks the parent session and rejects a late confirmed insert response', async () => {
    const f = fixture();
    await f.ask(command);
    f.createVoice.mockImplementationOnce(async (_owner, _req, _event, auth) => {
      f.service.revoke(f.token);
      expect(auth.signal.aborted).toBe(true);
      await auth.check();
      return { id: 'abc123' };
    });
    await expect(f.ask('confirm event')).rejects.toMatchObject({ status: 401 });
  });
  it('sends only public query to the evidence-checked web service, not history or calendar details', async () => {
    const f = fixture();
    await f.ask(command);
    expect((await f.ask('Search the web for India cricket')).reply).toContain('public sources');
    expect(f.webAnswer.mock.calls[0]![0]).toBe('India cricket');
    expect(f.webAnswer.mock.calls[0]![3]).toBe('voice');
    expect(f.generate).not.toHaveBeenCalled();
    expect((await f.ask('Search the web for my address')).reply).toContain('No search');
    expect((await f.ask('confirm event')).reply).toContain('No active');
    expect(f.webAnswer).toHaveBeenCalledOnce();
    expect((await f.ask('Call Maa')).reply).toContain('unlock');
  });
  it('automatically routes current questions only with locked web permission', async () => {
    const off = fixture(false, false);
    for (const text of ['India vs Sri Lanka live score', 'Has Android 17 launched yet?'])
      expect((await off.ask(text)).reply).toContain('Locked web search is off');
    expect(off.webAnswer).not.toHaveBeenCalled();
    expect(off.generate).not.toHaveBeenCalled();
    const f = fixture();
    await f.ask('What is the Taj Mahal?');
    expect((await f.ask('India vs Sri Lanka live score')).reply).toContain('public sources');
    expect(f.webAnswer.mock.calls[0]?.[0]).toBe('India vs Sri Lanka live score');
    expect(f.generate).toHaveBeenCalledOnce();
    f.generate.mockResolvedValueOnce({ content: '{"intent":"web"}', toolCalls: [] });
    expect((await f.ask('Has Android 17 launched yet?')).reply).toContain('public sources');
    expect(f.webAnswer.mock.calls[1]?.[0]).toBe('Has Android 17 launched yet');
    expect(f.webAnswer.mock.calls[1]?.[3]).toBe('voice');
    expect(f.generate.mock.calls[1]?.[0].messages).toHaveLength(2);
    expect(JSON.stringify(f.generate.mock.calls[1]?.[0].messages)).not.toContain('Taj Mahal');
    expect((await f.ask('What is on my calendar today?')).reply).toContain('unlock');
    expect(f.webAnswer).toHaveBeenCalledTimes(2);
  });
  it('rechecks the live locked session before a semantically routed search', async () => {
    const f = fixture();
    f.generate.mockImplementationOnce(async () => {
      f.service.revoke(f.token);
      return { content: '{"intent":"web"}', toolCalls: [] };
    });
    await expect(f.ask('Has Android 17 launched yet?')).rejects.toMatchObject({ status: 401 });
    expect(f.webAnswer).not.toHaveBeenCalled();
  });
  it('rejects invalid timezone and does not expose calendar reads or other personal tools', async () => {
    const f = fixture();
    expect(() => f.service.issue('owner', 'family', { autoRearm: false, minutes: 15, chargingOnly: false,
      tools: { calendar: true, web: true, timezone: 'Invalid/Zone' } })).toThrow();
    for (const request of ['What is on my calendar?', 'Summarise Gmail', 'Delete my event', 'Set alarm for seven'])
      expect((await f.ask(request)).reply).toContain('unlock');
    expect(f.previewVoice).not.toHaveBeenCalled();
    expect(f.generate).not.toHaveBeenCalled();
  });
});

it('F5 previews natural weekday/time/reminder slots and creates an alarm only after matching consent', async () => {
  const f = fixture();
  expect((await f.ask('Schedule my interview for next Friday')).reply).toContain('exact start time');
  expect((await f.ask('At ten in the morning')).reply).toContain('How many minutes');
  const preview = await f.ask('Remind me half an hour before');
  expect(preview).toMatchObject({ confirmationRequired: true, reply: expect.stringContaining('09:30') });
  expect(f.generate).not.toHaveBeenCalled();
  expect(f.createVoice).not.toHaveBeenCalled();
  expect((await f.ask('confirm event')).alarm).toEqual({ eventId: 'abc123',
    start: Date.parse('2027-01-08T04:30:00Z'), at: Date.parse('2027-01-08T04:00:00Z') });
  expect(f.createVoice).toHaveBeenCalledOnce();
  expect((await f.ask('confirm event')).alarm).toBeUndefined();
  const disabled = fixture(false);
  expect((await disabled.ask('Schedule interview next Friday at noon remind me half an hour before')).confirmationRequired).toBeUndefined();
  expect(disabled.previewVoice).not.toHaveBeenCalled();
  expect(disabled.createVoice).not.toHaveBeenCalled();
  const mixed = fixture();
  expect((await mixed.ask('Schedule interview next Friday at noon remind me half an hour before and send email')).confirmationRequired).toBeUndefined();
  expect(mixed.previewVoice).not.toHaveBeenCalled();
});

describe('R3 locked standalone alarms', () => {
  it('requires its own scope and exact single-use confirmation, with no AI or Calendar call', async () => {
    const denied = fixture(true, false);
    expect((await denied.ask('Remind me to study in 20 minutes')).reply).toContain('unlock');
    const f = fixture(false, false, true);
    expect(await f.ask('Remind me to study')).toMatchObject({reply: expect.stringContaining('When should')});
    const preview = await f.ask('In 20 minutes');
    expect(preview).toMatchObject({ reminderConfirmationRequired: true, reply: expect.stringContaining('Asia/Kolkata') });
    const result = await f.ask('Confirm alarm');
    expect(result).toEqual({reply:'Alarm confirmed.',standaloneAlarm:{id:expect.any(String),title:'study',at:initial+20*60000}});
    expect((await f.ask('Confirm reminder')).standaloneAlarm).toBeUndefined();
    expect(f.previewVoice).not.toHaveBeenCalled(); expect(f.createVoice).not.toHaveBeenCalled(); expect(f.generate).not.toHaveBeenCalled();
  });
  it.each(['yes', 'cancel alarm', 'confirm event', 'reset', 'discard', 'expire'])('invalidates the preview on %s', async interruption => {
    const f = fixture(false, false, true);
    expect((await f.ask('Set an alarm in 30 minutes')).reminderConfirmationRequired).toBe(true);
    if (interruption === 'expire') f.advance(90_001);
    else if (interruption === 'reset') await f.service.resetConversation(f.token);
    else if (interruption === 'discard') {
      expect((await f.service.answerResult(f.token, 'confirm alarm', true)).standaloneAlarm).toBeUndefined();
    } else await f.ask(interruption);
    expect((await f.ask('confirm alarm')).standaloneAlarm).toBeUndefined();
    expect(f.createVoice).not.toHaveBeenCalled();
  });
  it('limits and rejects out-of-window alarms', async () => {
    const f = fixture(false, false, true);
    expect((await f.ask('Set alarm in 1000 hours')).standaloneAlarm).toBeUndefined();
    for (let i=0; i<3; i++) {
      expect((await f.ask('Set an alarm in 30 minutes')).reminderConfirmationRequired).toBe(true);
      expect((await f.ask('Confirm alarm')).standaloneAlarm).toBeDefined();
    }
    expect((await f.ask('Set an alarm in 30 minutes')).reply).toContain('limit');
  });
});


it('routes explicit private queries to authenticated handoff, invalidates drafts, and never calls tools or the public model', async () => {
  const f = fixture();
  expect((await f.ask(command)).confirmationRequired).toBe(true);
  const result = await f.ask('What is my next meeting?');
  expect(result).toEqual({ reply: expect.stringContaining('unlock'), requiresUnlock: true });
  expect((await f.ask('confirm event')).reply).toContain('No active');
  for (const text of ['Who called me while sleeping?', 'Read the second email', 'What other unread emails do I have?', 'Search the web for my inbox']) {
    expect((await f.ask(text)).requiresUnlock).toBe(true);
  }
  expect(f.createVoice).not.toHaveBeenCalled();
  expect(f.webAnswer).not.toHaveBeenCalled();
  expect(f.generate).not.toHaveBeenCalled();
});

it('requires explicit recurring capability and exact single-use confirmation',async()=>{
  const denied=fixture(false,false,true);
  expect((await denied.ask('Wake me up every day at 8 AM')).standaloneAlarm).toBeUndefined();
  expect((await denied.ask('Confirm alarm')).standaloneAlarm).toBeUndefined();
  const f=fixture(false,false,true,true);
  const preview=await f.ask('Wake me up every day at 8 AM');
  expect(preview).toMatchObject({reminderConfirmationRequired:true,reply:expect.stringContaining('until cancelled')});
  const receipt=await f.ask('Confirm alarm');
  expect(receipt.standaloneAlarm).toMatchObject({recurrence:{zone,time:'08:00',days:[1,2,3,4,5,6,7]}});
  expect((await f.ask('Confirm alarm')).standaloneAlarm).toBeUndefined();
  expect((await f.ask('Cancel my morning alarm')).requiresUnlock).toBe(true);
});

it('keeps paraphrased locked proposals scoped and never imports a private selection into the public lease',async()=>{
 const f=fixture(true,true,true);
 expect((await f.ask('Pencil in a meeting called Design tomorrow at 10 AM')).reply).toContain('How long');
 expect((await f.ask('for half an hour')).reply).toMatch(/remind/i);
 expect((await f.ask('alert me 15 minutes before')).confirmationRequired).toBe(true);
 expect(f.createVoice).not.toHaveBeenCalled();
 expect((await f.ask('Put that interview on my calendar')).requiresUnlock).toBe(true);
 expect((await f.ask('confirm event')).reply).toContain('No active');
 expect(f.createVoice).not.toHaveBeenCalled();
 expect(f.generate).not.toHaveBeenCalled();
 expect(f.webAnswer).not.toHaveBeenCalled();
 const denied=fixture(false,false,false);
 expect((await denied.ask('Nudge me to stretch tomorrow at 8 AM')).requiresUnlock).toBe(true);
});
it('limits public comparison refinements to a current authorized voice lease',async()=>{
 const f=fixture();
 await f.ask('Search the web for compare Pixel and iPhone in India');
 await f.ask('Compare them on battery life');
 expect(f.webAnswer.mock.calls.map(c=>c[0])).toEqual(['compare Pixel and iPhone in India','compare Pixel and iPhone in India on battery life']);
 await f.ask('Show my inbox');
 await f.ask('Compare them on price');
 expect(f.webAnswer).toHaveBeenCalledTimes(2);
});
