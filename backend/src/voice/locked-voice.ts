import { createHash, randomBytes } from 'node:crypto';
import { createAIProvider } from '../ai/provider.factory';
import type { AIMessage, AIProvider } from '../ai/types';
import { HttpError, unauthorized } from '../errors/http-error';
import { isActiveSession } from '../services/session.service';

const MAX_SESSIONS = 1000;
const MAX_TURNS = 12;
const hash = (token: string) => createHash('sha256').update(token).digest('hex');
const tokenPattern = /^[A-Za-z0-9_-]{43}$/;
const unlockReply = 'Please unlock Buddy to use personal information or perform an action.';

export interface VoiceLeaseOptions { autoRearm: boolean; minutes: number; chargingOnly: boolean }
const defaultOptions: VoiceLeaseOptions = { autoRearm: false, minutes: 15, chargingOnly: false };
export function validVoiceLease(options: VoiceLeaseOptions): boolean {
  return options.autoRearm
    ? (options.chargingOnly ? [15, 60, 240] : [15, 30]).includes(options.minutes)
    : options.minutes === 15;
}
interface Lease {
  owner: string; family: string; expires: number; turns: number; conversationTurns: number; maxTurns: number; resets: number; autoRearm: boolean; busy: boolean; history: AIMessage[]; timer?: ReturnType<typeof setTimeout>; abort?: AbortController;
}

export function requiresUnlock(text: string): boolean {
  return /\b(?:my|our|someone.s)\s+(?:[\w-]+\s+){0,2}(?:emails?|gmails?|mail|inbox|calendar|schedule|events?|appointments?|contacts?|messages?|passwords?|accounts?|resume|applications?|briefing|memories|data|files?)\b/i.test(text) ||
    /^(?:(?:hey )?buddy[,: ]+)?(?:(?:can|could|would) you\s+)?(?:please\s+)?(?:call|dial|text|email|send|forward|delete|schedule|book|remind|set|cancel|change|apply|submit|monitor|track|open|read|summari[sz]e|summeri[sz]e)\b/i.test(text);
}

/** Ephemeral, purpose-limited bearer grants. No chat repository, tools, memory,
 * Google credentials or general API access. A restart invalidates all grants. */
export class LockedVoiceService {
  private readonly leases = new Map<string, Lease>();
  constructor(
    private readonly provider: () => AIProvider = createAIProvider,
    private readonly active: (owner: string, family: string) => Promise<boolean> = isActiveSession,
    private readonly now: () => number = Date.now
  ) {}
  private remove(key: string) {
    const lease = this.leases.get(key);
    if (!lease) return;
    this.leases.delete(key);
    if (lease.timer) clearTimeout(lease.timer);
    lease.abort?.abort();
    lease.history = [];
  }
  private sweep() {
    for (const [key, lease] of this.leases) if (lease.expires <= this.now()) this.remove(key);
  }
  issue(owner: string, family: string, options = defaultOptions) {
    if (!validVoiceLease(options)) throw new HttpError(400, 'Invalid voice duration.');
    const ttl = options.minutes * 60_000;
    const maxTurns = options.autoRearm ? Math.min(120, options.minutes * 2) : MAX_TURNS;
    this.sweep();
    // Only one public voice lease per account. A new arm replaces the old one.
    for (const [key, lease] of this.leases) if (lease.owner === owner) this.remove(key);
    if (this.leases.size >= MAX_SESSIONS) throw new HttpError(429, 'Voice capacity reached.');
    const token = randomBytes(32).toString('base64url');
    const key = hash(token);
    const timer = setTimeout(() => this.remove(key), ttl);
    timer.unref();
    this.leases.set(key, { owner, family, expires: this.now() + ttl, turns: 0, conversationTurns: 0, maxTurns, resets: 0, autoRearm: options.autoRearm, busy: false, history: [], timer });
    return { token, expiresInSeconds: ttl / 1000 };
  }
  revoke(token: string) {
    if (tokenPattern.test(token)) this.remove(hash(token));
  }
  async resetConversation(token: string): Promise<void> {
    this.sweep();
    const key = tokenPattern.test(token) ? hash(token) : '';
    const lease = this.leases.get(key);
    if (!lease || !lease.autoRearm) throw unauthorized();
    if (lease.busy || lease.turns >= lease.maxTurns || lease.resets >= 120) throw new HttpError(429, 'Voice session limit reached.');
    lease.busy = true;
    try {
      if (!await this.active(lease.owner, lease.family) || this.leases.get(key) !== lease || lease.expires <= this.now()) {
        this.remove(key); throw unauthorized();
      }
      lease.history = [];
      lease.conversationTurns = 0;
      lease.resets++;
    } finally { lease.busy = false; }
  }
  async answer(token: string, question: string): Promise<string> {
    this.sweep();
    const key = tokenPattern.test(token) ? hash(token) : '';
    const lease = this.leases.get(key);
    if (!lease || lease.expires <= this.now()) throw unauthorized();
    if (lease.busy || lease.turns >= lease.maxTurns || lease.conversationTurns >= MAX_TURNS) throw new HttpError(429, 'Voice session limit reached.');
    lease.busy = true;
    lease.turns++;
    lease.conversationTurns++;
    const current = () => this.leases.get(key) === lease && lease.expires > this.now();
    try {
      if (!await this.active(lease.owner, lease.family) || !current()) { this.remove(key); throw unauthorized(); }
      if (requiresUnlock(question)) return unlockReply;
      const userMessage: AIMessage = { role: 'user', content: question };
      const controller = new AbortController();
      lease.abort = controller;
      const response = await this.provider().generate({
        messages: [{ role: 'system', content: 'You are Buddy in a public voice conversation. Answer general knowledge questions concisely in plain spoken language, in at most three short sentences. You have no account data, personal context, tools or live web access. Never claim to have performed an action. Ask the user to unlock Buddy for personal tasks, and say when you do not know current information. Do not request private details.' }, ...lease.history, userMessage],
        tools: [], signal: AbortSignal.any([controller.signal, AbortSignal.timeout(15_000)])
      });
      if (!current() || !await this.active(lease.owner, lease.family) || !current()) { this.remove(key); throw unauthorized(); }
      if (response.toolCalls.length) return unlockReply;
      const reply = response.content.replace(/https?:\/\/\S+/g, '').replace(/[\p{Cc}\p{Cf}]+/gu, ' ').replace(/[*#`_]/g, '').trim().slice(0, 700);
      if (!reply) throw new HttpError(503, 'Voice answer unavailable.');
      lease.history = [...lease.history, userMessage, { role: 'assistant' as const, content: reply, toolCalls: [] }].slice(-4);
      return reply;
    } finally { lease.abort = undefined; lease.busy = false; }
  }
}
