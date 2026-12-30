import { describe, it, expect, vi } from 'vitest';
import { BuddyApi, googleAuthorizationUrl, validateBaseUrl, type TokenStore } from '../src/api';

const user = { id: '00000000-0000-4000-8000-000000000001', email: 'test@example.org' };
const conversationId = '00000000-0000-4000-8000-000000000002';
const requestId = '00000000-0000-4000-8000-000000000003';
const stored = (token: string, origin = "https://buddy.example") => JSON.stringify({ v: 2, origin, token });
const pair = (n: number) => ({ accessToken: 'access' + n, refreshToken: 'refresh' + n });
const json = (data: unknown, status = 200) => new Response(JSON.stringify(data), { status });
function fixture(handler: (path: string, init?: RequestInit) => Response | Promise<Response>, initial: string | null = null) {
  let saved = initial;
  const store: TokenStore = { read: async () => saved, write: async t => { saved = t; }, clear: async () => { saved = null; } };
  const expired = vi.fn();
  const fetcher = vi.fn(async (url: string | URL | Request, init?: RequestInit) => handler(new URL(String(url)).pathname, init));
  return { api: new BuddyApi('https://buddy.example', store, expired, fetcher as typeof fetch), saved: () => saved, expired, fetcher };
}
describe('mobile API', () => {
  it('requests a dedicated HTTPS voice capability without exposing the account access token', async () => {
    const token = 'x'.repeat(43);
    const f = fixture((path, init) => {
      if (path.endsWith('/login')) return json({ user, ...pair(1) });
      expect(path).toBe('/api/locked-voice/lease');
      expect(init?.headers).toMatchObject({ Authorization: 'Bearer access1' });
      expect(JSON.parse(String(init?.body))).toEqual({ consent: true });
      return json({ token, expiresInSeconds: 900 });
    });
    await f.api.signIn(user.email, 'password');
    expect(await f.api.issueLockedVoice()).toEqual({ origin: 'https://buddy.example', token });
    const insecure = new BuddyApi('http://127.0.0.1:3000', { read: async () => null, write: async () => {}, clear: async () => {} }, vi.fn(), f.fetcher as typeof fetch);
    await expect(insecure.issueLockedVoice()).rejects.toThrow('requires HTTPS');
  });
  it('requests the selected persistent duration with explicit consent and rejects a mismatched lease', async () => {
    const token = 'x'.repeat(43);
    let seconds = 3600;
    const f = fixture((path, init) => {
      if (path.endsWith('/login')) return json({ user, ...pair(1) });
      expect(JSON.parse(String(init?.body))).toEqual({ consent: true, minutes: 60, chargingOnly: true, autoRearm: true });
      return json({ token, expiresInSeconds: seconds });
    });
    await f.api.signIn(user.email, 'password');
    expect(await f.api.issueLockedVoice(60, true, true)).toEqual({ origin: 'https://buddy.example', token });
    seconds = 900;
    await expect(f.api.issueLockedVoice(60, true, true)).rejects.toThrow();
  });
  it('requests only the explicitly chosen locked tools with the device timezone', async () => {
    const token = 'x'.repeat(43);
    const f = fixture((path, init) => {
      if (path.endsWith('/login')) return json({ user, ...pair(1) });
      expect(path).toBe('/api/locked-voice/lease');
      expect(JSON.parse(String(init?.body))).toEqual({ consent: true, minutes: 15, chargingOnly: false, autoRearm: false,
        tools: { web: true, calendar: false, timezone: 'Asia/Kolkata' } });
      return json({ token, expiresInSeconds: 900 });
    });
    await f.api.signIn(user.email, 'password');
    expect(await f.api.issueLockedVoice(15, false, false, { web: true, calendar: false, timezone: 'Asia/Kolkata' })).toEqual({ origin: 'https://buddy.example', token });
  });
  it('registers only explicit private read scopes and a public key using ordinary account auth', async () => {
    const token = 'x'.repeat(43);
    const privateReads = { publicKey: 'p'.repeat(122), scopes: ['email', 'alarm'] as ('email'|'alarm')[] };
    const tools = { web: false, calendar: false, timezone: 'Asia/Kolkata' };
    const f = fixture((path, init) => {
      if (path.endsWith('/login')) return json({ user, ...pair(1) });
      expect(path).toBe('/api/locked-voice/lease');
      expect(init?.headers).toMatchObject({ Authorization: 'Bearer access1' });
      expect(JSON.parse(String(init?.body))).toEqual({ consent: true, minutes: 15, chargingOnly: false, autoRearm: false, tools, privateReads });
      return json({ token, expiresInSeconds: 900 });
    });
    await f.api.signIn(user.email, 'password');
    expect(await f.api.issueLockedVoice(15, false, false, tools, privateReads)).toEqual({ origin: 'https://buddy.example', token });
  });
  it('only permits HTTPS outside local development and rejects URL credentials', () => {
    expect(validateBaseUrl('http://10.0.2.2:3000', true)).toBe('http://10.0.2.2:3000');
    expect(() => validateBaseUrl('http://10.0.2.2:3000', false)).toThrow();
    expect(() => validateBaseUrl('http://example.org', true)).toThrow();
    expect(() => validateBaseUrl('https://user:pass@example.org', false)).toThrow();
    expect(validateBaseUrl('https://example.org/', false)).toBe('https://example.org');
  });
  it('restores by rotating refresh and loading the account', async () => {
    const f = fixture(path => path.endsWith('/refresh') ? json(pair(2)) : json({ user }), stored('refresh1'));
    expect(await f.api.restore()).toEqual(user);
    expect(f.saved()).toBe(stored('refresh2'));
    expect(f.fetcher.mock.calls[1]?.[1]?.headers).toMatchObject({ Authorization: 'Bearer access2' });
  });
  it('single-flights concurrent refresh and retries protected API once', async () => {
    let rotations = 0;
    const f = fixture(async (path, init) => {
      if (path.endsWith('/login')) return json({ user, ...pair(1) });
      if (path.endsWith('/refresh')) { rotations++; await new Promise(r => setTimeout(r, 5)); return json(pair(2)); }
      return (init?.headers as Record<string,string>).Authorization === 'Bearer access1' ? json({}, 401) : json({ user });
    });
    await f.api.signIn(user.email, 'password');
    expect(await Promise.all([f.api.me(), f.api.me()])).toEqual([user, user]);
    expect(rotations).toBe(1);
    expect(f.saved()).toBe(stored('refresh2'));
  });
  it('does not replay an ambiguous rotation and expires the session', async () => {
    const f = fixture(path => {
      if (path.endsWith('/login')) return json({ user, ...pair(1) });
      if (path.endsWith('/refresh')) throw Error('connection lost');
      return json({}, 401);
    });
    await f.api.signIn(user.email, 'password');
    await expect(f.api.me()).rejects.toThrow('Sign in again');
    expect(f.saved()).toBeNull();
    expect(f.expired).toHaveBeenCalledOnce();
    expect(f.fetcher.mock.calls.filter(([url]) => String(url).endsWith('/refresh'))).toHaveLength(1);
  });
  it('reuses the same chat request on authentication retry and parses terminal failure', async () => {
    const payloads: unknown[] = [];
    const f = fixture((path, init) => {
      if (path.endsWith('/login')) return json({ user, ...pair(1) });
      if (path.endsWith('/refresh')) return json(pair(2));
      payloads.push(JSON.parse(String(init?.body)));
      if (payloads.length === 1) return json({}, 401);
      return json({ run: { id: requestId, status: 'failed', errorCode: 'PROVIDER_ERROR' }, message: null, replayed: false }, 502);
    });
    await f.api.signIn(user.email, 'password');
    const input = { conversationId, requestId, message: 'hello' };
    expect((await f.api.chat(input)).run.status).toBe('failed');
    expect(payloads).toEqual([input, input]);
  });
  it('recognizes a backend local command marker without trusting message contents', async () => {
    const f = fixture(path => path.endsWith('/login') ? json({ user, ...pair(1) }) : json({
      run: { id: requestId, status: 'completed', errorCode: null, localCommand: 'calendar' },
      message: { id: requestId, sequence: 2, role: 'assistant', content: 'Local reply' }, replayed: false
    }));
    await f.api.signIn(user.email, 'password');
    expect((await f.api.chat({ conversationId, requestId, message: 'Show my calendar' })).run.localCommand).toBe('calendar');
  });
  it('accepts persisted web-search replies and the web run marker', async () => {
    const f = fixture(path => path.endsWith('/login') ? json({ user, ...pair(1) }) : json({
      run: { id: requestId, status: 'completed', errorCode: null, localCommand: 'web' },
      message: { id: requestId, sequence: 2, role: 'assistant', content: 'Web reply', localCommand: 'web' }, replayed: false
    }));
    await f.api.signIn(user.email, 'password');
    const result = await f.api.chat({ conversationId, requestId, message: 'Search the web for Android' });
    expect(result.run.localCommand).toBe('web');
    expect(result.message?.localCommand).toBe('web');
  });
  it.each(['agent', 'applications', 'notifications'])('accepts unified-agent marker %s in chat replies', async marker => {
    const f = fixture(path => path.endsWith('/login') ? json({ user, ...pair(1) }) : json({
      run: { id: requestId, status: 'completed', errorCode: null, localCommand: marker },
      message: { id: requestId, sequence: 2, role: 'assistant', content: 'Local reply', localCommand: marker }, replayed: false
    }));
    await f.api.signIn(user.email, 'password');
    const result = await f.api.chat({ conversationId, requestId, message: 'Show my tools' });
    expect(result.run.localCommand).toBe(marker);
    expect(result.message?.localCommand).toBe(marker);
  });
  it('retrieves and renames a conversation through authenticated endpoints', async () => {
    const item = { id: conversationId, title: 'Jobs', updatedAt: '2026-12-26T12:00:00Z' };
    const f = fixture((path, init) => {
      if (path.endsWith('/login')) return json({ user, ...pair(1) });
      expect(path).toBe('/api/conversations/' + conversationId);
      if (init?.method === 'PATCH') expect(JSON.parse(String(init.body))).toEqual({ title: 'Jobs' });
      return json(item);
    });
    await f.api.signIn(user.email, 'password');
    expect(await f.api.getConversation(conversationId)).toEqual(item);
    expect(await f.api.renameConversation(conversationId, 'Jobs')).toEqual(item);
    expect(f.fetcher.mock.calls.at(-1)?.[1]?.method).toBe('PATCH');
  });
  it('clears local session even when remote logout fails', async () => {
    const f = fixture(path => path.endsWith('/login') ? json({ user, ...pair(1) }) : json({}, 503));
    await f.api.signIn(user.email, 'password');
    expect(await f.api.logout()).toBe(false);
    expect(f.saved()).toBeNull();
    await expect(f.api.me()).rejects.toThrow();
  });
  it('serializes sign-in and logout and revokes a late-issued session', async () => {
    let release!: (value: Response) => void;
    const issued = new Promise<Response>(resolve => { release = resolve; });
    const f = fixture((path, init) => {
      if (path.endsWith('/login')) return issued;
      if (path.endsWith('/logout')) {
        expect(JSON.parse(String(init?.body))).toEqual({ refreshToken: 'refresh1' });
        return json({});
      }
      return json({ user });
    });
    const signIn = f.api.signIn(user.email, 'password');
    const cancelled = expect(signIn).rejects.toThrow('Sign-in cancelled');
    await expect(f.api.signIn(user.email, 'password')).rejects.toThrow('already active');
    const logout = f.api.logout();
    const again = f.api.logout();
    release(json({ user, ...pair(1) }));
    await cancelled;
    expect(await logout).toBe(true);
    expect(await again).toBe(true);
    expect(f.saved()).toBeNull();
    expect(f.fetcher.mock.calls.filter(([url]) => String(url).endsWith('/logout'))).toHaveLength(1);
    await expect(f.api.me()).rejects.toThrow();
  });
  it('revokes the server session even when secure storage deletion fails', async () => {
    const fetcher = vi.fn(async (url: string | URL | Request) => String(url).endsWith('/login') ? json({ user, ...pair(1) }) : json({}));
    const store: TokenStore = { read: async () => null, write: async () => {}, clear: async () => { throw Error('storage unavailable'); } };
    const api = new BuddyApi('https://buddy.example', store, vi.fn(), fetcher as typeof fetch);
    await api.signIn(user.email, 'password');
    await expect(api.logout()).rejects.toThrow('Secure storage could not be cleared');
    expect(fetcher.mock.calls.some(([url]) => String(url).endsWith('/logout'))).toBe(true);
    await expect(api.me()).rejects.toThrow();
  });
  it('revokes a restored family if loading the account fails', async () => {
    const f = fixture(path => path.endsWith('/refresh') ? json(pair(2)) : path.endsWith('/logout') ? json({}) : path.endsWith('/login') ? json({ user, ...pair(3) }) : json({}, 503), stored('refresh1'));
    await expect(f.api.restore()).rejects.toThrow();
    expect(f.saved()).toBeNull();
    expect(f.fetcher.mock.calls.some(([url]) => String(url).endsWith('/logout'))).toBe(true);
    expect(await f.api.signIn(user.email, 'password')).toEqual(user);
  });
  it('rejects malformed successful responses', async () => {
    const f = fixture(path => path.endsWith('/login') ? json({ user, ...pair(1) }) : json({ items: ['invalid'], nextOffset: null }));
    await f.api.signIn(user.email, 'password');
    await expect(f.api.listConversations()).rejects.toThrow('Unexpected server response');
  });
});

