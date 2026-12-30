import { z } from 'zod';

const record = z.object({ id:z.string().regex(/^\d{1,24}$/),name:z.string().max(80).nullable(),number:z.string().regex(/^\+?\d{3,15}$/).nullable(),at:z.number().int().positive() });
export const missedCallPage = z.object({ items:z.array(record).max(100),truncated:z.boolean() });
export type MissedCall = z.infer<typeof record>;
export type MissedCallGroup = { name:string; number:string|null; count:number; newCount:number; lastAt:number;records?:{at:number;isNew:boolean}[] };
export type MissedCallSummary = {status:'available'|'unavailable'|'denied'|'not_requested';groups:MissedCallGroup[];truncated:boolean;window?:{from:number;to:number}};
export const emptyCalls = (status:MissedCallSummary['status']):MissedCallSummary=>({status,groups:[],truncated:false});
export function summarizeMissedCalls(raw:unknown, seen:Set<string>, from:number,to:number) {
  const {items,truncated} = missedCallPage.parse(raw);
  const groups = new Map<string,MissedCallGroup>(), ids = new Set<string>();
  for (const call of items) {
    if (call.at < from || call.at >= to || ids.has(call.id)) continue;
    ids.add(call.id);
    // Hidden/unknown numbers are separate, never infer that two callers match.
    const key = call.number ?? 'unknown:' + call.id;
    const name = call.name?.replace(/[\p{Cc}\p{Cf}]/gu,' ').trim() || (call.number ?? 'Unknown caller');
    const group = groups.get(key) ?? {name,number:call.number,count:0,newCount:0,lastAt:call.at,records:[]};
    group.count++; if(!seen.has(call.id)) group.newCount++;
    group.records!.push({at:call.at,isNew:!seen.has(call.id)}); group.lastAt=Math.max(group.lastAt,call.at);
    groups.set(key,group);
  }
  return { summary:{status:'available' as const,groups:[...groups.values()].sort((a,b)=>b.lastAt-a.lastAt),truncated,window:{from,to}}, ids:[...ids] };
}
