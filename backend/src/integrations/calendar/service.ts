import { disableBriefingSource, cancelBriefingProposals } from '../../briefings/repository';
import { and, eq, gt, isNull, lte } from 'drizzle-orm';
import { getDatabase, type Database, type Transaction } from '../../db/client';
import { calendarConnections, calendarOAuthAttempts, calendarActionClaims, approvals, users } from '../../db/schema';
import { HttpError } from '../../errors/http-error';
import { GoogleGrantRevoked } from '../google/oauth-client';
import { decrypt, encrypt, hash, secret, type GoogleConfig } from '../google/config';
import { calendarConfig, requireCalendarConfig, calendarWritesEnabled } from './config';
import { CalendarClient, validateWindow, type AlarmEventState } from './client';
import { buildManualEvent, validateEvent, type EventInput, type ManualEventInput } from './event';
import {actionFingerprint,semanticActionIdentity} from '../../approvals/actions';
import {equivalentApproval,equivalentCalendarClaim} from '../../approvals/identity-repository';
import { parseLockedEvent } from '../../voice/locked-tools';

const expiry = () => new Date(Date.now() + 10 * 60 * 1000);
const invalid = () => new HttpError(400, 'Invalid or expired Calendar connection attempt. Start again.');
const notConnected = () => new HttpError(409, 'Connect Calendar first.');
const context = (userId: string, field: string) => 'buddy:calendar:v1:' + userId + ':' + field;
async function lockUser(tx: Transaction, userId: string) {
  const [user] = await tx.select({ id: users.id }).from(users).where(eq(users.id, userId)).for('update');
  if (!user) throw new HttpError(401, 'Authentication required.');
}