describe('Google mobile flow', () => {
  it('only opens the expected Google authorization endpoint', () => {
    expect(googleAuthorizationUrl('https://accounts.google.com/o/oauth2/v2/auth?state=x')).toContain('accounts.google.com');
    for (const url of ['https://accounts.google.com.evil.test/o/oauth2/v2/auth', 'http://accounts.google.com/o/oauth2/v2/auth', 'https://accounts.google.com/other']) {
      expect(() => googleAuthorizationUrl(url)).toThrow();
    }
  });
  it('requires explicit secondary address and rejects unexpected Google scopes/account hints', async () => {
    const base = 'https://accounts.google.com/o/oauth2/v2/auth?';
    const url = base + new URLSearchParams({ scope: 'https://www.googleapis.com/auth/gmail.readonly', login_hint: 'secondary@example.org' });
    let authorizationUrl = url;
    const f = fixture((path, init) => {
      if (path.endsWith('/login')) return json({ user, ...pair(1) });
      expect(path).toContain('/integrations/google/start');
      expect(JSON.parse(String(init?.body))).toEqual({ intendedEmail: 'secondary@example.org', secondaryConsent: true });
      return json({ authorizationUrl });
    });
    await f.api.signIn(user.email, 'password');
    expect(await f.api.googleStart('secondary@example.org')).toBe(url);
    authorizationUrl = url.replace('secondary', 'primary');
    await expect(f.api.googleStart('secondary@example.org')).rejects.toThrow('Unexpected Gmail account or permissions');
    authorizationUrl = url.replace('readonly', 'modify');
    await expect(f.api.googleStart('secondary@example.org')).rejects.toThrow('Unexpected Gmail account or permissions');
  });
  it('authenticates Gmail requests without placing the proof in the URL', async () => {
    const proof = 'a'.repeat(43);
    const f = fixture((path, init) => {
      if (path.endsWith('/login')) return json({ user, ...pair(1) });
      if (path.endsWith('/complete')) {
        expect(init?.headers).toMatchObject({ Authorization: 'Bearer access1' });
        expect(JSON.parse(String(init?.body))).toEqual({ proof });
        return json({ connected: true, email: 'gmail@example.org' });
      }
      return json({ configured: true, connected: true, email: 'gmail@example.org' });
    });
    await f.api.signIn(user.email, 'password');
    expect(await f.api.googleComplete(proof)).toEqual({ connected: true, email: 'gmail@example.org' });
    expect(await f.api.googleStatus()).toMatchObject({ connected: true });
  });
});

