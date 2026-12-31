import { savedFollowup,currentSnapshot } from '../briefings/saved-chat';
import { emailSlot } from '../briefings/reference';
import { proposalStep } from '../agents/semantic-intent';
import { memoryFingerprint,recallMemory } from '../memory/repository';
import {assertChatConsent,type ChatConsent} from '../services/chat-consent';
import {createHash} from 'node:crypto';
import {planBriefingReference,planEmailCue,planEventReference,type BriefingReference} from '../briefings/reference';
import { and, desc, eq, lt, lte, asc, gt, sql, count, isNull } from 'drizzle-orm';
import type { Database, DatabaseExecutor } from '../db/client';
import { freshAuthorized,getFreshContext,planFreshReference,planFreshContinuation } from '../briefings/fresh-context';
import type { ToolResultContext } from '../agents/tool-context';
import { agentToolContexts, agentRuns, approvals, conversations, messages, users, dailyBriefings, googleConnections, calendarConnections, briefingPreferences, type AgentRun, type Message } from '../db/schema';
import { conflict, HttpError } from '../errors/http-error';

import { CONTEXT_TTL_MS, CONTEXT_TURNS, planWithContext } from '../agents/context';
import { restrictBriefingActionPlan, restrictUnifiedBriefingPlan, planMarker, type RequestPlan } from '../agents/planner';
import type { LocalCommandKind } from '../agents/commands';
import { DEFAULT_TITLE, conversationTitle } from '../utils/conversation-title';

const owner = (userId: string, id: string) => and(eq(conversations.id, id), eq(conversations.userId, userId));
const missing = () => new HttpError(404, 'Conversation not found.');
export const MAX_CONVERSATIONS = 100;
export const MAX_RUNS_PER_CONVERSATION = 200;
export const MAX_ACTIVE_RUNS = 2;

async function lockOwner(db: DatabaseExecutor, userId: string) {
  const [user] = await db.select({ id: users.id }).from(users).where(eq(users.id, userId)).for('update');
  if (!user) throw new HttpError(401, 'Authentication required.');
}
export async function createConversation(db: Database, userId: string, title?: string) {
  return db.transaction(async tx => {
    await lockOwner(tx, userId);
    const [total] = await tx.select({ n: count() }).from(conversations).where(eq(conversations.userId, userId));
    if (total.n >= MAX_CONVERSATIONS) throw new HttpError(409, 'Conversation limit reached. Delete an old conversation first.');
    const [result] = await tx.insert(conversations).values({ userId, title }).returning();
    return result;
  });
}
export function listConversations(db: DatabaseExecutor, userId: string, limit: number, offset: number) {
  return db.select().from(conversations).where(eq(conversations.userId, userId))
    .orderBy(desc(conversations.updatedAt), desc(conversations.id)).limit(limit).offset(offset);
}
export async function getConversation(db: DatabaseExecutor, userId: string, id: string) {
  const [row] = await db.select().from(conversations).where(owner(userId, id));
  if (!row) throw missing();
  return row;
}
export async function renameConversation(db: DatabaseExecutor, userId: string, id: string, title: string) {
  const [row] = await db.update(conversations).set({ title }).where(owner(userId, id)).returning();
  if (!row) throw missing();
  return row;
}
export async function listMessages(db: DatabaseExecutor, userId: string, id: string, limit: number, after: number) {
  await getConversation(db, userId, id);
  return db.select({ message: messages, localCommand: agentRuns.localCommand }).from(messages)
    .innerJoin(conversations, eq(messages.conversationId, conversations.id))
    .innerJoin(agentRuns, and(eq(messages.runId, agentRuns.id), eq(messages.conversationId, agentRuns.conversationId)))
    .where(and(owner(userId, id), gt(messages.sequence, after)))
    .orderBy(asc(messages.sequence)).limit(limit).then(rows => rows.map(r => ({ ...r.message, ...(r.message.role === 'assistant' && r.localCommand ? { localCommand: r.localCommand } : {}) })));
}
export async function getRun(db: Database, userId: string, id: string, runId: string) {
  return db.transaction(async tx => {
    const [conversation] = await tx.select().from(conversations).where(owner(userId, id)).for('update');
    if (!conversation) throw missing();
    await expireRuns(tx, id, new Date());
    const [run] = await tx.select().from(agentRuns)
      .where(and(eq(agentRuns.conversationId, id), eq(agentRuns.id, runId)));
    if (!run) throw new HttpError(404, 'Run not found.');
    return run;
  });
}

