import { z } from 'zod';
import { localDate, nextRun, validTimezone } from '../briefings/schedule';
export const recurrenceSchema=z.strictObject({
  zone:z.string().max(128).refine(validTimezone),
  time:z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/),
  days:z.array(z.number().int().min(1).max(7)).min(1).max(7).refine(days=>days.every((d,i)=>i===0 || days[i-1]!<d))
});
export type RecurringRule=z.infer<typeof recurrenceSchema>;
export function recurringClock(value:string):string|null{
  const m=/^(?:at )?(\d{1,2})(?::(\d{2}))?\s*(am|pm)?$/i.exec(value.trim());
  if(!m)return null;
  let hour=Number(m[1]);const minute=Number(m[2]??0);
  if(minute>59 || (m[3]?hour<1||hour>12:hour>23 || m[2]===undefined))return null;
  if(m[3])hour=hour%12+(m[3].toLowerCase()==='pm'?12:0);
  return String(hour).padStart(2,'0')+':'+String(minute).padStart(2,'0');
}
export function nextRecurringTime(rule:RecurringRule,after:Date):Date|null{
  if(!recurrenceSchema.safeParse(rule).success)return null;
  try {
    let cursor=after;
    for(let i=0;i<15;i++){
      const at=nextRun(rule.time,rule.zone,cursor);
      const day=(new Date(localDate(rule.zone,at)+'T00:00:00Z').getUTCDay()+6)%7+1;
      if(rule.days.includes(day))return at;
      cursor=at;
    }
  }catch{/* invalid zone or unresolved time */}
  return null;
}
export function recurringDescription(rule:RecurringRule){
  return (rule.days.length===7?'every day':rule.days.map(d=>['Monday','Tuesday','Wednesday','Thursday','Friday','Saturday','Sunday'][d-1]).join(', '))+
    ' at '+rule.time+' ('+rule.zone+'), until cancelled';
}