export class CalendarService {
  constructor(private readonly database: () => Database = getDatabase,
    private readonly configuration: () => GoogleConfig = requireCalendarConfig,
    private readonly clientFactory: (cfg: GoogleConfig, writeAccess?: boolean) => CalendarClient = (cfg, writeAccess) => new CalendarClient(cfg, fetch, writeAccess),
    private readonly enabled: () => boolean = () => calendarConfig() !== null,
    private readonly writesEnabled: () => boolean = calendarWritesEnabled) {}
  async currentConnection(userId:string) {
    const [row]=await this.database().select({id:calendarConnections.connectionId}).from(calendarConnections).where(eq(calendarConnections.userId,userId));
    return row?.id??null;
  }
  async status(userId: string): Promise<{ configured: boolean; connected: boolean; writeAvailable?: boolean; writeAccess?: boolean }> {
    if (!this.enabled()) return { configured: false, connected: false };
    const [connection] = await this.database().select({ id: calendarConnections.userId, writeAccess: calendarConnections.writeAccess }).from(calendarConnections).where(eq(calendarConnections.userId, userId));
    return { configured: true, connected: !!connection, writeAvailable: this.writesEnabled(), writeAccess: this.writesEnabled() && !!connection?.writeAccess };
  }
  async start(userId: string, writeAccess = false) {
    if (writeAccess && !this.writesEnabled()) throw new HttpError(403, 'Calendar writing is disabled.');
    const cfg = this.configuration();
    const state = secret(), verifier = secret();
    await this.database().transaction(async tx => {
      await lockUser(tx, userId);
      const [connected] = await tx.select({ id: calendarConnections.userId }).from(calendarConnections).where(eq(calendarConnections.userId, userId));
      if (connected) throw new HttpError(409, 'Disconnect the existing Calendar account first.');
      await tx.delete(calendarOAuthAttempts).where(lte(calendarOAuthAttempts.expiresAt, new Date()));
      const values = { userId, writeAccess, stateHash: hash(state), verifier: encrypt(cfg.key, verifier, context(userId, 'verifier')), expiresAt: expiry(), code: null, proofHash: null };
      await tx.insert(calendarOAuthAttempts).values(values).onConflictDoUpdate({ target: calendarOAuthAttempts.userId, set: values });
    });
    return { authorizationUrl: this.clientFactory(cfg, writeAccess).authorizationUrl(state, verifier) };
  }
  async callback(state: string, code: string) {
    const cfg = this.configuration(), db = this.database();
    const proof = secret();
    const [attempt] = await db.select({ userId: calendarOAuthAttempts.userId }).from(calendarOAuthAttempts)
      .where(and(eq(calendarOAuthAttempts.stateHash, hash(state)), gt(calendarOAuthAttempts.expiresAt, new Date()), isNull(calendarOAuthAttempts.proofHash)));
    if (!attempt) throw invalid();
    // Store the short-lived authorization code, not Google tokens. Exchange only after browser proof.
    const [updated] = await db.update(calendarOAuthAttempts).set({
      code: encrypt(cfg.key, code, context(attempt.userId, 'code')), proofHash: hash(proof)
    }).where(and(eq(calendarOAuthAttempts.stateHash, hash(state)), gt(calendarOAuthAttempts.expiresAt, new Date()), isNull(calendarOAuthAttempts.proofHash))).returning({ userId: calendarOAuthAttempts.userId });
    if (!updated) throw invalid();
    return proof;
  }
  async complete(userId: string, proof: string) {
    const cfg = this.configuration();
    const result = await this.database().transaction(async tx => {
      await lockUser(tx, userId);
      const [attempt] = await tx.delete(calendarOAuthAttempts).where(and(eq(calendarOAuthAttempts.userId, userId),
        eq(calendarOAuthAttempts.proofHash, hash(proof)), gt(calendarOAuthAttempts.expiresAt, new Date()))).returning();
      if (!attempt?.code) return invalid();
      if (attempt.writeAccess && !this.writesEnabled()) return new HttpError(403, 'Calendar writing is disabled.');
      const client = this.clientFactory(cfg, attempt.writeAccess);
      let refresh: string | undefined;
      try {
        const pair = await client.exchange(decrypt(cfg.key, attempt.code, context(userId, 'code')), decrypt(cfg.key, attempt.verifier, context(userId, 'verifier')));
        refresh = pair.refresh;
        await disableBriefingSource(tx,userId,'calendar');
        await tx.insert(calendarConnections).values({ userId, writeAccess: attempt.writeAccess, refreshToken: encrypt(cfg.key, refresh, context(userId, 'refresh')) });
        return { connected: true };
      } catch (e) {
        if (refresh) await client.revoke(refresh);
        // Commit consumption even on network failure; never replay an authorization code.
        if (e instanceof HttpError) return e;
        return new HttpError(502, 'Calendar connection failed. Start again.');
      }
    });
    if (result instanceof Error) throw result;
    return result;
  }
  async disconnect(userId: string) {
    return this.database().transaction(async tx => {
      await lockUser(tx, userId);
      await tx.delete(calendarOAuthAttempts).where(eq(calendarOAuthAttempts.userId, userId));
      // Disable only the revoked source; the other source can keep its consent and schedule.
      await disableBriefingSource(tx, userId, 'calendar');
      const [connection] = await tx.delete(calendarConnections).where(eq(calendarConnections.userId, userId)).returning();
      if (!connection) return { disconnected: true, revoked: true };
      let revoked = false;
      try { const cfg = this.configuration(); revoked = await this.clientFactory(cfg).revoke(decrypt(cfg.key, connection.refreshToken, context(userId, 'refresh'))); } catch { /* local disconnect still succeeds */ }
      return { disconnected: true, revoked };
    });
  }
  private async access(userId: string, signal?: AbortSignal) {
    const cfg = this.configuration();
    const result = await this.database().transaction(async tx => {
      await lockUser(tx, userId);
      const [connection] = await tx.select().from(calendarConnections).where(eq(calendarConnections.userId, userId));
      if (!connection) throw notConnected();
      const client = this.clientFactory(cfg, connection.writeAccess);
      let pair;
      try{pair=await client.refresh(decrypt(cfg.key,connection.refreshToken,context(userId,'refresh')),signal);}
      catch(error){
        if(!(error instanceof GoogleGrantRevoked))throw error;
        // Preserve current source preference for truthful partial briefing
        // status, but invalidate the revoked connection and scoped proposals.
        await cancelBriefingProposals(tx,userId,new Date());
        await tx.delete(calendarConnections).where(eq(calendarConnections.userId,userId));
        return null;
      }
      if (pair.refresh) await tx.update(calendarConnections).set({ refreshToken: encrypt(cfg.key, pair.refresh, context(userId, 'refresh')) }).where(eq(calendarConnections.userId, userId));
      return { client, token: pair.access, connectionId:connection.connectionId };
    });
    if(!result)throw new GoogleGrantRevoked();
    return result;
  }
  // Called only while holding the owner lock. Disconnect/reconnect
  // cannot race insertion; the preview is bound to the exact authorized connection.
  async createApproved(tx: Transaction, userId: string, approvalId: string, event: EventInput, now: Date, authorization?: { signal: AbortSignal; check: (tx?: Transaction) => Promise<void> }, onDispatch?:()=>void) {
    if (!this.writesEnabled()) throw new HttpError(403, 'Calendar writing is disabled.');
    validateEvent(event, now);
    const [connection] = await tx.select().from(calendarConnections).where(eq(calendarConnections.userId, userId));
    if (!connection?.writeAccess || connection.connectionId !== event.connectionId) throw notConnected();
    const action={kind:'calendar_create' as const,...event};
    if(await equivalentCalendarClaim(tx,userId,action,approvalId))throw new HttpError(409,'An equivalent Calendar action already exists.');
    const cfg = this.configuration(), client = this.clientFactory(cfg, true);
    const deadline = AbortSignal.timeout(15000);
    const signal = authorization ? AbortSignal.any([deadline, authorization.signal]) : deadline;
    await authorization?.check(tx);
    signal.throwIfAborted();
    let pair;
    try{pair=await client.refresh(decrypt(cfg.key,connection.refreshToken,context(userId,'refresh')),signal);}
    catch(error){
      if(!(error instanceof GoogleGrantRevoked))throw error;
      await cancelBriefingProposals(tx,userId,new Date());
      await tx.delete(calendarConnections).where(eq(calendarConnections.userId,userId));
      return null;
    }
    if (pair.refresh) await tx.update(calendarConnections).set({ refreshToken: encrypt(cfg.key, pair.refresh, context(userId, 'refresh')) }).where(eq(calendarConnections.userId, userId));
    // Persist a rotated refresh token even if insertion times out or its response is invalid.
    try {
      await authorization?.check(tx);
      signal.throwIfAborted();
      onDispatch?.();
      return await client.create(pair.access, approvalId, event, new Date(), signal);
    } catch { return null; }
  }
  async previewVoice(userId: string, text: string, timezone: string, now: Date) {
    if (!this.enabled() || !this.writesEnabled()) throw new HttpError(403, 'Calendar writing is disabled.');
    const [connection] = await this.database().select({ connectionId: calendarConnections.connectionId, writeAccess: calendarConnections.writeAccess })
      .from(calendarConnections).where(eq(calendarConnections.userId, userId));
    if (!connection?.writeAccess) throw notConnected();
    return parseLockedEvent(text, now, timezone, connection.connectionId);
  }
  private async createDirect(userId:string,requestId:string,event:EventInput,authorization?:{signal:AbortSignal;check:(tx?:Transaction)=>Promise<void>}){
    const action={kind:'calendar_create' as const,...event};
    const exact=actionFingerprint(requestId,userId,requestId,action);
    const identity=semanticActionIdentity(userId,action)!;
    const reserved=await this.database().transaction(async tx=>{
      await lockUser(tx,userId);
      await authorization?.check(tx);
      authorization?.signal.throwIfAborted();
      const [connection]=await tx.select().from(calendarConnections).where(eq(calendarConnections.userId,userId));
      if(!this.writesEnabled()||!connection?.writeAccess||connection.connectionId!==event.connectionId)throw notConnected();
      const [old]=await tx.select().from(calendarActionClaims).where(and(eq(calendarActionClaims.userId,userId),eq(calendarActionClaims.id,requestId)));
      if(old){
        if(old.exact!==exact)throw new HttpError(409,'Calendar request ID already used with different input.');
        return {claimed:false,result:old.resultId};
      }
      validateEvent(event,new Date());
      const [existingApproval]=await tx.select({id:approvals.id}).from(approvals).where(and(eq(approvals.userId,userId),eq(approvals.id,requestId)));
      if(existingApproval)throw new HttpError(409,'Calendar request ID belongs to an approval.');
      if(await equivalentApproval(tx,userId,action,false)||await equivalentCalendarClaim(tx,userId,action))throw new HttpError(409,'An equivalent Calendar action already exists; check Calendar.');
      await tx.insert(calendarActionClaims).values({userId,id:requestId,identity,exact,eventEnd:new Date(event.end)});
      return {claimed:true,result:null};
    });
    if(!reserved.claimed){
      if(reserved.result)return {id:reserved.result.replace(/-/g,'')};
      throw new HttpError(502,'Calendar creation not confirmed. Check Google Calendar before trying again.');
    }
    let dispatched=false;
    try{
      const result=await this.database().transaction(async tx=>{
        await lockUser(tx,userId);
        const result=await this.createApproved(tx,userId,requestId,event,new Date(),authorization,()=>{dispatched=true;});
        if(result)await tx.update(calendarActionClaims).set({resultId:result}).where(and(eq(calendarActionClaims.userId,userId),eq(calendarActionClaims.id,requestId)));
        return result;
      });
      if(result)return {id:result.replace(/-/g,'')};
    }catch{/* Keep uncertain dispatch claims; known pre-dispatch failure can be released. */}
    if(!dispatched)await this.database().delete(calendarActionClaims).where(and(eq(calendarActionClaims.userId,userId),eq(calendarActionClaims.id,requestId)));
    throw new HttpError(502,'Calendar creation not confirmed. Check Google Calendar before trying again.');
  }
  async createVoice(userId: string, requestId: string, event: EventInput, authorization: { signal: AbortSignal; check: (tx?: Transaction) => Promise<void> }) {
    return this.createDirect(userId,requestId,event,authorization);
  }
  async previewManual(userId: string, input: ManualEventInput, now = new Date()) {
    if (!this.writesEnabled()) throw new HttpError(403, 'Calendar writing is disabled.');
    const [connection] = await this.database().select().from(calendarConnections).where(eq(calendarConnections.userId, userId));
    if (!connection?.writeAccess) throw notConnected();
    return buildManualEvent(input, connection.connectionId, now);
  }
  // The form is an explicit user action, not an agent/tool call. Its request UUID
  // also determines the provider event ID; ambiguous inserts are not retried.
  async createManual(userId: string, requestId: string, event: EventInput) {
    return this.createDirect(userId,requestId,event);
  }
  async list(userId: string, from: Date, to: Date, pageToken?: string, signal?: AbortSignal) {
    const { connectionId: _, ...result } = await this.listBound(userId, from, to, pageToken, signal);
    return result;
  }
  async listBound(userId: string, from: Date, to: Date, pageToken?: string, signal?: AbortSignal) {
    validateWindow(from, to);
    const { client, token,connectionId } = await this.access(userId, signal);
    if(await this.currentConnection(userId)!==connectionId)throw notConnected();
    const result=await client.list(token, from, to, pageToken, signal);
    if(await this.currentConnection(userId)!==connectionId)throw notConnected();
    return { ...result, connectionId };
  }
  async alarmChanges(userId: string, expected: string, ids: string[], signal: AbortSignal) {
    const changed = { connectionId: expected, status: 'connection_changed' as const, items: [] };
    const unavailable = { connectionId: expected, status: 'unavailable' as const, items: [] };
    if (!this.enabled()) return unavailable;
    if (await this.currentConnection(userId) !== expected) return changed;
    try {
      const {client, token, connectionId} = await this.access(userId, signal);
      if (connectionId !== expected || await this.currentConnection(userId) !== expected) return changed;
      const items: AlarmEventState[] = [];
      for (let offset = 0; offset < ids.length; offset += 4) {
        if (signal.aborted) break;
        if (await this.currentConnection(userId) !== expected) return changed;
        items.push(...await Promise.all(ids.slice(offset, offset + 4).map(id => client.alarmState(token,id,signal))));
      }
      if (await this.currentConnection(userId) !== expected) return changed;
      return { connectionId: expected, status: 'available' as const, items };
    } catch {
      return await this.currentConnection(userId) !== expected ? changed : unavailable;
    }
  }
}