async function expireRuns(db: DatabaseExecutor, id: string, now: Date) {
  await db.update(agentRuns).set({ status: 'failed', errorCode: 'run_expired', finishedAt: now })
    .where(and(eq(agentRuns.conversationId, id), eq(agentRuns.status, 'running'), lte(agentRuns.leaseExpiresAt, now)));
}
async function assertIdle(db: DatabaseExecutor, id: string) {
  const [active] = await db.select({ id: agentRuns.id }).from(agentRuns)
    .where(and(eq(agentRuns.conversationId, id), eq(agentRuns.status, 'running'))).limit(1);
  if (active) throw conflict('A chat run is already active in this conversation.');
}
export async function deleteConversation(db: Database, userId: string, id: string) {
  await db.transaction(async tx => {
    const [row] = await tx.select().from(conversations).where(owner(userId, id)).for('update');
    if (!row) throw missing();
    await expireRuns(tx, id, new Date());
    await assertIdle(tx, id);
    await tx.delete(conversations).where(owner(userId, id));
  });
}
export type BeginRun = { replayed: true; run: AgentRun; message: Message | null } |
  { replayed: false; run: AgentRun; history: Message[]; plan: RequestPlan | null };
export async function beginRun(db: Database, userId: string, id: string, requestId: string, content: string, useMemory = false, allowActions = false, localCommand: LocalCommandKind | null = null, contextual = false, briefingActionOnly = false, briefingUnified = false, briefingReference?: BriefingReference, deviceTimezone?: string, queryContinuation?:string, consent?:ChatConsent, briefingGmailSnapshot?:{day:string;slot:string}): Promise<BeginRun> {
  return db.transaction(async tx => {
    await lockOwner(tx, userId);
    const [row] = await tx.select().from(conversations).where(owner(userId, id)).for('update');
    if (!row) throw missing();
    const now = new Date();
    await assertChatConsent(tx,userId,consent);
    await expireRuns(tx, id, now);
    const [existing] = await tx.select().from(agentRuns).where(and(eq(agentRuns.conversationId, id), eq(agentRuns.requestId, requestId)));
    const referenceHash=briefingReference||briefingActionOnly||briefingUnified?createHash('sha256').update(JSON.stringify([briefingReference??null,deviceTimezone,briefingActionOnly,briefingUnified,...(queryContinuation?[queryContinuation]:[]),...(briefingGmailSnapshot?[["saved-gmail",briefingGmailSnapshot.day,briefingGmailSnapshot.slot]]:[])])).digest('hex'):null;
    // Keep the legacy briefing hash for source authorization; it is not a
    // complete request identity. Legacy ordinary runs with an unknown zone
    // cannot safely replay; never silently assume the old device timezone.
    const zone = deviceTimezone === undefined ? null : new Intl.DateTimeFormat('en', {timeZone:deviceTimezone}).resolvedOptions().timeZone;
    const requestIdentity = createHash('sha256').update(JSON.stringify(['buddy-request-v2', content, useMemory, allowActions, zone, briefingActionOnly, briefingUnified, briefingReference ? ('queryRunId' in briefingReference ? [briefingReference.queryRunId,briefingReference.kind,briefingReference.index] : [briefingReference.day,briefingReference.slot,briefingReference.kind??'email',briefingReference.index]) : null, queryContinuation??null,consent?.sessionId??null,consent?.actions??null,consent?.memory??null,...(briefingGmailSnapshot?[["saved-gmail",briefingGmailSnapshot.day,briefingGmailSnapshot.slot]]:[])])).digest('hex');
    if (existing) {
      const items = await tx.select().from(messages).where(eq(messages.runId, existing.id));
      if (items.find(m => m.role === 'user')?.content !== content || existing.useMemory !== useMemory || existing.allowActions !== allowActions || (existing.requestIdentity ? existing.requestIdentity !== requestIdentity : !referenceHash || existing.briefingReferenceHash !== referenceHash || (useMemory || allowActions) && (!existing.sessionId || existing.sessionId!==consent?.sessionId || existing.actionsGrant!==(consent?.actions??null) || existing.memoryGrant!==(consent?.memory??null)))) throw conflict('Request ID already used with different input.');
      if (existing.status === 'running') throw conflict('This request is already in progress.');
      if(existing.localCommand==='agent'||existing.localCommand==='briefing'){
        const [prior]=await tx.select().from(agentToolContexts).where(eq(agentToolContexts.runId,existing.id));
        if(prior?.context.kind==='saved-briefing'&&(prior.expiresAt<=now||!await currentSnapshot(tx,userId,prior.context)))throw conflict('Saved briefing changed. Repeat your query.');
      }
      return { replayed: true, run: existing, message: items.find(m => m.role === 'assistant') ?? null };
    }
    await assertIdle(tx, id);
    const [total] = await tx.select({ n: count() }).from(agentRuns).where(eq(agentRuns.conversationId, id));
    if (total.n >= MAX_RUNS_PER_CONVERSATION) throw new HttpError(409, 'Conversation turn limit reached. Start a new conversation.');
    const [active] = await tx.select({ n: count() }).from(agentRuns)
      .innerJoin(conversations, eq(conversations.id, agentRuns.conversationId))
      .where(and(eq(conversations.userId, userId), eq(agentRuns.status, 'running'), gt(agentRuns.leaseExpiresAt, now)));
    if (active.n >= MAX_ACTIVE_RUNS) throw new HttpError(429, 'Too many active chat runs.');
    const history = await tx.select({ message: messages }).from(messages).innerJoin(agentRuns, eq(messages.runId, agentRuns.id))
      .where(and(eq(messages.conversationId, id), eq(agentRuns.status, 'completed'), isNull(agentRuns.localCommand),
        // Memory-derived replies are retained for explicit user-visible history,
        // never recycled as implicit model context; deletion or replacement of a
        // memory cannot resurrect the former text under a still-current grant.
        eq(agentRuns.useMemory,false),
        lt(messages.sequence, row.nextSequence)))
      .orderBy(desc(messages.sequence)).limit(12);
    // Resolve under the same owner/conversation lock as the sequence and replay
    // checks. Read only user-authored turns and server metadata, not assistant data.
    const context = contextual ? await tx.select({ content: messages.content,
      session:agentRuns.sessionId,briefingHash:agentRuns.briefingReferenceHash,localCommand: agentRuns.localCommand, status: agentRuns.status, finishedAt: agentRuns.finishedAt,
      createdAt: messages.createdAt, toolCalls: agentRuns.toolCalls, toolContext: agentToolContexts.context })
      .from(messages).innerJoin(agentRuns, and(eq(messages.runId, agentRuns.id), eq(messages.conversationId, agentRuns.conversationId)))
      .leftJoin(agentToolContexts, and(eq(agentToolContexts.runId, agentRuns.id), gt(agentToolContexts.expiresAt, now)))
      .where(and(eq(messages.conversationId, id), eq(messages.role, 'user'), lt(messages.sequence, row.nextSequence)))
      .orderBy(desc(messages.sequence)).limit(CONTEXT_TURNS) : [];
    const boundary=context.findIndex(turn=>turn.session!==(consent?.sessionId??null)||!!turn.briefingHash!==!!referenceHash);
    if(boundary>=0)context.splice(boundary);
    let resolved = contextual ? planWithContext(content, context.reverse(), now) : null;
    const latest=context.at(-1);
    const pending=latest?.status==='completed'&&latest.toolContext?.kind==='email-draft'?latest.toolContext:undefined;
    let previousDraft:import('../briefings/reference').EmailActionDraft|undefined;
    let invalidDraft=false;
    const slotReply=emailSlot(content);
    const previous=latest?.status==='completed'?latest.toolContext:null;
    if(!briefingActionOnly&&!briefingReference&&!queryContinuation&&!briefingGmailSnapshot){
      if(!briefingUnified&&previous?.kind==='saved-briefing')
        resolved=await savedFollowup(tx,userId,previous,content,now,deviceTimezone,allowActions?consent?.actions:undefined)??resolved;
      if(previous?.kind==='proposal-fields'&&!/^(?:search|show|read|schedule|set |find|list|check|reset|clear)\b/i.test(content)){
        const answer=proposalStep(content,previous.fields);
        if(answer)resolved=allowActions&&consent?.sessionId===previous.sessionId&&consent.actions===previous.actionsGrant&&(deviceTimezone??'UTC')===previous.zone?
          answer:{kind:'clarify',content:'Proposal expired or consent changed. Repeat the request. Nothing was scheduled.'};
      }
    }
    // An on-device selection/read is not necessarily a chat turn. Require the
    // client to echo its still-current exact reference on each slot reply.
    // Do not silently restore a draft from an older locally replaced selection.
    if(pending?.reference&&(briefingUnified||briefingActionOnly)&&slotReply){
      const currentZone=deviceTimezone??pending.zone;
      const [currentPref]=await tx.select().from(briefingPreferences).where(eq(briefingPreferences.userId,userId));
      const ref=pending.reference;
      const same=briefingReference&&('queryRunId' in ref?
        'queryRunId' in briefingReference&&ref.queryRunId===briefingReference.queryRunId&&ref.kind===briefingReference.kind&&ref.index===briefingReference.index:
        !('queryRunId' in briefingReference)&&ref.day===briefingReference.day&&ref.slot===briefingReference.slot&&(ref.kind??'email')===(briefingReference.kind??'email')&&ref.index===briefingReference.index);
      if(same&&allowActions&&consent?.sessionId===pending.sessionId&&consent?.actions===pending.actionsGrant&&currentZone===pending.zone&&currentPref?.revision===pending.revision)
        previousDraft=pending.draft;
      else{
        invalidDraft=true;
        resolved={kind:'clarify',content:'The selected email draft expired or permission changed. Select it again. Nothing was scheduled.'};
      }
    }

    if(!briefingUnified&&!briefingActionOnly&&!briefingReference&&slotReply&&pending?.ordinary){
      const [connection]=await tx.select().from(googleConnections).where(eq(googleConnections.userId,userId));
      const zone=deviceTimezone??pending.zone;
      if(!allowActions||consent?.sessionId!==pending.sessionId||consent?.actions!==pending.actionsGrant||zone!==pending.zone||connection?.bindingId!==pending.ordinary.bindingId)
        resolved={kind:'clarify',content:'The selected email draft expired or permission changed. Select it again. Nothing was scheduled.'};
      else{
        const ordinary=pending.ordinary,title=ordinary.cue.kind==='interview'?'Interview':'Assessment';
        resolved=planEmailCue(content,ordinary.cue,ordinary.bindingId,title,zone,now,pending.draft);
        if(resolved.kind==='clarify'&&resolved.emailDraft)resolved={...resolved,ordinaryEmail:ordinary,emailZone:zone};
      }
    }else if(!briefingUnified&&!briefingActionOnly&&resolved?.kind==='clarify'&&(resolved.ordinaryEmail||resolved.ordinaryEvent)){
      const [pref]=await tx.select().from(briefingPreferences).where(eq(briefingPreferences.userId,userId));
      const zone=deviceTimezone??pref?.timezone??'UTC';
      const ordinary=resolved.ordinaryEmail,event=resolved.ordinaryEvent;
      if(!allowActions||!consent?.actions)resolved={kind:'clarify',content:'Enable action proposals before requesting a contextual action. Nothing was scheduled.'};
      else if(ordinary){
        const [connection]=await tx.select().from(googleConnections).where(eq(googleConnections.userId,userId));
        if(connection?.bindingId!==ordinary.bindingId)resolved={kind:'clarify',content:'Gmail connection changed. Repeat the query. Nothing was scheduled.'};
        else{
          resolved=planEmailCue(ordinary.request,ordinary.cue,ordinary.bindingId,ordinary.cue.kind==='interview'?'Interview':'Assessment',zone,now);
          if(resolved.kind==='clarify'&&resolved.emailDraft)resolved={...resolved,ordinaryEmail:ordinary,emailZone:zone};
        }
      }else if(event){
        const [connection]=await tx.select().from(calendarConnections).where(eq(calendarConnections.userId,userId));
        resolved=connection?.connectionId===event.bindingId?planEventReference(event.request,event,zone,now,event.bindingId):{kind:'clarify',content:'Calendar connection changed. Repeat the query. Nothing was scheduled.'};
      }
    }
    if(invalidDraft){/* fail closed even when an old reference is supplied */}
    else if(briefingGmailSnapshot){
      // A fresh scoped rescan of the saved aggregate interval, skipping only
      // displayed IDs; no model input or raw provider token crosses the client.
      const [snap]=await tx.select().from(dailyBriefings).where(and(eq(dailyBriefings.userId,userId),eq(dailyBriefings.localDate,briefingGmailSnapshot.day),eq(dailyBriefings.slot,briefingGmailSnapshot.slot)));
      const [pref]=await tx.select().from(briefingPreferences).where(eq(briefingPreferences.userId,userId));
      const [connection]=await tx.select().from(googleConnections).where(eq(googleConnections.userId,userId));
      resolved={kind:'clarify',content:'That saved inbox digest is unavailable or no longer authorized. Start a fresh authorized inbox query.'};
      const digest=snap?.gmailDigest,binding=snap?.gmailBindingId;
      const page=/^(?:(?:show|read|load) (?:me )?)?(?:more|next(?: batch of)?|next page of) (?:emails?|messages?|gmail results)[?.!]?$/i.test(content.trim());
      if(briefingUnified&&page&&pref?.enabled&&pref.includeGmail&&pref.includeGmailDigest&&!snap?.incrementalReview&&digest&&binding&&binding===connection?.bindingId&&connection.connectedAt<=snap.generatedAt){
        const reviewedHashes=digest.highlights.flatMap(h=>h.messageId?[createHash('sha256').update(binding+':'+h.messageId).digest('hex')]:[]);
        resolved={kind:'single',command:{kind:'gmail',continuation:{kind:'gmail',bindingId:binding,sourceRevision:pref.revision,
          window:{from:digest.from,to:digest.to,historical:true,aggregate:true,presentationLimit:10},events:[],next:{pageToken:null,skip:0,reviewedHashes}}}};
      }
    }else if(queryContinuation){
      const context=briefingUnified?await getFreshContext(tx,userId,id,queryContinuation,now,consent?.sessionId):null;
      resolved=context?planFreshContinuation(content,context):{kind:'clarify',content:'That query has expired or is no longer authorized. Repeat it before requesting more results.'};
    }else if(briefingReference&&'queryRunId' in briefingReference){
      const context=allowActions&&briefingUnified?await getFreshContext(tx,userId,id,briefingReference.queryRunId,now,consent?.sessionId):null;
      resolved=context?planFreshReference(content,context,briefingReference,deviceTimezone??context.pref.timezone,now,previousDraft):
        {kind:'clarify',content:'This query result is unavailable, expired or no longer authorized. Repeat the query. Nothing was scheduled.'};
    }else if(briefingReference){
      const [snap]=await tx.select().from(dailyBriefings).where(and(eq(dailyBriefings.userId,userId),eq(dailyBriefings.localDate,briefingReference.day),eq(dailyBriefings.slot,briefingReference.slot)));
      const [pref]=await tx.select().from(briefingPreferences).where(eq(briefingPreferences.userId,userId));
      const [connection]=await tx.select().from(googleConnections).where(eq(googleConnections.userId,userId));
      const fresh=allowActions&&(briefingUnified||briefingActionOnly)&&pref?.enabled&&snap&&+now-+snap.generatedAt>=0&&+now-+snap.generatedAt<30*60000;
      resolved={kind:'clarify',content:'This briefing reference is unavailable or stale. Generate a fresh authorized briefing and select it again. Nothing was scheduled.'};
      if(fresh && pref && snap){
        if(briefingReference.kind==='event'){
          const [calendar]=await tx.select().from(calendarConnections).where(eq(calendarConnections.userId,userId));
          const event=snap.events?.[briefingReference.index];
          // Only if the connection predates the snapshot; reconnect never retargets a reference.
          if(pref.includeCalendar&&(pref.includeExtendedCalendar||snap.events.length<=10)&&calendar&&calendar.connectedAt<=snap.generatedAt&&event&&snap.calendarStatus==='available')
            resolved=planEventReference(content,event,deviceTimezone??pref.timezone,now,calendar.connectionId);
        }else if(pref.includeGmail&&pref.includeGmailDigest&&snap.gmailDigest&&snap.gmailBindingId&&snap.gmailBindingId===connection?.bindingId)
          resolved=planBriefingReference(content,snap.gmailDigest,snap.gmailBindingId,briefingReference.index,deviceTimezone??pref.timezone,now,previousDraft);
      }
    }
    if(resolved?.kind==='clarify'&&resolved.emailDraft&&briefingReference){
      const [pref]=await tx.select().from(briefingPreferences).where(eq(briefingPreferences.userId,userId));
      if(pref)resolved={...resolved,emailReference:briefingReference,emailZone:deviceTimezone??pref.timezone,emailRevision:pref.revision};
    } else if(resolved?.kind==='single'&&briefingReference&&!('queryRunId' in briefingReference)&&(resolved.command.kind==='calendar'||resolved.command.kind==='reminder')){
      const [pref]=await tx.select().from(briefingPreferences).where(eq(briefingPreferences.userId,userId));
      if(pref)resolved={...resolved,command:{...resolved.command,sourceRevision:pref.revision}};
    }
    const plan = resolved && briefingActionOnly ? restrictBriefingActionPlan(resolved) : resolved && briefingUnified ? restrictUnifiedBriefingPlan(resolved) : resolved;
    if (plan) localCommand = planMarker(plan);
    const [run] = await tx.insert(agentRuns).values({ conversationId: id, requestId, useMemory, allowActions, briefingReferenceHash:referenceHash, requestIdentity, sessionId:consent?.sessionId,actionsGrant:consent?.actions,memoryGrant:consent?.memory, localCommand, leaseExpiresAt: new Date(now.getTime() + 120000) }).returning();
    await tx.insert(messages).values({ conversationId: id, runId: run.id, sequence: row.nextSequence, role: 'user', content });
    await tx.update(conversations).set({
      nextSequence: sql`${conversations.nextSequence} + 1`, updatedAt: now,
      ...(row.nextSequence === 1 && row.title === DEFAULT_TITLE ? { title: conversationTitle(content) } : {})
    }).where(owner(userId, id));
    return { replayed: false, run, history: history.map(r => r.message).reverse(), plan };
  });
}
export interface RunMetrics { providerCalls: number; toolCalls: number; inputTokens: number | null; outputTokens: number | null }
export type FinishRun = { status: 'completed'; content: string } | { status: 'failed' | 'cancelled'; errorCode: string };
export async function finishRun(db: Database, userId: string, id: string, runId: string, finish: FinishRun, metrics: RunMetrics, semanticMarker?: LocalCommandKind, toolContext?: ToolResultContext, freshQuery?:'email'|'event',memorySnapshot?:{query:string;fingerprint:string}) {
  return db.transaction(async tx => {
    await lockOwner(tx,userId);
    const [row] = await tx.select().from(conversations).where(owner(userId, id)).for('update');
    if (!row) throw missing();
    const [run] = await tx.select().from(agentRuns).where(and(eq(agentRuns.conversationId, id), eq(agentRuns.id, runId)));
    if (!run || run.status !== 'running') throw conflict('Run is no longer active.');
    const now = new Date();
    if(run.sessionId){
      try{await assertChatConsent(tx,userId,{sessionId:run.sessionId,actions:run.actionsGrant??undefined,memory:run.memoryGrant??undefined});}
      catch{finish={status:'cancelled',errorCode:'consent_revoked'};toolContext=undefined;freshQuery=undefined;}
    }
    if(memorySnapshot&&finish.status==='completed'&&memoryFingerprint(await recallMemory(tx,userId,memorySnapshot.query))!==memorySnapshot.fingerprint){
      finish={status:'cancelled',errorCode:'memory_changed'};toolContext=undefined;freshQuery=undefined;
    }
    if (run.leaseExpiresAt <= now) {
      finish = { status: 'failed', errorCode: 'run_expired' };
    }
    if(toolContext?.fresh&&!await freshAuthorized(tx,userId,toolContext)||toolContext?.kind==='saved-briefing'&&!await currentSnapshot(tx,userId,toolContext)){
      toolContext=undefined;
      if(finish.status==='completed')finish={status:'completed',content:'Source authorization changed during the query. Repeat it after authorizing the source.'};
    }
    let message: Message | null = null;
    if (finish.status === 'completed') {
      [message] = await tx.insert(messages).values({ conversationId: id, runId, sequence: row.nextSequence, role: 'assistant', content: finish.content }).returning();
      await tx.update(conversations).set({ nextSequence: sql`${conversations.nextSequence} + 1`, updatedAt: now }).where(owner(userId, id));
    }
    const [updated] = await tx.update(agentRuns).set({ ...metrics, ...(semanticMarker && (!run.localCommand || run.localCommand === 'agent') ? { localCommand: semanticMarker } : {}), status: finish.status, errorCode: finish.status === 'completed' ? null : finish.errorCode, finishedAt: now })
      .where(eq(agentRuns.id, runId)).returning();
    const resultContext=finish.status==='completed'&&toolContext&&(toolContext.kind==='saved-briefing'&&['agent','briefing'].includes(updated.localCommand??'')||toolContext.kind==='proposal-fields'&&updated.localCommand==='agent'||updated.localCommand===toolContext.kind||updated.localCommand==='agent'&&(toolContext.kind==='gmail'||toolContext.kind==='calendar-page')||toolContext.kind==='calendar-page'&&updated.localCommand==='calendar'||toolContext.kind==='email-draft'&&updated.localCommand==='agent')?toolContext:
      freshQuery?{kind:'fresh-unavailable' as const,source:freshQuery==='email'?'gmail' as const:'calendar' as const}:undefined;
    if(resultContext)await tx.insert(agentToolContexts).values({runId,context:resultContext,expiresAt:new Date(+now+CONTEXT_TTL_MS)});
    if (finish.status !== 'completed') await tx.update(approvals).set({ status: 'cancelled', payload: null, decidedAt: now, errorCode: 'run_not_completed' })
      .where(and(eq(approvals.runId, runId), eq(approvals.status, 'pending')));
    return { run: updated, message, replayed: false };
  });
}
