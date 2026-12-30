import type { EventAlarmStatus, RecurrenceRule } from './event-alarm';
export type RecurringEntry=EventAlarmStatus['items'][number]&{label:string;recurrence:RecurrenceRule};
export type AlarmMutation={kind:'cancel'|'change';reference:string;time?:string;days?:number[];ambiguousHour?:string};
const names=['monday','tuesday','wednesday','thursday','friday','saturday','sunday'];
const ordinals=['first','second','third','fourth','fifth','sixth','seventh','eighth','ninth','tenth'];
const clean=(s:string)=>s.trim().toLowerCase().replace(/^(?:hey[ ,]+)?buddy[,: ]+/,'').replace(/^(?:(?:can|could|would|will) you |please )+/,'').replace(/[.!?]+$/,'').replace(/\s+/g,' ');
function clock(text:string):{time?:string;ambiguousHour?:string}|null{
  const words=['zero','one','two','three','four','five','six','seven','eight','nine','ten','eleven','twelve'];
  const m=/^(\d{1,2}|[a-z]+)(?::(\d{2}))?\s*(am|pm)?$/.exec(text);
  if(!m)return null;
  let h=/^\d+$/.test(m[1]!)?Number(m[1]):words.indexOf(m[1]!);
  const minute=Number(m[2]??0);
  if(h<0||minute>59||(m[3]?h<1||h>12:h>23))return null;
  if(!m[2]&&!m[3])return {ambiguousHour:String(h)};
  if(m[3])h=h%12+(m[3]==='pm'?12:0);
  return {time:String(h).padStart(2,'0')+':'+String(minute).padStart(2,'0')};
}
function repeat(text:string):number[]|null{
  if(/^(?:every day|daily)$/.test(text))return [1,2,3,4,5,6,7];
  if(/^(?:every )?weekdays$/.test(text))return [1,2,3,4,5];
  if(/^(?:every )?weekends$/.test(text))return [6,7];
  if(!text.startsWith('every '))return null;
  const days=text.slice(6).split(/\s*,\s*|\s+and\s+/).map(v=>names.indexOf(v.replace(/s$/,''))+1);
  return days.length && days.every(Boolean)?[...new Set(days)].sort((a,b)=>a-b):null;
}
export function parseAlarmMutation(raw:string,previous?:AlarmMutation):AlarmMutation|'invalid'|null{
  if(raw.length>350||/[\p{Cc}\p{Cf}]/u.test(raw))return null;
  const text=clean(raw);
  if(previous && /^(?:am|pm)$/.test(text) && previous.ambiguousHour){
    const parsed=clock(previous.ambiguousHour+' '+text);
    return parsed?.time?{...previous,time:parsed.time,ambiguousHour:undefined}:'invalid';
  }
  if(previous && /^(?:the )?(?:first|second|third|fourth|fifth|sixth|seventh|eighth|ninth|tenth|[1-9][0-9]?)(?: alarm| reminder)?$/.test(text))
    return {...previous,reference:text.replace(/^the /,'').replace(/ (?:alarm|reminder)$/,'')};
  if(previous && /^(?:choose|select) (?:my |the )?[^.!?]{1,100}$/.test(text))
    return {...previous,reference:text.replace(/^(?:choose|select) (?:my |the )?/,'').replace(/ (?:alarm|reminder)$/,'')};
  const cancel=/^(?:cancel|delete|remove) (?:my |the )?(.+)$/.exec(text);
  const change=/^(?:change|move|reschedule|update) (?:my |the )?(.+?) to (.+)$/.exec(text);
  const ref=cancel?.[1]??change?.[1];
  // Bare "it" is meaningful only with a fresh local selection.
  if(!ref||!(/\b(?:alarm|reminder)s?\b/.test(ref)||((ref==='it'||ref==='that one')&&previous)))return null;
  if(/\b(?:and then|all|every alarm|all alarms)\b/.test(ref)||ref.length>100)return 'invalid';
  const reference=ref.replace(/\s+(?:alarm|reminder)$/,'').trim();
  if(cancel)return {kind:'cancel',reference};
  const target=change![2]!;
  const split=/^(.*?)(?: at (.+))?$/.exec(target)!;
  const days=repeat(split[1]!);
  const parsed=days?(split[2]?clock(split[2]):{}):clock(target.replace(/^at /,''));
  if(!parsed)return 'invalid';
  return {kind:'change',reference,...parsed,...(days?{days}:{})};
}
export function recurringEntries(items:EventAlarmStatus['items']):RecurringEntry[]{
  return items.filter((item):item is RecurringEntry=>!!item.label && !!item.recurrence && item.eventId.startsWith('buddy-reminder:'));
}
export function resolveAlarmReference(items:RecurringEntry[],reference:string,context?:{selected?:string;choices?:string[]}):RecurringEntry[]{
  const ref=clean(reference);
  if(ref==='it'||ref==='that'||ref==='that one'||ref==='that alarm')return context?.selected?items.filter(i=>i.id===context.selected):[];
  const number=ordinals.indexOf(ref)+1 || (/^\d+$/.test(ref)?Number(ref):0);
  if(number)return context?.choices?.[number-1]?items.filter(i=>i.id===context.choices![number-1]):[];
  if(ref==='alarm'||ref==='reminder'||ref==='')return items;
  const named=items.filter(i=>clean(i.label)===ref);
  if(named.length)return named;
  if(ref==='daily'||ref==='everyday')return items.filter(i=>i.recurrence.days.length===7);
  if(ref==='morning'||ref==='evening'||ref==='afternoon'){
    return items.filter(i=>{const h=Number(i.recurrence.time.slice(0,2));return ref==='morning'?h>=4&&h<12:ref==='afternoon'?h>=12&&h<18:h>=18;});
  }
  return [];
}
export function describeRecurring(item:RecurringEntry,rule=item.recurrence){
  return item.label+' — '+rule.days.map(d=>names[d-1]).join(', ')+' at '+rule.time+' ('+rule.zone+')';
}


// A time-only clarification must use the selected immutable alarm, not its
// old ordinal in a reordered inventory or a new alarm with the same label.
export function resolveAlarmMutationTarget(items:RecurringEntry[],mutation:AlarmMutation,utterance:string,context?:{selected?:string;choices?:string[];selectedSnapshot?:string;command:AlarmMutation}){
  const timeContinuation=!!context?.selected&&!!context.command.ambiguousHour&&/^(?:am|pm)$/i.test(utterance.trim());
  const matches=resolveAlarmReference(items,timeContinuation?'it':mutation.reference,context);
  return {matches,stale:timeContinuation&&(matches.length!==1||JSON.stringify(matches[0])!==context?.selectedSnapshot)};
}
