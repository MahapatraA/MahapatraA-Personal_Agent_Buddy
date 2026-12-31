import { contextualActionIntent, contextualText } from './briefing-followup';
import { deviceTimezone } from './schedule-display';

export type TimingSource={kind:'alarm'|'reminder';id:string;at:number;label:string};
export type TimingPort={
  version:number;enabled:boolean;current:()=>boolean;
  review:(command:string)=>Promise<boolean>;valid:(source:TimingSource)=>Promise<boolean>;
};
type Draft={key:string;duration?:number;minutes?:number;until:number};
const unavailable={text:'Select the current alarm or reminder again. Nothing was scheduled.'};
const amount=(n:string,unit:string)=>Number(n)*(/^h/i.test(unit)?60:1);
const stamp=(at:number,zone:string)=>{
  const p=Object.fromEntries(new Intl.DateTimeFormat('en-CA',{timeZone:zone,year:'numeric',month:'2-digit',day:'2-digit',hourCycle:'h23',hour:'2-digit',minute:'2-digit'}).formatToParts(at).map(x=>[x.type,x.value]));
  return p.year+'-'+p.month+'-'+p.day+' at '+p.hour+':'+p.minute;
};
// No labels or inventory identifiers cross the device boundary. Even the
// derived time and fixed title require review before an action-only request.
export class LocalTiming {
  private draft?:Draft;
  reset(){this.draft=undefined;}
  async prepare(raw:string,source:TimingSource|undefined,port:TimingPort,now=Date.now()):Promise<{text:string}|{command:string}|null>{
    const prior=this.draft;this.reset();
    const q=contextualText(raw);
    const target=/\b(?:that|this|the) (alarm|reminder)\b/i.exec(q);
    const text=target?q.replace(target[0],'it'):q;
    const action=contextualActionIntent(text);
    const duration=/^(?:for |duration |make it )?(\d{1,3}) (minutes?|mins?|hours?|hrs?)$/i.exec(q);
    const lead=/^(?:remind me )?(\d{1,5}) (minutes?|mins?|hours?|hrs?) before$/i.exec(q);
    if(!action&&!(prior&&(duration||lead)))return null;
    if(!source||target&&source.kind!==target[1].toLowerCase()||action?.kind)return unavailable;
    if(!port.enabled||!port.current())return {text:'Enable Actions and select the item again. Nothing was scheduled.'};
    const zone=deviceTimezone();
    const key=JSON.stringify([source.kind,source.id,source.at,source.label,port.version,zone]);
    if(!action&&(prior?.key!==key||prior.until<=now))return unavailable;
    const draft:Draft=action?{key,until:now+120000}:{...prior!};
    const length=duration??/\bfor (\d{1,3}) (minutes?|mins?|hours?|hrs?)\b/i.exec(text);
    const offset=lead??/\bremind me (\d{1,5}) (minutes?|mins?|hours?|hrs?) before\b/i.exec(text);
    if(action?.mode==='calendar'&&!/^schedule (?:it|that|this one)(?: (?:on|in) my calendar)?(?: for \d+ (?:minutes?|mins?|hours?|hrs?))?(?:(?:,? and|,? then|,)? remind me \d+ (?:minutes?|mins?|hours?|hrs?) before(?: it)?)?$/i.test(text.replace(/^(?:add|create|book) /i,'schedule ')))return unavailable;
    if(length)draft.duration=amount(length[1],length[2]);
    if(offset)draft.minutes=amount(offset[1],offset[2]);
    if(source.at<=now||!Number.isFinite(source.at))return unavailable;
    const alarm=action?.mode==='reminder';
    if(!alarm&&(!draft.duration||draft.duration>480)){
      this.draft=draft;return {text:'How long should the Calendar event last? State 1 to 480 minutes.'};
    }
    if(draft.minutes===undefined||draft.minutes>10080||alarm&&!draft.minutes){
      if(!alarm)this.draft=draft;
      return {text:'Specify an explicit reminder offset in minutes before the selected time.'};
    }
    if(source.at-draft.minutes*60000<=now+5000)return {text:'That reminder time is already past or too close. Nothing was scheduled.'};
    const command=alarm?'Set an alarm for Advance alert '+stamp(source.at-draft.minutes*60000,zone):
      'Schedule a calendar event called Time block '+stamp(source.at,zone)+' for '+draft.duration+' minutes remind me '+draft.minutes+' minutes before';
    try{
      if(!await port.valid(source)||!port.current())return unavailable;
      if(!await port.review(command+' ('+zone+')'))return {text:'Cancelled. Nothing was scheduled.'};
      if(!port.current()||!await port.valid(source)||!port.current()||deviceTimezone()!==zone||Date.now()>=draft.until)return unavailable;
      return {command};
    }catch{return unavailable;}
  }
}
