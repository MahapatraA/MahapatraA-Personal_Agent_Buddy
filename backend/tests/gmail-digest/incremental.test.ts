import {describe,it,expect,vi} from 'vitest';
import {oldestUnreadBatch,ExpiredInboxCursor} from '../../src/integrations/gmail-digest/incremental';
import type {Mail} from '../../src/integrations/google/client';
const mail=(id:string):Mail=>({id,from:'a@example.com',date:'',subject:'Interview',snippet:'',text:''});
const now=new Date(100000);
describe('bounded incremental unread processing',()=>{
  it('narrows the oldest window regardless of newest-first provider order, then resumes and skips known metadata',async()=>{
    const rows=[{id:'a',at:4},{id:'b',at:10},{id:'c',at:20},{id:'d',at:90}];
    const seen=new Set<string>();
    const read=vi.fn(async(ids:string[])=>ids.map(mail));
    const port={
      list:vi.fn(async(from:number,to:number,limit:number,token?:string)=>{
        const ids=rows.filter(x=>x.at>=from&&x.at<to).sort((a,b)=>b.at-a.at).map(x=>x.id);
        const offset=Number(token??0);
        return {ids:ids.slice(offset,offset+limit),next:ids.length>offset+limit?String(offset+limit):null};
      }),known:async(ids:string[])=>new Set(ids.filter(id=>seen.has(id))),read
    };
    const first=await oldestUnreadBatch(port,now,2);
    expect(new Set(first.ids)).toEqual(new Set(['a','b']));
    expect(first.complete).toBe(false); first.ids.forEach(id=>seen.add(id));
    const second=await oldestUnreadBatch(port,now,2,first.cursor);
    expect(second.ids).toEqual(expect.arrayContaining(['c','d']));
    expect(second.complete).toBe(true);
    second.ids.forEach(id=>seen.add(id));
    rows.push({id:'new',at:110});
    const third=await oldestUnreadBatch(port,new Date(120000),2,second.cursor);
    expect(third.ids).toEqual(['new']);
    // A provider overlap cannot make an already reviewed ID new again.
    const overlap=await oldestUnreadBatch({...port,known:async()=>new Set(['new'])},new Date(120000),2,second.cursor);
    expect(overlap.ids).toEqual([]);expect(overlap.previouslyReviewed).toBe(1);
    expect(read.mock.calls.every(([ids])=>ids.length<=2)).toBe(true);
  });
  it('paginates a crowded second without advancing the checkpoint and refuses invalid or failed reads',async()=>{
    const read=vi.fn(async(ids:string[])=>ids.map(mail));
    const port={list:vi.fn(async(from:number,to:number,_limit:number,token?:string)=>from<=4&&to>4?{ids:token?['c']:['a','b'],next:token?null:'next'}:{ids:[],next:null}),known:async()=>new Set<string>(),read};
    const first=await oldestUnreadBatch(port,now,2);
    expect(first.ids).toEqual(['c']);
    expect(first.cursor).toMatchObject({start:4,end:100,crowdedPages:[null],tailLocated:true});
    expect((await oldestUnreadBatch(port,now,2,first.cursor)).ids).toEqual(['b','a']);
    read.mockRejectedValueOnce(Error('revoked'));
    await expect(oldestUnreadBatch(port,now,2)).rejects.toThrow('revoked');
    await expect(oldestUnreadBatch(port,now,0)).rejects.toThrow('Invalid');
  });
});

it('reconciles older unread arrivals and recovers an expired cursor without rereading reviewed metadata',async()=>{
  const rows=[{id:'seen',at:3},{id:'old-new',at:20}], seen=new Set(['seen']);
  const read=vi.fn(async(ids:string[])=>ids.map(mail));
  const port={list:vi.fn(async(from:number,to:number,limit:number,token?:string)=>{
    if(token==='expired')throw new ExpiredInboxCursor('expired');
    const ids=rows.filter(x=>x.at>=from&&x.at<to).map(x=>x.id);
    return {ids:ids.slice(0,limit),next:null};
  }),known:async(ids:string[])=>new Set(ids.filter(id=>seen.has(id))),read};
  const reconcile=await oldestUnreadBatch(port,now,2,{start:90,end:90,mode:'recent'});
  expect(reconcile.ids).toEqual(['old-new']);
  expect(reconcile.previouslyReviewed).toBe(1);
  expect(reconcile.cursor.mode).toBe('reconcile');
  const resumed=await oldestUnreadBatch(port,now,2,{start:3,end:100,pageToken:'expired'});
  expect(resumed.ids).toEqual([]);
  expect(resumed.cursor.start).toBe(4);
  expect(read.mock.calls.every(([ids])=>!ids.includes('seen'))).toBe(true);
  port.list.mockRejectedValueOnce(Error('revoked'));
  await expect(oldestUnreadBatch(port,now,2,{start:3,end:100,pageToken:'expired'})).rejects.toThrow('revoked');
});