describe('email intelligence consent flow', () => {
  const preview = { previewId: requestId, expiresAt: '2026-12-24T12:00:00Z', destination: 'https://model.example/v1', model: 'test', input: { subject: 'Question', excerpt: 'Can you attend?' } };
  const analysis = { category: 'work', importance: 'normal', responseNeeded: 'yes', summary: 'A meeting invitation.', reason: 'A question was asked.' };
  it('requests a preview without email content and sends only affirmative consent for that preview', async () => {
    const f = fixture((path, init) => {
      if (path.endsWith('/login')) return json({ user, ...pair(1) });
      if (path.endsWith('/preview')) { expect(JSON.parse(String(init?.body))).toEqual({}); return json(preview); }
      expect(path).toBe('/api/integrations/google/messages/m1/intelligence/analyze');
      expect(JSON.parse(String(init?.body))).toEqual({ previewId: requestId, consent: true });
      return json(analysis);
    });
    await f.api.signIn(user.email, 'password');
    expect(await f.api.emailPreview('m1')).toEqual(preview);
    expect(await f.api.emailAnalyze('m1', requestId, true)).toEqual(analysis);
  });
  it('rejects invalid structured analysis responses', async () => {
    const f = fixture(path => path.endsWith('/login') ? json({ user, ...pair(1) }) : json({ ...analysis, responseNeeded: 'unknown' }));
    await f.api.signIn(user.email, 'password');
    await expect(f.api.emailAnalyze('m1', requestId, true)).rejects.toThrow('Unexpected server response');
  });
});

