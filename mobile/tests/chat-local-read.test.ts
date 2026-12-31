import {describe,it,expect,vi} from 'vitest';
import {ChatLocalReads} from '../src/chat-local-read';
const rows=[{id:'a',label:'Morning',at:5000},{id:'b',label:'Interview',at:8000}];
function fixture(){
 const session=new ChatLocalReads(),read=vi.fn().mockResolvedValue({rows,available:true,partial:false}),current=vi.fn(()=>true),now=vi.fn(()=>1000);
 return {session,read,current,now,send:(message:string)=>session.answer(message,{read,current,now})};
}
describe('ordinary private local context',()=>{
 it('lists, selects, resolves pronouns and names only against exact latest rows',async()=>{
  const f=fixture();
  expect((await f.send('Show my alarms')).text).toContain('2. Interview');
  expect((await f.send('Read it')).text).toContain('No unique');
  expect((await f.send('The second one')).text).toContain('Interview');
  expect((await f.send('When is it?')).text).toContain('Interview');
  expect((await f.send('Read the Morning alarm')).text).toContain('Morning');
  expect(f.read).toHaveBeenCalledWith('alarm');
 });
 it('does not fall through to older server results on stale, changed, ambiguous or wrong-source references',async()=>{
  const f=fixture();await f.send('Show my alarms');
  expect((await f.send('Read the second email')).text).toContain('fresh query');
  expect((await f.send('Read the interview email')).handled).toBe(true);
  expect((await f.send('More emails')).handled).toBe(true);
  f.read.mockResolvedValueOnce({available:true,partial:false,rows:[{...rows[1],at:9999}]});
  expect((await f.send('Read second alarm')).text).toContain('changed');
  expect((await f.send('Schedule it')).handled).toBe(true);
  expect((await f.send('Cancel the second alarm')).handled).toBe(true);
  expect((await f.send('Change it to 7 AM')).handled).toBe(true);
  f.session.clearSelection();
  expect((await f.send('The first one')).text).toContain('expired');
  expect((await f.send('Show my emails')).handled).toBe(false);
  expect((await f.send('Read second email')).handled).toBe(false);
 });
 it('suppresses delayed private results when the owner or foreground changes and reports bounded coverage',async()=>{
  const f=fixture();
  f.read.mockImplementationOnce(async()=>{f.current.mockReturnValue(false);return {rows,available:true,partial:false};});
  expect(await f.send('List my reminders')).toEqual({handled:true});
  f.current.mockReturnValue(true);
  f.read.mockResolvedValueOnce({rows,available:true,partial:true});
  expect((await f.send('What is my next reminder')).text).toContain('other items may exist');
  expect((await f.send('Read it')).text).toContain('Morning');
 });
});

it('keeps missed-call references local, disambiguates names and expires revoked and changed rows',async()=>{
 const f=fixture();
 const calls=Array.from({length:12},(_,i)=>({id:String(i),number:'+1234'+i,label:i<2?'Alex':'Caller '+i,at:900-i,count:2}));
 f.read.mockResolvedValue({available:true,rows:calls,partial:false});
 expect((await f.send('Who called me?')).text).toContain('2 missed');
 expect(f.read).toHaveBeenCalledWith('call');
 expect((await f.send('Read the Alex caller')).text).toContain('No unique');
 expect((await f.send('Read second caller')).text).toContain('+12341');
 expect((await f.send('Call that person back')).handled).toBe(true);
 expect((await f.send('Next page')).text).toContain('1. Caller 10');
 expect((await f.send('Read first call')).text).toContain('Caller 10');
 f.read.mockResolvedValue({available:false,rows:[],partial:false});
 expect((await f.send('Read it')).text).toContain('changed');
 expect((await f.send('Read it')).text).toContain('expired');
});

it('rechecks the selected device row after local review and sends only an approved action draft',async()=>{
 const f=fixture(),at=Date.now()+86400000;
 const inventory={available:true,partial:false,rows:[{id:'private',label:'Secret appointment',at}]};
 f.read.mockResolvedValue(inventory);
 const review=vi.fn().mockResolvedValue(true);
 const send=(q:string,version=1)=>f.session.answer(q,{...f,now:Date.now,actions:{version,current:f.current,enabled:true,review}});
 await send('List alarms');
 expect((await send('Put it on my Calendar')).text).toContain('How long');
 expect((await send('45 minutes')).text).toContain('offset');
 const answer=await send('15 minutes before');
 expect(answer.command).toContain('for 45 minutes remind me 15 minutes before');
 expect(JSON.stringify([answer,review.mock.calls])).not.toMatch(/Secret|private/);
 await send('Schedule it');
 expect((await send('30 minutes',2)).command).toBeUndefined();
 review.mockResolvedValueOnce(false);
 expect((await send('Remind me 10 minutes before it')).text).toContain('Cancelled');
 review.mockImplementationOnce(async()=>{f.read.mockResolvedValue({...inventory,rows:[]});return true;});
 expect((await send('Remind me 10 minutes before it')).command).toBeUndefined();
});
