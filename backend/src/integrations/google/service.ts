import { oldestUnreadBatch, type IncrementalCursor } from '../gmail-digest/incremental';
import { createHash,randomUUID } from 'node:crypto';
import { exactSender,matchesHeaders } from '../gmail-digest/filters';
import { inboxQuery,scanInboxPages, type InboxWindow } from '../gmail-digest/scan';
import { disableBriefingSource, cancelBriefingProposals } from '../../briefings/repository';
import { and, eq, gt, isNull, lte, inArray } from 'drizzle-orm';
import { getDatabase, type Database, type Transaction } from '../../db/client';
import { agentRuns, agentToolContexts, conversations, emailAnalysisRequests, gmailBriefingCheckpoints, gmailBriefingReviewed, googleConnections, googleOAuthAttempts, users } from '../../db/schema';
import { HttpError } from '../../errors/http-error';
import { decrypt, encrypt, googleConfig, hash, requireGoogleConfig, secret, type GoogleConfig } from './config';
import { GoogleClient } from './client';
import { GoogleGrantRevoked, GoogleRequestError } from './oauth-client';

const expiry = () => new Date(Date.now() + 10 * 60 * 1000);
const invalid = () => new HttpError(400, 'Invalid or expired Google connection attempt. Start again.');
const context = (userId: string, field: string) => 'buddy:google:v1:' + userId + ':' + field;
async function lockUser(tx: Transaction, userId: string) {
  const [user] = await tx.select({ id: users.id }).from(users).where(eq(users.id, userId)).for('update');
  if (!user) throw new HttpError(401, 'Authentication required.');
}