describe('notification API', () => {
  it('registers consent and token only in authenticated request body', async () => {
    const f = fixture((path, init) => {
      if (path.endsWith('/login')) return json({ user, ...pair(1) });
      expect(path).toBe('/api/notifications/devices/' + requestId);
      expect(init?.method).toBe('PUT');
      expect(init?.headers).toMatchObject({ Authorization: 'Bearer access1' });
      expect(JSON.parse(String(init?.body))).toEqual({ token: 'mock-token', platform: 'android', consent: true });
      return json({ registered: true });
    });
    await f.api.signIn(user.email, 'password');
    expect(await f.api.registerNotification(requestId, 'mock-token', 'android')).toEqual({ registered: true });
  });
});

describe('daily briefings', () => {
  it('round trips multiple times, job source and opt-in voice mode with separate slots', async () => {
    const settings = {enabled:true,time:'08:00',times:['08:00','18:00'],timezone:'Asia/Kolkata',push:true,voiceCall:true,includeJobs:true,includeGmail:false,includeCalendar:false};
    const f = fixture((path,init)=>{
      if (path.endsWith('/login')) return json({user,...pair(1)});
      if (path.endsWith('/settings')) { expect(JSON.parse(String(init?.body))).toEqual({...settings,consent:true}); return json({...settings,nextRunAt:null}); }
      return json({items:['18:00','08:00'].map(slot=>({localDate:'2031-01-02',slot,generatedAt:'2031-01-02T12:30:00Z',sourceStatus:'not_requested',emails:[],truncated:false,jobsStatus:'available',jobs:[{title:'Engineer',company:'Example',location:'Remote'}]}))});
    });
    await f.api.signIn(user.email,'password');
    expect((await f.api.configureBriefing(settings,true)).times).toEqual(settings.times);
    expect((await f.api.listBriefings()).items.map(b=>b.slot)).toEqual(['18:00','08:00']);
  });
  it('sends separate digest consent and validates bounded digest history', async () => {
    const settings = { enabled: true, time: '08:00', timezone: 'Asia/Kolkata', push: true, includeGmail: true, includeCalendar: false, includeGmailDigest: true };
    const gmailDigest = { from: '2031-01-01T00:00:00Z', to: '2031-01-02T00:00:00Z', scanned: 1, complete: true,
      counts: { career: 1, action: 0, security: 0, finance: 0, updates: 0, other: 0 },
      highlights: [{ category: 'career', subject: 'Interview', excerpt: 'Confirm', actionCue: true }] };
    const f = fixture((path, init) => {
      if (path.endsWith('/login')) return json({ user, ...pair(1) });
      if (path.endsWith('/settings')) {
        expect(JSON.parse(String(init?.body))).toEqual({ ...settings, consent: true, digestConsent: true });
        return json({ ...settings, nextRunAt: null });
      }
      return json({ items: [{ localDate: '2031-01-02', generatedAt: '2031-01-02T00:00:00Z', sourceStatus: 'available', emails: [], truncated: false, gmailDigest }] });
    });
    await f.api.signIn(user.email, 'password');
    expect((await f.api.configureBriefing(settings, true, true)).includeGmailDigest).toBe(true);
    expect((await f.api.listBriefings()).items[0].gmailDigest).toEqual(gmailDigest);
  });
  it('accepts expanded digest coverage and sends separate explicit consent', async () => {
    const settings = { enabled:true,time:'08:00',timezone:'Asia/Kolkata',push:false,includeGmail:true,includeCalendar:false,includeGmailDigest:true,includeExtendedGmailDigest:true };
    const gmailDigest = {from:'2031-01-01T00:00:00Z',to:'2031-01-02T00:00:00Z',scanned:60,complete:true,
      counts:{career:12,action:3,security:0,finance:0,updates:0,other:45}, highlights:[]};
    const f = fixture((path,init) => {
      if (path.endsWith('/login')) return json({user,...pair(1)});
      if (path.endsWith('/settings')) {
        expect(JSON.parse(String(init?.body))).toEqual({...settings,consent:true,digestConsent:true,extendedDigestConsent:true});
        return json({...settings,nextRunAt:null});
      }
      return json({items:[{localDate:'2031-01-02',generatedAt:'2031-01-02T00:00:00Z',sourceStatus:'available',emails:[],truncated:false,gmailDigest}]});
    });
    await f.api.signIn(user.email,'password');
    expect((await f.api.configureBriefing(settings,true,true,true)).includeExtendedGmailDigest).toBe(true);
    expect((await f.api.listBriefings()).items[0].gmailDigest?.scanned).toBe(60);
  });
  it('sends explicit consent and validates authenticated history', async () => {
    const settings = { enabled: true, time: '08:00', timezone: 'Asia/Kolkata', push: false, includeGmail: true, includeCalendar: false };
    const f = fixture((path, init) => {
      if (path.endsWith('/login')) return json({ user, ...pair(1) });
      expect(init?.headers).toMatchObject({ Authorization: 'Bearer access1' });
      if (path.endsWith('/settings')) {
        expect(JSON.parse(String(init?.body))).toEqual({ ...settings, consent: true });
        return json({ ...settings, nextRunAt: '2031-01-01T02:30:00Z' });
      }
      return json({ items: [{ localDate: '2031-01-01', generatedAt: '2031-01-01T02:30:00Z', sourceStatus: 'available', emails: [], truncated: false }] });
    });
    await f.api.signIn(user.email, 'password');
    expect((await f.api.configureBriefing(settings, true)).enabled).toBe(true);
    expect((await f.api.listBriefings()).items).toHaveLength(1);
  });
});

