import {and,eq,ne,or,isNull} from 'drizzle-orm';
import type {Transaction} from '../db/client';
import {approvals,calendarActionClaims} from '../db/schema';
import {actionSchema,actionFingerprint,semanticActionFingerprint,semanticActionIdentity,legacyEquivalentFingerprint,type ApprovalAction} from './actions';

function verifiedRetainedSemantic(row:{id:string;runId:string;fingerprint:string;payload:unknown},owner:string){
  const parsed=actionSchema.safeParse(row.payload);
  return parsed.success&&actionFingerprint(row.id,owner,row.runId,parsed.data)===row.fingerprint?
    semanticActionFingerprint(row.id,owner,parsed.data):null;
}

/** Caller holds the owner lock; current indexed rows are selected directly.
 * Old retained rows have salted identities, so verify only those candidates.
 * No arbitrary scan ceiling may reject an unrelated proposal. */
export async function equivalentApproval(tx:Transaction,userId:string,action:ApprovalAction,includePending:boolean,exclude?:string){
  const identity=semanticActionIdentity(userId,action);
  if(!identity)return false;
  const candidates=await tx.select({id:approvals.id,runId:approvals.runId,fingerprint:approvals.fingerprint,semantic:approvals.semanticFingerprint,identity:approvals.semanticIdentity,payload:approvals.payload})
    .from(approvals).where(and(eq(approvals.userId,userId),eq(approvals.kind,action.kind),
      exclude?ne(approvals.id,exclude):undefined,
      or(eq(approvals.status,'executed'),includePending?eq(approvals.status,'pending'):undefined,and(eq(approvals.status,'failed'),eq(approvals.errorCode,'calendar_outcome_unknown'))),
      or(eq(approvals.semanticIdentity,identity),isNull(approvals.semanticIdentity))));
  return candidates.some(row=>row.identity===identity||row.fingerprint===actionFingerprint(row.id,userId,row.runId,action)||
    (row.semantic??verifiedRetainedSemantic(row,userId))===semanticActionFingerprint(row.id,userId,action)||
    !row.semantic&&!row.payload&&legacyEquivalentFingerprint(row.id,userId,row.runId,row.fingerprint,action));
}

export async function equivalentCalendarClaim(tx:Transaction,owner:string,action:ApprovalAction,exclude?:string){
  if(action.kind!=='calendar_create')return false;
  const identity=semanticActionIdentity(owner,action)!;
  const [claim]=await tx.select({id:calendarActionClaims.id}).from(calendarActionClaims).where(and(eq(calendarActionClaims.userId,owner),eq(calendarActionClaims.identity,identity),exclude?ne(calendarActionClaims.id,exclude):undefined)).limit(1);
  return !!claim;
}