it('separates provider-confirmed arrivals from previously unseen historical unread messages',async()=>{
  const port={list:vi.fn().mockResolvedValue({ids:['arrived','historical','known'],next:null}),known:async()=>new Set(['known']),read:async(ids:string[])=>ids.map(id=>({...mail(id),internalDate:id==='arrived'?95000:1000}))};
  const result=await oldestUnreadBatch(port,now,3,{start:90,end:90,mode:'recent'});
  expect(result.ids).toEqual(['historical','arrived']);
  expect(result.previouslyReviewed).toBe(1);
  expect(result.newlyReceived).toBe(1);
});

it('handles the audit sparse epoch workload with one ID request and ten metadata reads',async()=>{
  const instant=new Date('2026-12-30T00:00:00Z'),end=+instant/1000;
  const rows=Array.from({length:11},(_,i)=>({id:'m'+i,at:end-11+i}));
  const known=new Set<string>();
  const list=vi.fn(async(from:number,to:number,size:number)=>{
    const ids=rows.filter(r=>r.at>=from&&r.at<to).reverse().map(r=>r.id);
    return {ids:ids.slice(0,size),next:ids.length>size?'next':null};
  });
  const read=vi.fn(async(ids:string[])=>ids.map(mail));
  const port={list,read,known:async(ids:string[])=>new Set(ids.filter(id=>known.has(id)))};
  const first=await oldestUnreadBatch(port,instant,10);
  expect(first.ids).toEqual(rows.slice(0,10).map(r=>r.id));
  expect(first.previouslyReviewed).toBe(0);
  expect(first.complete).toBe(false);
  expect(list).toHaveBeenCalledTimes(1);
  expect(read).toHaveBeenCalledWith(first.ids);
  first.ids.forEach(id=>known.add(id));
  const second=await oldestUnreadBatch(port,instant,10,first.cursor);
  expect(second.ids).toEqual(['m10']);expect(second.complete).toBe(true);
  expect(list).toHaveBeenCalledTimes(2);
});

it('locates the oldest provider page inside a crowded second and resumes without double-reading',async()=>{
  const rows=Array.from({length:503},(_,i)=>'m'+i).reverse(),seen=new Set<string>();
  const list=vi.fn(async(from:number,to:number,size:number,token?:string)=>{
    const all=from<=4&&to>4?rows:[];
    const offset=Number(token??0);
    return {ids:all.slice(offset,offset+size),next:offset+size<all.length?String(offset+size):null};
  });
  const read=vi.fn(async(ids:string[])=>ids.map(mail));
  const port={list,read,known:async(ids:string[])=>new Set(ids.filter(id=>seen.has(id)))};
  let cursor;
  for(let n=0;n<15&&seen.size<5;n++){
    const result=await oldestUnreadBatch(port,now,2,cursor);
    expect(result.ids).toEqual(Array.from({length:result.ids.length},(_,i)=>'m'+(seen.size+i)));
    result.ids.forEach(id=>seen.add(id));cursor=result.cursor;
  }
  expect(seen.size).toBeGreaterThanOrEqual(5);
  expect(read.mock.calls.every(([ids])=>ids.length<=2)).toBe(true);
});

it('resumes crowded discovery beyond the bounded token stack and later revisits earlier blocks',async()=>{
  // Synthetic provider yields many short pages in one second, including a
  // tail more than 128 pages deep. No arbitrary message is discarded.
  const count=132,seen=new Set<string>();
  const list=vi.fn(async(from:number,to:number,_size:number,token?:string)=>{
    if(!(from<=4&&to>4))return {ids:[],next:null};
    const at=Number(token??0);return {ids:['m'+(count-1-at)],next:at<count-1?String(at+1):null};
  });
  const port={list,read:async(ids:string[])=>ids.map(mail),known:async(ids:string[])=>new Set(ids.filter(id=>seen.has(id)))};
  let cursor;
  for(let n=0;n<190&&seen.size<count;n++){
    list.mockClear();
    const result=await oldestUnreadBatch(port,now,1,cursor);
    expect(list.mock.calls.length).toBeLessThanOrEqual(12);
    for(const id of result.ids){expect(id).toBe('m'+seen.size);seen.add(id);}
    cursor=result.cursor;
    expect(cursor.crowdedPages?.length??0).toBeLessThanOrEqual(128);
  }
  expect(seen.size).toBe(count);
});