describe('long-term memory', () => {
  it('requires explicit storage consent and opt-in recall in authenticated requests', async () => {
    const note = { title: 'Tea', content: 'Assam' };
    const row = { ...note, id: conversationId, createdAt: '2031-01-01T00:00:00Z', updatedAt: '2031-01-01T00:00:00Z' };
    const f = fixture((path, init) => {
      if (path.endsWith('/login')) return json({ user, ...pair(1) });
      expect(init?.headers).toMatchObject({ Authorization: 'Bearer access1' });
      if (path.endsWith('/memory/search')) { expect(JSON.parse(String(init?.body))).toEqual({ query: 'Tea' }); return json({ items: [row] }); }
      if (path.endsWith('/memory')) { expect(JSON.parse(String(init?.body))).toEqual({ ...note, consent: true }); return json(row); }
      expect(JSON.parse(String(init?.body))).toMatchObject({ useMemory: true });
      return json({ run: { id: requestId, status: 'completed', errorCode: null }, message: null, replayed: false });
    });
    await f.api.signIn(user.email, 'password');
    expect(await f.api.saveMemory(note)).toEqual(row);
    expect((await f.api.searchMemory('Tea')).items).toEqual([row]);
    expect((await f.api.chat({ conversationId, requestId, message: 'Tea?', useMemory: true })).run.status).toBe('completed');
  });
});

describe('action approvals', () => {
  it('uses the exact preview fingerprint and explicit consent; sends no replacement action', async () => {
    const preview = { id: conversationId, runId: requestId, kind: 'memory_store', status: 'pending',
      payload: { kind: 'memory_store', title: 'Tea', content: 'Assam' }, fingerprint: 'a'.repeat(64), resultId: null,
      errorCode: null, createdAt: '2031-01-01T00:00:00Z', expiresAt: '2031-01-01T00:10:00Z', decidedAt: null };
    const f = fixture((path, init) => {
      if (path.endsWith('/login')) return json({ user, ...pair(1) });
      expect(init?.headers).toMatchObject({ Authorization: 'Bearer access1' });
      if (path.endsWith('/approvals')) return json({ items: [preview] });
      expect(path).toBe('/api/approvals/' + conversationId + '/approve');
      expect(JSON.parse(String(init?.body))).toEqual({ fingerprint: preview.fingerprint, consent: true });
      return json({ ...preview, status: 'executed', payload: null, resultId: requestId, decidedAt: '2031-01-01T00:01:00Z' });
    });
    await f.api.signIn(user.email, 'password');
    const [row] = (await f.api.listApprovals()).items;
    expect(row.payload).toEqual(preview.payload);
    expect((await f.api.decideApproval(row.id, row.fingerprint, 'approve')).status).toBe('executed');
  });
});

