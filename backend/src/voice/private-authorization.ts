import { createHash, createPublicKey, randomBytes, timingSafeEqual, verify, type KeyObject } from 'node:crypto';
import { unauthorized } from '../errors/http-error';

export const privateKinds = ['email', 'event', 'reminder', 'memory', 'alarm', 'call'] as const;
export type PrivateKind = typeof privateKinds[number];
export const privateScopes = [...privateKinds, 'alarm_edit'] as const;
export type PrivateScope = typeof privateScopes[number];
export interface PrivateRegistration { publicKey: string; scopes: PrivateScope[] }
export const PRIVATE_SECONDS = 120;
export const PRIVATE_TURNS = 8;
const hash = (s: string) => createHash('sha256').update(s).digest();
const fresh = () => randomBytes(32).toString('base64url');
const safeToken = /^[A-Za-z0-9_-]{43}$/;
const signatureFormat = /^[A-Za-z0-9_-]{8,144}$/;
export const privateProofMessage = (token: string, nonce: string) => 'buddy-private-voice-v1|' + token + '|' + nonce;

export function registrationKey(registration: PrivateRegistration): KeyObject {
  if (!registration.scopes.length || registration.scopes.length > privateScopes.length ||
    new Set(registration.scopes).size !== registration.scopes.length ||
    !registration.scopes.every(s => privateScopes.includes(s)) ||
    !/^[A-Za-z0-9_-]{80,160}$/.test(registration.publicKey)) throw unauthorized();
  try {
    const key = createPublicKey({ key: Buffer.from(registration.publicKey, 'base64url'), type: 'spki', format: 'der' });
    if (key.asymmetricKeyType !== 'ec' || key.asymmetricKeyDetails?.namedCurve !== 'prime256v1' ||
      key.export({ type: 'spki', format: 'der' }).toString('base64url') !== registration.publicKey) throw unauthorized();
    return key;
  } catch { throw unauthorized(); }
}

/** Registered by an ordinarily authenticated account at arming, not by a
 * locked bearer. Signature proves possession of that registered key; Android
 * enforces auth-per-use in the native client (not remote key attestation). */
export class PrivateVoiceAuthorization {
  readonly scopes: ReadonlySet<PrivateKind>;
  readonly alarmEdits: boolean;
  private readonly key: KeyObject;
  private pending?: { nonce: string; until: number };
  private session?: { digest: Buffer; until: number };
  private attempts = 0;
  constructor(registration: PrivateRegistration) {
    this.key = registrationKey(registration);
    this.scopes = new Set(registration.scopes.filter((s): s is PrivateKind => s !== 'alarm_edit'));
    this.alarmEdits = registration.scopes.includes('alarm_edit');
  }
  clear() { this.pending = undefined; this.session = undefined; }
  challenge(now: number, leaseExpiry: number) {
    this.clear();
    if (now >= leaseExpiry || this.attempts >= 12) throw unauthorized();
    this.attempts++;
    const nonce = fresh();
    this.pending = { nonce, until: Math.min(leaseExpiry, now + 60_000) };
    return { nonce, expiresInSeconds: Math.floor((this.pending.until - now) / 1000) };
  }
  authorize(parent: string, nonce: string, proof: string, now: number, leaseExpiry: number) {
    const pending = this.pending;
    this.pending = undefined; this.session = undefined;
    if (!pending || pending.nonce !== nonce || now >= pending.until || now >= leaseExpiry ||
      !safeToken.test(nonce) || !signatureFormat.test(proof)) throw unauthorized();
    let valid = false;
    try { valid = verify('sha256', Buffer.from(privateProofMessage(parent, nonce)), this.key, Buffer.from(proof, 'base64url')); }
    catch { /* invalid proof */ }
    if (!valid) throw unauthorized();
    const token = fresh();
    this.session = { digest: hash(token), until: Math.min(leaseExpiry, now + PRIVATE_SECONDS * 1000) };
    return { token, expiresInSeconds: Math.floor((this.session.until - now) / 1000) };
  }
  valid(token: string, now: number) {
    const session = this.session;
    if (!session || now >= session.until || !safeToken.test(token)) return false;
    return timingSafeEqual(session.digest, hash(token));
  }
  engaged() { return !!this.pending || !!this.session; }
  live(now: number) { return !!this.session && now < this.session.until; }
}
