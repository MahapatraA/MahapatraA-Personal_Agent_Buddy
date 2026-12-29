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
    expect(first.cursor).toEqual({start:4,end:100,pageToken:'next'});
    expect((await oldestUnreadBatch(port,now,2,first.cursor)).ids).toEqual(['c']);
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
  const port={list:vi.fn().mockResolvedValue({ids:['historical','arrived','known'],next:null}),known:async()=>new Set(['known']),read:async(ids:string[])=>ids.map(id=>({...mail(id),internalDate:id==='arrived'?95000:1000}))};
  const result=await oldestUnreadBatch(port,now,3,{start:90,end:90,mode:'recent'});
  expect(result.ids).toEqual(['historical','arrived']);
  expect(result.previouslyReviewed).toBe(1);
  expect(result.newlyReceived).toBe(1);
});