describe('Google Calendar', () => {
  it('requests write permission only by explicit choice and rejects broader or wrong scope', async () => {
    const writeScope = 'https://www.googleapis.com/auth/calendar.events.owned';
    const f = fixture((path, init) => {
      if (path.endsWith('/login')) return json({ user, ...pair(1) });
      return json({ authorizationUrl: 'https://accounts.google.com/o/oauth2/v2/auth?' + new URLSearchParams({ scope: writeScope }) });
    });
    await f.api.signIn(user.email, 'password');
    expect(new URL(await f.api.calendarStart(true)).searchParams.get('scope')).toBe(writeScope);
    expect(JSON.parse(String(f.fetcher.mock.calls.at(-1)?.[1]?.body))).toEqual({ consent: true, writeAccess: true });
    await expect(f.api.calendarStart()).rejects.toThrow('Unexpected Calendar permissions');
  });

  it('requires a safe read-only Calendar authorization URL and authenticated paginated events', async () => {
    const event = { id: 'e1', title: 'Meeting', start: '2031-01-02T09:00:00Z', end: '2031-01-02T10:00:00Z', allDay: false };
    const scope = 'https://www.googleapis.com/auth/calendar.events.owned.readonly';
    const f = fixture((path, init) => {
      if (path.endsWith('/login')) return json({ user, ...pair(1) });
      expect(init?.headers).toMatchObject({ Authorization: 'Bearer access1' });
      if (path.endsWith('/start')) {
        expect(JSON.parse(String(init?.body))).toEqual({ consent: true });
        return json({ authorizationUrl: 'https://accounts.google.com/o/oauth2/v2/auth?' + new URLSearchParams({ scope }) });
      }
      return json({ items: [event], nextPageToken: 'next' });
    });
    await f.api.signIn(user.email, 'password');
    expect(new URL(await f.api.calendarStart()).searchParams.get('scope')).toBe(scope);
    expect(await f.api.calendarEvents(event.start, event.end, 'page token')).toEqual({ items: [event], nextPageToken: 'next' });
    const url = new URL(String(f.fetcher.mock.calls.at(-1)?.[0]));
    expect(url.searchParams.get('pageToken')).toBe('page token');
    expect(url.searchParams.get('from')).toBe(event.start);
  });
});

describe('job discovery API', () => {
  it('checks an owner-scoped saved job without accepting a caller-provided URL', async () => {
    const key = 'greenhouse:example:123', observedAt = '2031-01-01T00:00:00.000Z';
    const f = fixture((path, init) => {
      if (path.endsWith('/login')) return json({ user, ...pair(1) });
      expect(path).toBe('/api/job-discovery/verify');
      expect(JSON.parse(String(init?.body))).toEqual({ key });
      expect(init?.headers).toMatchObject({ Authorization: 'Bearer access1' });
      return json({ status: 'observed', observedAt });
    });
    await f.api.signIn(user.email, 'password');
    expect(await f.api.verifyJob(key)).toEqual({ status: 'observed', observedAt });
  });

  const posting = { provider: 'greenhouse', board: 'example', company: 'Example', key: 'greenhouse:example:123', title: 'Engineer', location: 'Remote',
    url: 'https://job-boards.greenhouse.io/example/jobs/123', observedAt: '2031-01-01T00:00:00.000Z' };
  const response = { items: [posting], sources: [{ provider: 'greenhouse', board: 'example', company: 'Example', status: 'available' }], truncated: false, newCount: 1, storageFull: false, notification: 'not_requested' };
  it('submits consented search over authenticated POST without search text in URL', async () => {
    const f = fixture((path, init) => {
      if (path.endsWith('/login')) return json({ user, ...pair(1) });
      expect(path).toBe('/api/job-discovery/search'); expect(init?.method).toBe('POST');
      expect(JSON.parse(String(init?.body))).toEqual({ query: 'Engineer', location: 'Remote', notify: false, consent: true });
      return json(response);
    });
    await f.api.signIn(user.email, 'password');
    expect(await f.api.discoverJobs('Engineer', 'Remote', false)).toEqual(response);
  });
  it('rejects an unexpected posting URL even in a successful response', async () => {
    const f = fixture(path => path.endsWith('/login') ? json({ user, ...pair(1) }) : json({ ...response, items: [{ ...posting, url: 'https://evil.example/example/jobs/123' }] }));
    await f.api.signIn(user.email, 'password');
    await expect(f.api.discoverJobs('Engineer', '', false)).rejects.toThrow('Unexpected server response');
  });
});

describe('application assistant API', () => {
  const job = { provider: 'greenhouse', board: 'example', company: 'Example', key: 'greenhouse:example:123', title: 'Engineer', location: 'Remote',
    url: 'https://job-boards.greenhouse.io/example/jobs/123', observedAt: '2031-01-01T00:00:00.000Z' };
  const draft = { id: conversationId, revision: requestId, job, requirements: 'TypeScript', facts: 'Built an API', coverNote: 'Reviewed cover note',
    status: 'draft', comparison: [{ requirement: 'TypeScript', evidence: null, status: 'review_needed' }],
    approvedAt: null, submittedAt: null, createdAt: job.observedAt, updatedAt: job.observedAt };
  const token = 'x'.repeat(43);
  it('creates, reviews, and approves exactly the explicit handoff without submitting', async () => {
    const f = fixture((path, init) => {
      if (path.endsWith('/login')) return json({ user, ...pair(1) });
      const body = JSON.parse(String(init?.body));
      if (path === '/api/applications') { expect(body).toEqual({ jobKey: job.key, requirements: draft.requirements, facts: draft.facts, consent: true }); return json(draft, 201); }
      if (path.endsWith('/review')) { expect(body).toEqual({ revision: requestId }); return json({ draft, token, expiresAt: job.observedAt }); }
      expect(path).toBe('/api/applications/' + conversationId + '/approve'); expect(body).toEqual({ revision: requestId, token, consent: true });
      return json({ draft: { ...draft, status: 'handoff_approved' }, url: job.url });
    });
    await f.api.signIn(user.email, 'password');
    expect(await f.api.createApplication(job.key, draft.requirements, draft.facts)).toEqual(draft);
    expect((await f.api.reviewApplication(draft.id, draft.revision)).token).toBe(token);
    expect((await f.api.approveApplication(draft.id, draft.revision, token)).url).toBe(job.url);
    expect(f.fetcher.mock.calls.some(([url]) => String(url).endsWith('/submitted'))).toBe(false);
  });
  it('reviews exact API payload and submits only with explicit approval', async () => {
    const contact = { firstName: 'A', lastName: 'Tester', email: 'test@example.org', phone: '' };
    const payload = { first_name: 'A', last_name:'Tester', email:contact.email, resume_text:'Built an API' };
    const f = fixture((path, init) => {
      if (path.endsWith('/login')) return json({ user, ...pair(1) });
      const body = JSON.parse(String(init?.body));
      if (path.endsWith('/submission-review')) {
        expect(body).toEqual({revision:requestId,contact,consent:true});
        return json({draft,token,expiresAt:job.observedAt,payload});
      }
      expect(path).toBe('/api/applications/' + draft.id + '/submit');
      expect(body).toEqual({revision:requestId,token,contact,consent:true,notPreviouslySubmitted:true});
      return json({...draft,status:'submission_accepted'});
    });
    await f.api.signIn(user.email,'password');
    expect((await f.api.reviewSubmission(draft.id,draft.revision,contact)).payload).toEqual(payload);
    expect(f.fetcher.mock.calls.some(([url])=>String(url).endsWith('/submit'))).toBe(false);
    expect((await f.api.submitApplication(draft.id,draft.revision,token,contact)).status).toBe('submission_accepted');
  });
  it('rejects altered or untrusted handoff URLs', async () => {
    const f = fixture(path => path.endsWith('/login') ? json({ user, ...pair(1) }) : json({ draft: { ...draft, status: 'handoff_approved' }, url: 'https://evil.invalid/apply' }));
    await f.api.signIn(user.email, 'password');
    await expect(f.api.approveApplication(draft.id, draft.revision, token)).rejects.toThrow('Unexpected server response');
  });
});

