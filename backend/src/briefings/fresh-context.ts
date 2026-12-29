// Bounded selectable query results, tied to the original conversation, source
// binding and revision of the owner's saved briefing consent. No provider IDs
// or cursor leave this boundary; no model reads this table.
import { and, eq, gt, isNotNull } from 'drizzle-orm';
import type { DatabaseExecutor } from '../db/client';
import { agentRuns, agentToolContexts, briefingPreferences, calendarConnections, conversations, googleConnections } from '../db/schema';
import type { ToolResultContext } from '../agents/tool-context';
import { planBriefingReference,planEventReference,freshActionReference } from './reference';
import type { RequestPlan } from '../agents/planner';
import { z } from 'zod';

export const freshKey=z.strictObject({conversationId:z.uuid(),runId:z.uuid()});

export async function freshAuthorized(db:DatabaseExecutor,userId:string,context:ToolResultContext){
  if(!context.fresh)return null;
  const [pref]=await db.select().from(briefingPreferences).where(eq(briefingPreferences.userId,userId));
  if(!pref?.enabled||pref.revision!==context.fresh.revision)return null;
  if(context.kind==='gmail'){
    if(!pref.includeGmail)return null;
    const [conn]=await db.select({id:googleConnections.bindingId}).from(googleConnections).where(eq(googleConnections.userId,userId));
    if(conn?.id!==context.bindingId)return null;
  }else{
    if(!pref.includeCalendar)return null;
    const [conn]=await db.select({id:calendarConnections.connectionId}).from(calendarConnections).where(eq(calendarConnections.userId,userId));
    if(conn?.id!==context.bindingId)return null;
  }
  return pref;
}
export async function getFreshContext(db:DatabaseExecutor,userId:string,conversationId:string,runId:string,now=new Date()){
  const [row]=await db.select({context:agentToolContexts.context,expiresAt:agentToolContexts.expiresAt,createdAt:agentRuns.createdAt})
    .from(agentToolContexts).innerJoin(agentRuns,eq(agentRuns.id,agentToolContexts.runId))
    .innerJoin(conversations,eq(conversations.id,agentRuns.conversationId))
    .where(and(eq(agentRuns.id,runId),eq(conversations.id,conversationId),eq(conversations.userId,userId),
      eq(agentRuns.status,'completed'),isNotNull(agentRuns.briefingReferenceHash),gt(agentToolContexts.expiresAt,now)));
  if(!row)return null;
  // A newer result for the same source supersedes the older list, even if
  // the newer page is empty. Cross-source turns do not invalidate another list.
  const [newer]=await db.select({id:agentRuns.id}).from(agentRuns)
    .innerJoin(agentToolContexts,eq(agentToolContexts.runId,agentRuns.id))
    .where(and(eq(agentRuns.conversationId,conversationId),eq(agentRuns.localCommand,row.context.kind),
      eq(agentRuns.status,'completed'),gt(agentRuns.createdAt,row.createdAt))).limit(1);
  if(newer)return null;
  const pref=await freshAuthorized(db,userId,row.context);
  return pref?{...row,pref}:null;
}
export function publicFreshView(row:NonNullable<Awaited<ReturnType<typeof getFreshContext>>>,runId:string){
  const context=row.context;
  if(context.kind==='gmail'&&context.fresh){
    const digest=context.fresh.digest;
    // Explicit allowlist: do not accidentally expose internal identifiers.
    const highlights=digest.highlights.map(({category,subject,excerpt,actionCue,actions})=>({category,subject,excerpt,actionCue,actions}));
    return {kind:'email' as const,runId,digest:{...digest,highlights},expiresAt:row.expiresAt.toISOString()};
  }
  if(context.kind==='calendar')return {kind:'event' as const,runId,events:context.fresh.events.map((e,index)=>({
    id:'query-'+runId+'-'+index,title:e.title,start:e.start,end:e.end,allDay:e.allDay
  })),truncated:context.fresh.truncated,expiresAt:row.expiresAt.toISOString()};
  return null;
}
export function planFreshReference(message:string,row:NonNullable<Awaited<ReturnType<typeof getFreshContext>>>,choice:z.infer<typeof freshActionReference>,zone:string,now:Date):RequestPlan{
  const context=row.context;
  const unavailable:RequestPlan={kind:'clarify',content:'Select a current query result of the requested source. Nothing was scheduled.'};
  let plan:RequestPlan;
  if(context.kind==='gmail'&&choice.kind==='email'&&context.fresh&&context.fresh.digest.highlights[choice.index])
    plan=planBriefingReference(message,context.fresh.digest,context.bindingId,choice.index,zone,now);
  else if(context.kind==='calendar'&&choice.kind==='event'&&context.fresh.events[choice.index])
    plan=planEventReference(message,context.fresh.events[choice.index]!,zone,now,context.bindingId);
  else return unavailable;
  if(plan.kind==='single'&&(plan.command.kind==='calendar'||plan.command.kind==='reminder'))
    return {kind:'single',command:{...plan.command,sourceRevision:row.pref.revision}};
  return plan;
}

export function planFreshContinuation(message:string,row:NonNullable<Awaited<ReturnType<typeof getFreshContext>>>):RequestPlan{
  const context=row.context,q=message.trim().toLowerCase().replace(/[?.!]+$/,'');
  const page=/^(?:(?:show|read|load) (?:me )?)?(?:more|next(?: batch of)?|next page of) (?:emails?|messages?|gmail results|events?|meetings?|calendar results)$/.test(q);
  if(page&&context.kind==='gmail'&&/emails?|messages?|gmail results/.test(q)&&context.next)
    return {kind:'single',command:{kind:'gmail',continuation:context}};
  if(page&&context.kind==='calendar'&&/events?|meetings?|calendar results/.test(q)&&context.fresh.window.next)
    return {kind:'single',command:{kind:'calendar',calendarContinuation:context}};
  return {kind:'clarify',content:'No authorized next page for this query. Repeat the exact search or check the original source.'};
}
