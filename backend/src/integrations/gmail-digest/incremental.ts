import type { Mail } from '../google/client';

// Gmail documents newest-first ID ordering. Reverse only a complete bounded
// interval; do not mistake the newest page of an incomplete interval for its oldest.
export type IncrementalCursor = { start: number; end: number; pageToken?: string; upper?: number; crowdedPages?: (string|null)[]; crowdedDepth?:number; crowdedGoal?:number; tailLocated?:boolean; backlogNext?:boolean; mode?: "recent" | "reconcile"; arrivalSince?:number };
export type IncrementalPage = { ids: string[]; next: string | null };
export type IncrementalBatch = {
  items: Mail[]; ids: string[]; previouslyReviewed: number; newlyReceived?:number; complete: boolean;
  cursor: IncrementalCursor; bindingId: string; offeredIds?: string[]; pendingCount?:number; knownIds?:string[]; redactedIds?:string[];
};
export class ExpiredInboxCursor extends Error {}
export type IncrementalPort = {
  list: (from: number, to: number, limit: number, token?: string) => Promise<IncrementalPage>;
  known: (ids: string[]) => Promise<Set<string>>;
  read: (ids: string[]) => Promise<Mail[]>;
};
export const validBatchSize = (n: number) => Number.isInteger(n) && n >= 1 && n <= 25;

export async function oldestUnreadBatch(port: IncrementalPort, now: Date, limit: number, checkpoint?: IncrementalCursor): Promise<Omit<IncrementalBatch, 'bindingId'>> {
  if (!validBatchSize(limit)) throw Error('Invalid incremental batch size');
  const end = Math.floor(+now / 1000);
  if (!Number.isSafeInteger(end) || end <= 0) throw Error('Invalid inbox time');
  let start = checkpoint?.start ?? 0;
  const sweepEnd = checkpoint?.end ?? end;
  // Alternate a new-arrival pass with a bounded oldest-first reconciliation.
  // This detects older mail newly marked unread without rereading known metadata.
  let mode = checkpoint?.mode,arrivalSince=checkpoint?.arrivalSince;
  if (checkpoint && start >= sweepEnd) {
    mode = mode === 'recent' ? 'reconcile' : 'recent';
    arrivalSince=sweepEnd;
    start = mode === 'reconcile' ? 0 : Math.max(0,sweepEnd-1);
  }
  const scanEnd = checkpoint && checkpoint.start < sweepEnd ? sweepEnd : end;
  if (start < 0 || scanEnd > end || start >= scanEnd) throw Error('Invalid checkpoint');
  // IDs are inexpensive compared with individual message metadata. A complete
  // ID page avoids binary splitting sparse recent mail over the entire epoch.
  const idPageSize = 500;
  const maxLists = 12;
  const startedAt=Date.now();
  const exhausted=()=>calls>=maxLists||Date.now()-startedAt>=16000;
  let upper = (checkpoint?.pageToken||checkpoint?.crowdedPages?.length) ? Math.min(start + 1, scanEnd) :
    checkpoint?.upper ?? scanEnd;
  if (upper <= start || upper > scanEnd) throw Error('Invalid checkpoint interval');
  let path=checkpoint?.crowdedPages?.slice()??[];
  let tailLocated=checkpoint?.tailLocated??false;
  let depth=checkpoint?.crowdedDepth??(path.length-1),goal=checkpoint?.crowdedGoal;
  if(!Number.isSafeInteger(depth)||depth< -1||goal!==undefined&&(!Number.isSafeInteger(goal)||goal<0)||path.length>128||path.some(t=>t!==null&&(typeof t!=='string'||t.length>2048)))throw Error('Invalid crowded continuation');
  let token = path.length?path.at(-1)??undefined:checkpoint?.pageToken;
  let calls = 0;
  const list = (from:number,to:number,pageToken?:string) => {
    calls++;
    return port.list(from,to,idPageSize,pageToken);
  };
  let page: IncrementalPage;
  try {
    page = await list(start,upper,token);
    if (token && page.next === token) throw new ExpiredInboxCursor('Repeated continuation');
  } catch (error) {
    if (!token || !(error instanceof ExpiredInboxCursor)) throw error;
    token = undefined;path=[];tailLocated=false;depth=-1;goal=undefined;
    page = await list(start,upper);
  }
  const base = {end:scanEnd,...(mode?{mode}:{}),...(arrivalSince!==undefined?{arrivalSince}:{})};
  while (page.next && upper - start > 1) {
    if (exhausted()) return {items:[],ids:[],previouslyReviewed:0,complete:false,cursor:{...base,start,upper}};
    const mid = start + Math.floor((upper - start) / 2);
    const left = await list(start,mid);
    if (left.ids.length || left.next) {upper=mid;page=left;}
    else {
      start=mid;
      // If the prefix is empty the original IDs are still the newest page
      // of this suffix. Its token belongs to the original query, however.
      if(upper-start===1) {
        if(exhausted())return {items:[],ids:[],previouslyReviewed:0,complete:false,cursor:{...base,start,upper}};
        page=await list(start,upper);
      }
    }
  }
  // Gmail pages run newest-first, even inside a single second. Locate the
  // tail first, then consume pages backwards. Keep only bounded opaque tokens
  // and never jump over an earlier page on a retry or expired token.
  if(upper-start===1&&(page.next||path.length||goal!==undefined)){
    if(!path.length){path=[token??null];depth=0;}
    while(!tailLocated&&page.next&&(goal===undefined||depth<goal)){
      if(path.includes(page.next))return {items:[],ids:[],previouslyReviewed:0,complete:false,cursor:{...base,start,upper}};
      if(exhausted())return {items:[],ids:[],previouslyReviewed:0,complete:false,cursor:{...base,start,upper,crowdedPages:path,crowdedDepth:depth,...(goal!==undefined?{crowdedGoal:goal}:{}),tailLocated:false}};
      const following=page.next;
      try {page=await list(start,upper,following);}
      catch(error){
        if(!(error instanceof ExpiredInboxCursor))throw error;
        // Retain the unadvanced interval. The binding ledger skips prior reads.
        return {items:[],ids:[],previouslyReviewed:0,complete:false,cursor:{...base,start,upper}};
      }
      path.push(following);depth++;
      if(path.length>128)path.shift();
    }
    tailLocated=true;
  }
  const ids = [...new Set(page.ids)];
  const known = await port.known(ids);
  const unseen = ids.filter(id => !known.has(id));
  const fresh = [...unseen].reverse().slice(0,limit);
  const items = fresh.length ? await port.read(fresh) : [];
  if (items.length !== fresh.length || fresh.some(id => !items.some(item => item.id === id))) throw Error('Incomplete Gmail metadata');
  const remaining = unseen.length > fresh.length;
  if(path.length&&!remaining){path.pop();depth--;}
  const cursor:IncrementalCursor = path.length ? {...base,start,upper,crowdedPages:path,crowdedDepth:depth,tailLocated} :
    depth>=0 ? {...base,start,upper,crowdedGoal:depth} : remaining ? {...base,start,upper} : {...base,start:upper};
  const newlyReceived=arrivalSince!==undefined&&items.every(i=>i.internalDate!==undefined)?items.filter(i=>i.internalDate!>=arrivalSince!*1000).length:undefined;
  return { items, ids: fresh, previouslyReviewed: ids.length-unseen.length, knownIds:ids.filter(id=>known.has(id)), ...(newlyReceived!==undefined?{newlyReceived}:{}), complete: !remaining && !path.length && depth<0 && upper === scanEnd, cursor };
}