describe('scheduled job monitoring API', () => {
  const input = { query: 'Engineer', location: 'Remote', time: '08:00', timezone: 'Asia/Kolkata', push: true, sourceFingerprint: 'a'.repeat(64) };
  const saved = { ...input, enabled: true, nextRunAt: '2031-01-01T02:30:00.000Z', lastRun: null };
  const status = { ...saved, available: true, currentSourceFingerprint: input.sourceFingerprint, needsConsent: false, sources: [{ provider: 'greenhouse', board: 'example', company: 'Example' }] };
  it('loads schedule, submits exact source consent in authenticated body, and disables independently', async () => {
    const f = fixture((path, init) => {
      if (path.endsWith('/login')) return json({ user, ...pair(1) });
      expect(path).toBe('/api/job-monitoring/settings');
      if (init?.method === 'GET') return json(status);
      if (init?.method === 'DELETE') return new Response(null, { status: 204 });
      expect(init?.method).toBe('PUT'); expect(JSON.parse(String(init?.body))).toEqual({ ...input, consent: true });
      return json(saved);
    });
    await f.api.signIn(user.email, 'password');
    expect(await f.api.monitoringSettings()).toEqual(status);
    expect(await f.api.configureMonitoring(input)).toEqual(saved);
    await f.api.disableMonitoring();
  });
});

describe('notification delivery diagnostics', () => {
  it('sends the test UUID, validates echo and maps only known safe provider errors', async () => {
    let fail = false;
    const f = fixture((path, init) => {
      if (path.endsWith('/login')) return json({ user, ...pair(1) });
      expect(JSON.parse(String(init?.body))).toEqual({ testId: requestId });
      return fail ? json({ diagnostic: 'sender_mismatch', message: 'secret provider details' }, 409) : json({ accepted: true, testId: requestId });
    });
    await f.api.signIn(user.email, 'password');
    expect(await f.api.testNotification(conversationId, requestId)).toEqual({ accepted: true, testId: requestId });
    fail = true;
    await expect(f.api.testNotification(conversationId, requestId)).rejects.toThrow('Firebase project mismatch');
  });
  it('validates owner-scoped background status and history responses', async () => {
    const row = { id: requestId, kind: 'briefing', status: 'completed', scheduledAt: '2026-12-28T10:00:00.000Z', finishedAt: '2026-12-28T10:00:01.000Z', errorCode: null };
    const f = fixture(path => path.endsWith('/login') ? json({ user, ...pair(1) }) : path.endsWith('/status') ? json({ enabled: true }) : json({ items: [row] }));
    await f.api.signIn(user.email, 'password');
    expect(await f.api.backgroundStatus()).toEqual({ enabled: true });
    expect(await f.api.backgroundHistory()).toEqual({ items: [row] });
  });
});

describe('manual Calendar event creation', () => {
  it('previews structured local time and sends only the confirmed event and explicit consent', async () => {
    const input = { title: 'Interview', date: '2031-01-02', time: '10:00', timezone: 'Asia/Kolkata', durationMinutes: 30, reminderMinutes: 15 };
    const preview = { title: 'Interview', start: '2031-01-02T04:30:00.000Z', end: '2031-01-02T05:00:00.000Z', timezone: input.timezone, reminderMinutes: 15, connectionId: conversationId };
    const f = fixture((path, init) => {
      if (path.endsWith('/login')) return json({ user, ...pair(1) });
      if (path.endsWith('/preview')) { expect(JSON.parse(String(init?.body))).toEqual(input); return json(preview); }
      expect(path).toBe('/api/integrations/calendar/events/create');
      expect(JSON.parse(String(init?.body))).toEqual({ requestId, event: preview, consent: true });
      return json({ id: requestId.replace(/-/g, '') }, 201);
    });
    await f.api.signIn(user.email, 'password');
    expect(await f.api.calendarPreview(input)).toEqual(preview);
    expect(await f.api.calendarCreate(requestId, preview)).toEqual({ id: requestId.replace(/-/g, '') });
  });
});

