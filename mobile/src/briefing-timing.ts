/** Date-only and explicitly zoned times are facts about the saved text, not
 * confirmed obligations. Unzoned times are never converted to an instant. */
export function literalTiming(text:string|undefined):{day:string;clock?:string;at?:number}|null{
  if(!text)return null;
  const s=text.trim();
  const months=['jan','feb','mar','apr','may','jun','jul','aug','sep','oct','nov','dec'];
  const name='(?:January|February|March|April|May|June|July|August|September|October|November|December|Jan|Feb|Mar|Apr|Jun|Jul|Aug|Sep|Oct|Nov|Dec)';
  const make=(y:string,m:string,d:string)=>y+'-'+String(months.indexOf(m.slice(0,3).toLowerCase())+1).padStart(2,'0')+'-'+d.padStart(2,'0');
  const normalized=s.replace(new RegExp('(\\d{1,2})(?:st|nd|rd|th)? ('+name+') (\\d{4})','gi'),(_a,d,m,y)=>make(y,m,d))
    .replace(new RegExp('('+name+') (\\d{1,2})(?:st|nd|rd|th)?,? (\\d{4})','gi'),(_a,m,d,y)=>make(y,m,d));
  const m=/^(?:on|for|by|before|no later than|until|due(?: date)?(?: is)?(?: on| by)?[: ]?|deadline(?: is)?[: ]?|expires on|submission closes)\s*(\d{4}-\d{2}-\d{2})(?:,? (?:at )?(\d{1,2})(?::([0-5]\d))?\s*(am|pm)?(?:\s*(UTC|GMT|[+-]\d{2}:?\d{2}))?)?$/i.exec(normalized);
  if(!m)return null;
  const day=m[1]!, base=Date.parse(day+'T00:00:00Z');
  if(!Number.isFinite(base)||new Date(base).toISOString().slice(0,10)!==day)return null;
  if(!m[2])return {day};
  const hour=Number(m[2]),minute=Number(m[3]??'0'),period=m[4]?.toLowerCase();
  if(period?(hour<1||hour>12):(hour>23||m[3]===undefined))return null;
  const clock=String(period?hour%12+(period==='pm'?12:0):hour).padStart(2,'0')+':'+String(minute).padStart(2,'0');
  const zone=m[5]?.toUpperCase();
  const suffix=zone==='UTC'||zone==='GMT'?'Z':zone?.replace(/^([+-]\d{2})(\d{2})$/,'$1:$2');
  const at=suffix?Date.parse(day+'T'+clock+':00'+suffix):NaN;
  return {day,clock,...(Number.isFinite(at)?{at}:{})};
}
export const deadlineCue=(kind:string,timing?:string)=>kind==='deadline'||/^(?:by|before|due|deadline|within|no later than|until|expires|submission closes)\b/i.test(timing??'');
export const calendarDeadline=(title:string)=>/\b(?:deadline|due date|due|submission closes|expires|last date)\b/i.test(title);
export function localDay(at:number){
  const d=new Date(at);
  return d.getFullYear()+'-'+String(d.getMonth()+1).padStart(2,'0')+'-'+String(d.getDate()).padStart(2,'0');
}