export class GoogleService {
  constructor(private readonly database: () => Database = getDatabase,
    private readonly configuration: () => GoogleConfig = requireGoogleConfig,
    private readonly clientFactory: (cfg: GoogleConfig) => GoogleClient = cfg => new GoogleClient(cfg),
    private readonly enabled: () => boolean = () => googleConfig() !== null) {}
  async status(userId: string) {
    if (!this.enabled()) return { configured: false, connected: false, email: null };
    const [connection] = await this.database().select({ email: googleConnections.email, bindingId: googleConnections.bindingId }).from(googleConnections).where(eq(googleConnections.userId, userId));
    return { configured: true, connected: !!connection?.bindingId, email: connection?.email ?? null, ...(connection && !connection.bindingId ? { reconnectRequired: true } : {}) };
  }
  async currentBinding(userId: string) {
    if (!this.enabled()) return null;
    const [connection] = await this.database().select({ bindingId: googleConnections.bindingId }).from(googleConnections).where(eq(googleConnections.userId, userId));
    return connection?.bindingId ?? null;
  }
  async start(userId: string, intendedEmail: string) {
    if (!exactSender(intendedEmail)) throw new HttpError(400, 'Enter the exact secondary Google account email.');
    intendedEmail = intendedEmail.toLowerCase();
    const cfg = this.configuration();
    const state = secret(), verifier = secret();
    await this.database().transaction(async tx => {
      await lockUser(tx, userId);
      const [connected] = await tx.select({ id: googleConnections.userId }).from(googleConnections).where(eq(googleConnections.userId, userId));
      if (connected) throw new HttpError(409, 'Disconnect the existing Google account first.');
      await tx.delete(googleOAuthAttempts).where(lte(googleOAuthAttempts.expiresAt, new Date()));
      const values = { userId, intendedEmail, stateHash: hash(state), verifier: encrypt(cfg.key, verifier, context(userId, 'verifier')), expiresAt: expiry(), code: null, proofHash: null };
      await tx.insert(googleOAuthAttempts).values(values).onConflictDoUpdate({ target: googleOAuthAttempts.userId, set: values });
    });
    return { authorizationUrl: this.clientFactory(cfg).authorizationUrl(state, verifier, intendedEmail) };
  }
  async callback(state: string, code: string) {
    const cfg = this.configuration(), db = this.database();
    const proof = secret();
    const [attempt] = await db.select({ userId: googleOAuthAttempts.userId }).from(googleOAuthAttempts)
      .where(and(eq(googleOAuthAttempts.stateHash, hash(state)), gt(googleOAuthAttempts.expiresAt, new Date()), isNull(googleOAuthAttempts.proofHash)));
    if (!attempt) throw invalid();
    // Store the short-lived authorization code, not Google tokens. Exchange only after browser proof.
    const [updated] = await db.update(googleOAuthAttempts).set({
      code: encrypt(cfg.key, code, context(attempt.userId, 'code')), proofHash: hash(proof)
    }).where(and(eq(googleOAuthAttempts.stateHash, hash(state)), gt(googleOAuthAttempts.expiresAt, new Date()), isNull(googleOAuthAttempts.proofHash))).returning({ userId: googleOAuthAttempts.userId });
    if (!updated) throw invalid();
    return proof;
  }
  async complete(userId: string, proof: string) {
    const cfg = this.configuration(), client = this.clientFactory(cfg);
    const result = await this.database().transaction(async tx => {
      await lockUser(tx, userId);
      const [attempt] = await tx.delete(googleOAuthAttempts).where(and(eq(googleOAuthAttempts.userId, userId),
        eq(googleOAuthAttempts.proofHash, hash(proof)), gt(googleOAuthAttempts.expiresAt, new Date()))).returning();
      if (!attempt?.code || !attempt.intendedEmail) return invalid();
      let refresh: string | undefined;
      try {
        const pair = await client.exchange(decrypt(cfg.key, attempt.code, context(userId, 'code')), decrypt(cfg.key, attempt.verifier, context(userId, 'verifier')));
        refresh = pair.refresh;
        const { emailAddress: email } = await client.profile(pair.access);
        if (email.toLowerCase() !== attempt.intendedEmail)
          throw new HttpError(409, 'The Google account does not match your explicitly selected secondary address. Start again.');
        const bindingId = randomUUID();
        // Source consent is bound to the previous account, never inherited.
        await disableBriefingSource(tx,userId,'gmail');
        await tx.insert(googleConnections).values({ userId, bindingId, refreshToken: encrypt(cfg.key, refresh, context(userId, 'refresh:' + bindingId)), email });
        return { connected: true, email };
      } catch (e) {
        if (refresh) await client.revoke(refresh);
        // Commit consumption even on network failure; never replay an authorization code.
        if (e instanceof HttpError) return e;
        return new HttpError(502, 'Google connection failed. Start again.');
      }
    });
    if (result instanceof Error) throw result;
    return result;
  }
  async disconnect(userId: string) {
    return this.database().transaction(async tx => {
      await lockUser(tx, userId);
      await tx.delete(googleOAuthAttempts).where(eq(googleOAuthAttempts.userId, userId));
      await disableBriefingSource(tx, userId, 'gmail');
      // Pending email-analysis previews and local Gmail cursors cannot survive an
      // account switch. Old chat history remains under its original owner.
      await tx.delete(emailAnalysisRequests).where(and(eq(emailAnalysisRequests.userId, userId), isNull(emailAnalysisRequests.consentedAt)));
      await tx.delete(agentToolContexts).where(inArray(agentToolContexts.runId, tx.select({ id: agentRuns.id }).from(agentRuns)
        .innerJoin(conversations, eq(agentRuns.conversationId, conversations.id)).where(eq(conversations.userId, userId))));
      const [connection] = await tx.delete(googleConnections).where(eq(googleConnections.userId, userId)).returning();
      if (!connection) return { disconnected: true, revoked: true };
      let revoked = false;
      try { const cfg = this.configuration(); revoked = await this.clientFactory(cfg).revoke(decrypt(cfg.key, connection.refreshToken, context(userId, connection.bindingId ? 'refresh:' + connection.bindingId : 'refresh'))); } catch { /* local disconnect still succeeds even when OAuth config is missing */ }
      return { disconnected: true, revoked };
    });
  }
  private async access(userId: string, signal?: AbortSignal, expectedBinding?: string) {
    const cfg = this.configuration(), client = this.clientFactory(cfg);
    const token = await this.database().transaction(async tx => {
      await lockUser(tx, userId);
      const [connection] = await tx.select().from(googleConnections).where(eq(googleConnections.userId, userId));
      if (!connection?.bindingId || (expectedBinding && connection.bindingId !== expectedBinding))
        throw new HttpError(409, 'Connect the intended secondary Gmail account again. No messages were accessed.');
      let pair;
      try { pair = await client.refresh(decrypt(cfg.key, connection.refreshToken, context(userId, 'refresh:' + connection.bindingId)), signal); }
      catch (error) {
        if (!(error instanceof GoogleGrantRevoked)) throw error;
        // Erase the invalid credential and its binding-scoped processing state.
        // Keep saved source preference for truthful unavailable status; explicit
        // new secondary-account OAuth is required before any further access.
        await tx.delete(emailAnalysisRequests).where(and(eq(emailAnalysisRequests.userId,userId),isNull(emailAnalysisRequests.consentedAt)));
        await tx.delete(agentToolContexts).where(inArray(agentToolContexts.runId,tx.select({id:agentRuns.id}).from(agentRuns).innerJoin(conversations,eq(conversations.id,agentRuns.conversationId)).where(eq(conversations.userId,userId))));
        await tx.delete(gmailBriefingReviewed).where(eq(gmailBriefingReviewed.userId,userId));
        await tx.delete(gmailBriefingCheckpoints).where(eq(gmailBriefingCheckpoints.userId,userId));
        await cancelBriefingProposals(tx,userId,new Date());
        await tx.delete(googleConnections).where(eq(googleConnections.userId,userId));
        return null;
      }
      if (pair.refresh) await tx.update(googleConnections).set({ refreshToken: encrypt(cfg.key, pair.refresh, context(userId, 'refresh:' + connection.bindingId)) }).where(eq(googleConnections.userId, userId));
      return { access: pair.access, bindingId: connection.bindingId };
    });
    if (!token) throw new GoogleGrantRevoked();
    return { client, token: token.access, bindingId: token.bindingId };
  }
  async scanInbox(userId: string, window: InboxWindow, parent?: AbortSignal, beforePage?: () => Promise<boolean>) {
    const deadline = AbortSignal.timeout(window.aggregate || window.oldestUnread ? 32_000 : 12000);
    const signal = parent ? AbortSignal.any([parent, deadline]) : deadline;
    if (beforePage && !await beforePage()) throw new Error('Digest authorization invalidated');
    signal.throwIfAborted();
    const { client, token, bindingId } = await this.access(userId, signal, window.expectedBinding);
    const authorized = async () => {
      const [current] = await this.database().select({ bindingId: googleConnections.bindingId }).from(googleConnections).where(eq(googleConnections.userId, userId));
      return current?.bindingId === bindingId && (!beforePage || await beforePage());
    };
    if(window.oldestUnread){
      // A user-requested historical search has its own fixed scope, unlike
      // scheduled reconciliation. Explicit new searches can revisit old mail;
      // continuation deduplicates within this search without sharing a ledger.
      inboxQuery(window);
      if(!window.unreadOnly)throw new HttpError(400,'Oldest unread search requires unread scope.');
      const from=Math.floor(+window.from/1000),to=Math.floor(+window.to/1000),limit=Math.min(window.limit??10,window.presentationLimit??25);
      const preceding=window.cursor?.oldest;
      if(preceding&&(preceding.start<from||preceding.start>=to||preceding.end!==to))throw new HttpError(409,'Invalid unread continuation.');
      const reviewed=new Set(window.cursor?.reviewedHashes??[]);
      if(reviewed.size>64000||[...reviewed].some(h=>!/^\w{64}$/.test(h)))throw new HttpError(409,'Unread continuation limit reached. Start another explicit range.');
      const digestId=(id:string)=>createHash('sha256').update(bindingId+':'+id).digest('hex');
      const guard=async()=>{signal.throwIfAborted();if(!await authorized())throw new HttpError(409,'Gmail authorization changed.');};
      const batch=await oldestUnreadBatch({
        list:async(start,end,count,pageToken)=>{
          await guard();
          const query='in:inbox is:unread '+(start?'after:'+(start-1)+' ':'')+'before:'+end+
            (window.filters?.sender?' from:'+window.filters.sender.toLowerCase():'')+(window.filters?.subject?' subject:"'+window.filters.subject+'"':'');
          return client.listIds(token,query,count,pageToken,signal);
        },
        known:async ids=>new Set(ids.filter(id=>reviewed.has(digestId(id)))),
        read:async ids=>{
          const items=[];
          for(let i=0;i<ids.length;i+=5){
            await guard();items.push(...await Promise.all(ids.slice(i,i+5).map(id=>client.read(token,id,signal,true))));
          }
          return items.sort((a,b)=>(a.internalDate??Date.parse(a.date))-(b.internalDate??Date.parse(b.date)));
        }
      },new Date(to*1000),limit,preceding??{start:from,end:to});
      await guard();
      if(batch.cursor.start>(preceding?.start??from))reviewed.clear();
      if(batch.cursor.start===(preceding?.start??from)||batch.cursor.upper!==undefined||batch.cursor.pageToken||batch.cursor.crowdedPages?.length)for(const id of batch.ids)reviewed.add(digestId(id));
      const next=!batch.complete&&reviewed.size<=64000?{pageToken:null,skip:0,oldest:batch.cursor,reviewedHashes:[...reviewed]}:undefined;
      return {items:batch.items.filter(m=>matchesHeaders(m,window.filters??{})&&(m.internalDate===undefined||m.internalDate>=+window.from&&m.internalDate<+window.to)).map(({id,subject,snippet,from})=>({id,subject,snippet,...(window.includeSender||window.presentationLimit?{from}:{})})),complete:batch.complete,bindingId,...(next?{next}:{})};
    }
    const result = await scanInboxPages((query, cursor, requestSignal, pageSize) => client.search(token, query, cursor, requestSignal, pageSize), window, signal, authorized, id=>createHash('sha256').update(bindingId+':'+id).digest('hex'));
    parent?.throwIfAborted();
    if (!await authorized()) throw new HttpError(409, 'Gmail authorization changed during the request.');
    return { ...result, bindingId };
  }
  async incrementalUnread(userId: string, now: Date, limit: number, binding: string, checkpoint: IncrementalCursor | undefined,
    known: (ids: string[]) => Promise<Set<string>>, parent: AbortSignal, beforePage: () => Promise<boolean>, pendingIds: string[] = []) {
    const signal = AbortSignal.any([parent, AbortSignal.timeout(25_000)]);
    if (!await beforePage()) throw new HttpError(409,'Gmail authorization changed.');
    signal.throwIfAborted();
    const { client, token, bindingId } = await this.access(userId, signal, binding);
    const guard = async () => {
      signal.throwIfAborted();
      if (!await beforePage() || await this.currentBinding(userId) !== bindingId) throw new HttpError(409, 'Gmail authorization changed.');
    };
    const backlogOnly=limit===1&&!!pendingIds.length&&checkpoint?.backlogNext===true;
    const batch = backlogOnly ? {items:[],ids:[],previouslyReviewed:0,complete:false,cursor:{...checkpoint!,backlogNext:false}} : await oldestUnreadBatch({
      list: async (from, to, count, pageToken) => {
        await guard();
        const query = 'in:inbox is:unread ' + (from ? 'after:' + (from - 1) + ' ' : '') + 'before:' + to;
        return client.listIds(token, query, count, pageToken, signal);
      },
      known,
      read: async ids => {
        const items = [];
        for (let i = 0; i < ids.length; i += 5) {
          await guard();
          items.push(...await Promise.all(ids.slice(i,i+5).map(id => client.read(token,id,signal,true))));
        }
        return items.sort((a,b) => (a.internalDate??(Date.parse(a.date)||0)) - (b.internalDate??(Date.parse(b.date)||0)));
      }
    }, now, Math.max(1,limit-Math.min(pendingIds.length,Math.max(0,limit-1))), checkpoint);
    // Previously scanned does not mean presented. Revalidate a bounded slice
    // of the durable backlog under this same OAuth binding, without fetching bodies.
    const offeredIds=pendingIds.slice(0,backlogOnly?1:Math.max(0,limit-1));
    const pending=[];
    for (const id of offeredIds) {
      await guard();
      try {
        const mail=await client.read(token,id,signal,true,true);
        if(mail.id===id&&mail.labelIds?.includes('UNREAD')&&mail.labelIds.includes('INBOX'))pending.push(mail);
      } catch(e) {
        if(!(e instanceof GoogleRequestError)||e.providerStatus!==404)throw e;
      }
    }
    await guard();
    return { ...batch, cursor:{...batch.cursor,...(limit===1?{backlogNext:!backlogOnly}:{})}, items:[...pending,...batch.items], offeredIds, pendingCount:pending.length, bindingId };
  }
  private async assertBinding(userId: string, bindingId: string) {
    if (await this.currentBinding(userId) !== bindingId) throw new HttpError(409, 'Gmail authorization changed during the request.');
  }
  async search(userId: string, query: string, pageToken?: string, signal?: AbortSignal) {
    const { client, token, bindingId } = await this.access(userId, signal);
    await this.assertBinding(userId, bindingId);
    const result = await client.search(token, query, pageToken, signal);
    await this.assertBinding(userId, bindingId);
    return result;
  }
  async read(userId: string, id: string, signal?: AbortSignal, expectedBinding?: string, includeLabels=false) {
    const { client, token, bindingId } = await this.access(userId, signal, expectedBinding);
    await this.assertBinding(userId, bindingId);
    const result = await client.read(token, id, signal,false,includeLabels);
    await this.assertBinding(userId, bindingId);
    return result;
  }
}