describe('fresh sign-in preference boundary', () => {
  it('clears prior consent before issuing or persisting a new authenticated session', async () => {
    const sequence: string[] = [];
    const store: TokenStore = { read: async () => null, write: async () => { sequence.push('token'); }, clear: async () => {} };
    const fetcher = vi.fn(async () => { sequence.push('login'); return json({ user, ...pair(1) }); });
    const api = new BuddyApi('https://buddy.example', store, vi.fn(), fetcher as typeof fetch, async () => { sequence.push('preferences'); });
    await api.signIn(user.email, 'password');
    expect(sequence).toEqual(['preferences', 'login', 'token']);
  });
  it('does not issue a session when old preference cleanup fails', async () => {
    const store: TokenStore = { read: async () => null, write: vi.fn(async () => {}), clear: async () => {} };
    const fetcher = vi.fn(async () => json({ user, ...pair(1) }));
    const api = new BuddyApi('https://buddy.example', store, vi.fn(), fetcher as typeof fetch, async () => { throw Error('storage'); });
    await expect(api.signIn(user.email, 'password')).rejects.toThrow('Could not clear previous device preferences');
    expect(fetcher).not.toHaveBeenCalled(); expect(store.write).not.toHaveBeenCalled();
  });
  it('normal authenticated-session restoration does not clear preferences', async () => {
    const store: TokenStore = { read: async () => stored('previous'), write: async () => {}, clear: async () => {} };
    const cleanup = vi.fn(async () => {});
    const fetcher = vi.fn(async (url: string) => url.endsWith('/refresh') ? json(pair(2)) : json({ user }));
    const api = new BuddyApi('https://buddy.example', store, vi.fn(), fetcher as typeof fetch, cleanup);
    expect(await api.restore()).toEqual(user);
    expect(cleanup).not.toHaveBeenCalled();
  });
});


it('invalidates the authenticated session after unrecoverable preference persistence', async () => {
  const f = fixture(path => path.endsWith('/login') ? json({ user, ...pair(1) }) : json({}));
  await f.api.signIn(user.email, 'password');
  await f.api.invalidatePreferenceSession();
  expect(f.saved()).toBeNull();
  expect(f.expired).toHaveBeenCalledOnce();
  expect(f.fetcher.mock.calls.filter(([url]) => String(url).endsWith('/logout'))).toHaveLength(1);
});

describe('origin-bound restore and consent withdrawal',()=>{
  it.each(['legacy-secret',stored('foreign-secret','https://other.example'),JSON.stringify({v:2,origin:'https://buddy.example',token:42})])('discards unverifiable or foreign credential without any network request',async initial=>{
    const f=fixture(()=>{throw Error('network must not run');},initial);
    expect(await f.api.restore()).toBeNull();
    expect(f.saved()).toBeNull();
    expect(f.fetcher).not.toHaveBeenCalled();
    expect(f.expired).toHaveBeenCalledOnce();
  });
  it('never retries a memory turn after withdrawal during a delayed unauthorized response',async()=>{
    let reply!:(r:Response)=>void;
    const deferred=new Promise<Response>(resolve=>{reply=resolve;});
    const f=fixture((path)=>{
      if(path.endsWith('/login'))return json({user,...pair(1)});
      if(path.endsWith('/consent/revoke'))return new Response(null,{status:204});
      if(path.endsWith('/chat'))return deferred;
      throw Error('Unexpected retry');
    });
    await f.api.signIn(user.email,'password');
    const turn=f.api.chat({conversationId,requestId,message:'Recall tea',useMemory:true});
    const rejected=expect(turn).rejects.toThrow();
    await vi.waitFor(()=>expect(f.fetcher.mock.calls.some(([url])=>String(url).endsWith('/chat'))).toBe(true));
    const version=f.api.consentVersion('memory');
    await f.api.revokeConsent('memory');
    expect(f.api.consentVersion('memory')).toBe(version+1);
    reply(json({},401));
    await rejected;
    expect(f.fetcher.mock.calls.filter(([url])=>String(url).endsWith('/chat'))).toHaveLength(1);
    expect(f.fetcher.mock.calls.filter(([url])=>String(url).endsWith('/refresh'))).toHaveLength(0);
  });
});

it('does not allow a fresh scoped turn to race a pending server withdrawal',async()=>{
  let finish!:(res:Response)=>void;
  const response=new Promise<Response>(resolve=>{finish=resolve;});
  const f=fixture((path)=>{
    if(path.endsWith('/login'))return json({user,...pair(1)});
    if(path.endsWith('/consent/revoke'))return response;
    if(path.endsWith('/chat'))return json({run:{id:requestId,status:'completed',errorCode:null},message:null,replayed:false});
    throw Error('unexpected path');
  });
  await f.api.signIn(user.email,'password');
  const withdrawal=f.api.revokeConsent('actions');
  await expect(f.api.chat({conversationId,requestId,message:'Schedule',allowActions:true})).rejects.toThrow('Wait for consent');
  expect(f.fetcher.mock.calls.filter(([url])=>String(url).endsWith('/chat'))).toHaveLength(0);
  finish(new Response(null,{status:204}));await withdrawal;
  expect((await f.api.chat({conversationId,requestId,message:'Schedule',allowActions:true})).run.status).toBe('completed');
});
