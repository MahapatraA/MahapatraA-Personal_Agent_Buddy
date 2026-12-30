import { and, eq, inArray, isNull, or } from 'drizzle-orm';
import { getDatabase, type DatabaseExecutor } from '../db/client';
import { agentRuns, approvals, conversations, revokedChatGrants, users } from '../db/schema';
import { HttpError } from '../errors/http-error';
import { hasActiveRefreshFamily } from '../repositories/refresh-token.repository';

export type ChatConsent = { sessionId:string; actions?:string; memory?:string };
export type ConsentScope = 'actions'|'memory';

export async function assertChatConsent(db:DatabaseExecutor,userId:string,consent?:ChatConsent) {
  if(!consent)return; // Internal/legacy calls still require explicit turn and approval consent.
  if(!await hasActiveRefreshFamily(db,userId,consent.sessionId,new Date()))throw new HttpError(401,'Session expired or revoked.');
  for(const scope of ['actions','memory'] as const){
    const grant=consent[scope];
    if(!grant)continue;
    const [revoked]=await db.select({grant:revokedChatGrants.grant}).from(revokedChatGrants).where(and(eq(revokedChatGrants.userId,userId),eq(revokedChatGrants.sessionId,consent.sessionId),eq(revokedChatGrants.scope,scope),eq(revokedChatGrants.grant,grant)));
    if(revoked)throw new HttpError(409,'Consent changed. Make a fresh authorized request.');
  }
}

// In-process abort eagerly stops an in-flight provider call; database fences
// handle durable pending actions and races with a concurrent request.
const active=new Map<string,{owner:string;consent:ChatConsent;abort:AbortController}>();
export function registerConsentRun(runId:string,owner:string,consent:ChatConsent|undefined,signal?:AbortSignal){
  const abort=new AbortController();
  if(consent)active.set(runId,{owner,consent,abort});
  return {signal:signal?AbortSignal.any([signal,abort.signal]):abort.signal,release:()=>active.delete(runId)};
}
export async function revokeChatConsent(owner:string,sessionId:string,scope:ConsentScope,grant:string){
  for(const run of active.values())if(run.owner===owner&&run.consent.sessionId===sessionId&&run.consent[scope])run.abort.abort();
  await getDatabase().transaction(async tx=>{
    await tx.select({id:users.id}).from(users).where(eq(users.id,owner)).for('update');
    await tx.insert(revokedChatGrants).values([...new Set([grant,sessionId])].map(value=>({userId:owner,sessionId,scope,grant:value}))).onConflictDoNothing();
    const runs=await tx.select({id:agentRuns.id,actionsGrant:agentRuns.actionsGrant,memoryGrant:agentRuns.memoryGrant}).from(agentRuns)
      .innerJoin(conversations,eq(conversations.id,agentRuns.conversationId))
      .where(and(eq(conversations.userId,owner),or(eq(agentRuns.sessionId,sessionId),isNull(agentRuns.sessionId)),scope==='actions'?eq(agentRuns.allowActions,true):eq(agentRuns.useMemory,true)));
    // Include prior grants from session restoration; do not let a delayed turn
    // or a previously authorized approval survive the withdrawal. Pre-migration
    // rows have no family binding: cancel their pending approvals for this owner
    // rather than silently treating unknown authorization as current.
    for(const prior of new Set(runs.map(r=>scope==='actions'?r.actionsGrant:r.memoryGrant).filter((v):v is string=>!!v)))
      await tx.insert(revokedChatGrants).values({userId:owner,sessionId,scope,grant:prior}).onConflictDoNothing();
    const ids=runs.map(r=>r.id);
    if(ids.length){
      await tx.update(approvals).set({status:'cancelled',payload:null,errorCode:'consent_revoked',decidedAt:new Date()})
        .where(and(inArray(approvals.runId,ids),eq(approvals.status,'pending')));
    }
  });
}
