import type {Briefing,FreshResult} from './api';
import type {BriefingSelection} from './briefing-context';

export type QueryKind='email'|'event';
// null is an intentional unavailable result, not permission to use old data.
export type QuerySources=Partial<Record<QueryKind,string|null>>;
export function applyQueryResult(item:Briefing,kind:QueryKind,result:FreshResult|null):Briefing{
  if(kind==='email'){
    const digest=result?.kind==='email'?result.digest:null;
    return {...item,emails:[],gmailDigest:digest,incrementalReview:null,sourceStatus:digest?'available':'unavailable',truncated:!digest?.complete};
  }
  return {...item,events:result?.kind==='event'?result.events:[],calendarStatus:result?.kind==='event'?'available':'unavailable',calendarTruncated:result?.kind==='event'?result.truncated:false};
}
/** Fresh date/filter/page commands have priority over reading saved highlights.
 * Bare references are not searches. Explicit source changes stay independent. */
export function queryIntent(question:string,latest?:QueryKind):QueryKind|undefined{
  const q=question.trim().toLowerCase().replace(/[?.!]+$/,'');
  if(isQueryPage(q)){if(/emails?|messages?|gmail/.test(q))return 'email';if(/events?|meetings?|calendar/.test(q))return 'event';return latest;}
  if(/^(?:what other unread emails do i have|(?:read|show|summari[sz]e) (?:the )?(?:next|more|other) unread emails)$/.test(q))return undefined;
  if(latest&&/^(?:what about|how about|only|just) (?:today|tomorrow|yesterday|unread(?: ones)?|from .+|the last .+|last .+|since .+|between .+)$/.test(q))return latest;
  if(/^(?:more|next batch of|show (?:me )?more|read more|load more) (?:emails?|messages?|gmail results)$/.test(q))return 'email';
  if(/\b(?:remind|schedule|book|create|add|call|first|second|third|fourth|fifth|that|this one|it)\b/.test(q))return undefined;
  if(/^who (?:emailed|mailed) me\b|^which recruiters? emailed me\b/.test(q))return 'email';
  if(/\b(?:emails?|gmail|inbox|mail)\b/.test(q)&&(
      /\b(?:from|between|since|on \d|last|past|yesterday|fresh|new|recent|unread|subject)\b/.test(q)||
      /^(?:summari[sz]e|search|find|check|list)\b/.test(q)))return 'email';
  if(/^(?:show(?: me)?|list|check|read|what(?:'s| is) (?:on|in)|what (?:meetings|events|appointments))\b/.test(q)&&
      /\b(?:calendar|agenda|events|meetings|appointments)\b/.test(q)&&!/\b(?:next|again|highlight)\b/.test(q))return 'event';
  return undefined;
}
export function bareOrdinalIndex(question:string):number|undefined{
  const match=/^(?:(?:read|show|select|tell me (?:more )?about) )?(?:the )?(first|second|third|fourth|fifth|sixth|seventh|eighth|ninth|tenth|10|[1-9])(?: one| item)?[?.!]?$/i.exec(question.trim());
  if(!match)return undefined;
  const words=['first','second','third','fourth','fifth','sixth','seventh','eighth','ninth','tenth'];
  const index=/^\d/.test(match[1]!)?Number(match[1])-1:words.indexOf(match[1]!.toLowerCase());
  return index;
}
export function latestOrdinal(question:string,latest?:BriefingSelection['kind']):BriefingSelection|undefined{
  const index=bareOrdinalIndex(question);
  return latest&&index!==undefined?{kind:latest,index}:undefined;
}

export function isQueryPage(question:string){return /^(?:next page|more results|continue)[?.!]?$/i.test(question.trim())||/^(?:(?:show|read|load) (?:me )?)?(?:more|next(?: batch of)?|next page of) (?:emails?|messages?|gmail results|events?|meetings?|calendar results)[?.!]?$/i.test(question.trim());}
