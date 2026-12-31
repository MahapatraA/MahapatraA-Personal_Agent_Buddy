import { LocalTiming,type TimingPort } from './local-timing';
// Unlocked, explicit device/owner-scoped inventory. Rows and references stay
// on the phone; they are never included in a chat or model request.
export type LocalReadKind='alarm'|'reminder'|'call';
export type LocalReadRow={id:string;label:string;at:number;count?:number;number?:string|null};
export type LocalReadInventory={rows:LocalReadRow[];partial:boolean;available:boolean;notice?:string};
type Snapshot={kind:LocalReadKind;until:number;rows:LocalReadRow[];selected?:number;offset:number};
export type LocalReadPort={actions?:Omit<TimingPort,'valid'>;current:()=>boolean;read:(kind:LocalReadKind)=>Promise<LocalReadInventory>;now:()=>number};
const normalize=(text:string)=>text.trim().replace(/^(?:hey[ ,]+)?buddy[,: ]+/i,'').replace(/^(?:(?:can|could|would) you(?: please)?|please) +/i,'').replace(/[.!?]+$/,'').toLowerCase();
const ordinal=['first','second','third','fourth','fifth','sixth','seventh','eighth','ninth','tenth'];
const safe=(value:string)=>value.replace(/[\p{Cc}\p{Cf}]/gu,' ').trim().slice(0,100);
const detail=(row:LocalReadRow)=>safe(row.label)+(row.count?' ('+row.count+' missed'+(row.number&&row.number!==row.label?', '+row.number:'')+')':'')+' at '+new Date(row.at).toLocaleString();
export class ChatLocalReads {
  private timing=new LocalTiming();
  private snapshot:Snapshot|undefined;
  // An expired or interrupted device selection cannot fall back to an older
  // backend result. Retain the fence until a genuinely fresh user request.
  private fence=false;
  clearSelection(){this.timing.reset();this.snapshot=undefined;}
  async answer(raw:string,port:LocalReadPort):Promise<{handled:boolean;text?:string;command?:string}>{
    const text=normalize(raw);
    if(text.length>350||/[\p{Cc}\p{Cf}]/u.test(text))return {handled:false};
    const calls=/^(?:who called me|(?:show|read|list|check|what are) (?:me )?(?:my )?missed calls)(?: (?:in |over )?the last 24 hours)?$/.test(text);
    const page=/^(?:next page|more results|continue)$/.test(text)&&this.fence;
    const list=/^(?:(?:show|read|list|check|what are) (?:me )?(?:my )?(?:pending |upcoming )?(?:buddy |device |standalone )?(alarms|reminders)|(?:what(?:'s| is)|when(?:'s| is)) (?:my )?(?:next|upcoming) (?:buddy |device |standalone )?(alarm|reminder))$/.exec(text);
    const ref=/^(?:(?:read|show|select|tell me (?:more )?about|when is) (.+)|((?:the )?(?:first|second|third|fourth|fifth|sixth|seventh|eighth|ninth|tenth|10|[1-9])(?: one| alarm| reminder| call| caller)?)|(?:tell me more|read again))$/.exec(text);
    const target=ref?.[1]??ref?.[2]??(ref?'it':undefined);
    const numbered=target&&/^(?:the )?(first|second|third|fourth|fifth|sixth|seventh|eighth|ninth|tenth|10|[1-9])(?: one| item| alarm| reminder| call| caller| email| event| meeting)?$/.exec(target);
    const pronoun=target&&/^(?:it|that|this|that one|this one|the same one|again)$/.test(target);
    const named=target&&/^the (.+) (alarm|reminder|call|caller)$/.exec(target);
    const contextual=!!(numbered||pronoun||named);
    const reply=(value:string)=>({handled:true,text:value});
    const local=this.snapshot;
    if(this.fence&&port.actions&&local&&local.kind!=='call'&&local.until>port.now()){
      const row=local.rows[local.selected??(local.rows.length===1?0:-1)];
      const proposal=await this.timing.prepare(raw,row?{...row,kind:local.kind}:undefined,{
        ...port.actions,valid:async()=>{
          const latest=await port.read(local.kind);
          return !!row&&this.snapshot===local&&local.until>port.now()&&latest.available&&latest.rows.some(r=>same(row,r,local.kind,port.now()));
        }
      },port.now());
      if(proposal)return port.current()?{handled:true,...proposal}:{handled:true};
    }else this.timing.reset();
    if(!list&&!calls&&!contextual&&!page){
      const staleOtherSource=!!target&&/^the .+ (?:email|event|meeting|appointment|caller)$/.test(target)||/^(?:next page|more results|continue|(?:show|read|list) (?:more|the next) (?:emails?|events?|meetings?)|more (?:emails?|events?|meetings?)|(?:show|find|list|read) (?:all )?(?:unread )?emails? from (?:this|that|the same) sender)$/.test(text);
      if(this.fence&&(staleOtherSource||/\b(?:it|that|this one|the same one|first|second|third|previous)\b/i.test(text)&&/^(?:schedule|remind|change|cancel|read|show|tell|when|what|repeat|refresh|check|call|book|add|create)\b/i.test(text)))
        return reply('Choose a fresh explicit source and state the exact action or item. No earlier result was reused and nothing changed.');
      this.snapshot=undefined;this.fence=false;return {handled:false};
    }
    if(!list&&!calls&&!this.fence)return {handled:false};
    if(!port.current())return {handled:true};
    if(list||calls){
      this.snapshot=undefined;this.fence=true;
      const kind:LocalReadKind=calls?'call':(list![1]??list![2]).startsWith('alarm')?'alarm':'reminder';
      let inventory:LocalReadInventory;
      try{inventory=await port.read(kind);}catch{return port.current()?reply('Unable to read '+kind+'s right now.'):{handled:true};}
      if(!port.current())return {handled:true};
      if(!inventory.available)return reply(kind+' source unavailable.');
      const rows=inventory.rows.filter(r=>Number.isFinite(r.at)&&(kind==='call'?r.at<port.now():r.at>=port.now())).sort((a,b)=>(kind==='call'?b.at-a.at:a.at-b.at)||a.id.localeCompare(b.id)).slice(0,100);
      const partial=inventory.partial||inventory.rows.length>rows.length;
      const next=!!list?.[2];
      this.snapshot={kind,rows,offset:0,until:port.now()+120000,...(next&&rows.length?{selected:0}:{})};
      return reply((rows.length?(next?detail(rows[0]!):rows.slice(0,10).map((r,i)=>(i+1)+'. '+detail(r)).join('\n')):kind==='call'?'No missed calls returned.':'No pending '+kind+'s returned.')+(rows.length>10?' Say next page.':'')+(partial?' Only the returned bounded inventory was checked; other items may exist.':'')+(inventory.notice?' '+inventory.notice:''));
    }
    const view=this.snapshot;
    if(!view||view.until<=port.now())return reply('That device result expired. List the source again. No earlier result was reused.');
    if(page){
      const offset=view.offset+10,rows=view.rows.slice(offset,offset+10);
      if(!rows.length)return reply('No more items in this snapshot.');
      const latest=await port.read(view.kind).catch(()=>null);
      if(!port.current())return {handled:true};
      if(!latest?.available||rows.some(row=>!latest.rows.some(r=>same(row,r,view.kind,port.now())))){
        this.snapshot=undefined;return reply('This inventory changed or is unavailable. List it again.');
      }
      this.snapshot={...view,offset,selected:undefined};
      return reply(rows.map((r,i)=>(i+1)+'. '+detail(r)).join('\n')+(view.rows.length>offset+10?' Say next page.':''));
    }
    if(target&&/\b(?:email|event|meeting)$/.test(target))return reply('Start a fresh query for that source first. No older result was reused.');
    if(target&&/\b(?:alarm|reminder|call|caller)$/.test(target)&&!target.replace(/caller$/,'call').endsWith(view.kind))return reply('List that source first. No earlier result was reused.');
    let index:number|undefined;
    if(numbered)index=view.offset+(/^\d/.test(numbered[1])?Number(numbered[1])-1:ordinal.indexOf(numbered[1]));
    else if(pronoun)index=view.selected??(view.rows.length===1?0:undefined);
    else if(named){const matches=view.rows.map((row,i)=>({row,i})).filter(x=>safe(x.row.label).toLowerCase()===named[1]);if(matches.length===1)index=matches[0]!.i;}
    const row=index===undefined?undefined:view.rows[index];
    if(!row){this.snapshot={...view,selected:undefined};return reply('No unique current '+view.kind+'. State its exact number or title from the list.');}
    let latest:LocalReadInventory;try{latest=await port.read(view.kind);}catch{return port.current()?reply('The source is unavailable; repeat the query.'):{handled:true};}
    if(!port.current())return {handled:true};
    if(!latest.available||!latest.rows.some(r=>same(row,r,view.kind,port.now()))){
      this.snapshot=undefined;return reply('The selected item is no longer available or changed. List the source again.');
    }
    this.snapshot={...view,selected:index};
    return reply(detail(row)+(latest.notice?' '+latest.notice:''));
  }
}

function same(row:LocalReadRow,r:LocalReadRow,kind:LocalReadKind,now:number){
  return r.id===row.id&&r.at===row.at&&r.label===row.label&&r.count===row.count&&r.number===row.number&&(kind==='call'?r.at<now:r.at>=now);
}
