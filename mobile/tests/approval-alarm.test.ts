import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { Approval, BuddyApi } from '../src/api';
const native = vi.hoisted(() => ({
  status: vi.fn(), addStandalone: vi.fn(), add: vi.fn()
}));
vi.mock('../src/event-alarm', () => ({ eventAlarm: native }));
import { PreferencesController } from '../src/preferences';
import { decideWithAlarm } from '../src/approval-alarm';
const item: Approval = {id:'00000000-0000-4000-8000-000000000001',runId:'00000000-0000-4000-8000-000000000002',kind:'schedule_reminder',status:'pending',
  payload:{kind:'schedule_reminder',scheduledAt:'2031-01-01T01:00:00Z',deviceAlarm:{title:'Interview'}},fingerprint:'a'.repeat(64),
  resultId:null,errorCode:null,createdAt:'2031-01-01T00:00:00Z',expiresAt:'2031-01-01T00:10:00Z',decidedAt:null};
const executed = {...item,status:'executed' as const,resultId:item.id,payload:null};
const allowed = {supported:true,exact:true,notifications:true,audible:true,standaloneSupported:true};
describe('device reminder approval handoff', () => {
  beforeEach(() => { vi.resetAllMocks(); native.status.mockResolvedValue(allowed); native.addStandalone.mockResolvedValue({}); });
  function fixture() {
    const decide = vi.fn().mockResolvedValue(executed);
    return {decide, api:{decideApproval:decide} as unknown as BuddyApi};
  }
  it('requires permission then exact approval before registering; reports only confirmed native success', async () => {
    const {decide,api}=fixture();
    const result=await decideWithAlarm(api,'owner',item,'approve',false,()=>true);
    expect(decide).toHaveBeenCalledExactlyOnceWith(item.id,item.fingerprint,'approve',true);
    expect(native.addStandalone).toHaveBeenCalledExactlyOnceWith('owner',item.id,'Interview','2031-01-01T01:00:00Z',undefined,expect.any(Function));
    expect(result.notice).toContain('registered');
    native.addStandalone.mockRejectedValueOnce(Error('not registered'));
    expect((await decideWithAlarm(api,'owner',item,'approve',false,()=>true)).notice).toContain('not confirmed');
  });
  it('fails closed if permission is missing, the user declines or the session changes', async () => {
    const {decide,api}=fixture();
    native.status.mockResolvedValueOnce({...allowed,exact:false});
    await expect(decideWithAlarm(api,'owner',item,'approve',false,()=>true)).rejects.toThrow('permissions');
    expect(decide).not.toHaveBeenCalled(); expect(native.addStandalone).not.toHaveBeenCalled();
    decide.mockResolvedValueOnce({...item,status:'rejected',payload:null});
    await decideWithAlarm(api,'owner',item,'reject',false,()=>true);
    expect(native.addStandalone).not.toHaveBeenCalled();
    let current=true;decide.mockImplementationOnce(async()=>{current=false;return executed;});
    expect((await decideWithAlarm(api,'owner',item,'approve',false,()=>current)).notice).toContain('not confirmed');
    expect(native.addStandalone).not.toHaveBeenCalled();
  });
  it('does not register an unknown or failed authorization', async () => {
    const {decide,api}=fixture();
    decide.mockResolvedValueOnce({...executed,resultId:'different'});
    expect((await decideWithAlarm(api,'owner',item,'approve',false,()=>true)).notice).toContain('not confirmed');
    decide.mockResolvedValueOnce({...executed,status:'failed',resultId:null});
    expect((await decideWithAlarm(api,'owner',item,'approve',false,()=>true)).notice).toContain('not completed');
    expect(native.addStandalone).not.toHaveBeenCalled();
  });
});

it('requires upgraded native support and new explicit recurrence consent before passing the exact rule',async()=>{
  vi.resetAllMocks();
  const recurrence={zone:'UTC',time:'01:00',days:[1,3]};
  const repeating={...item,payload:{kind:'schedule_reminder' as const,scheduledAt:'2031-01-01T01:00:00Z',deviceAlarm:{title:'Interview',recurrence}}};
  const decide=vi.fn().mockResolvedValue(executed), api={decideApproval:decide} as unknown as BuddyApi;
  native.status.mockResolvedValue(allowed);
  await expect(decideWithAlarm(api,'owner',repeating,'approve',false,()=>true)).rejects.toThrow('permissions');
  expect(decide).not.toHaveBeenCalled();
  native.status.mockResolvedValue({...allowed,recurringSupported:true});
  native.addStandalone.mockResolvedValue({});
  await decideWithAlarm(api,'owner',repeating,'approve',false,()=>true);
  expect(decide).toHaveBeenCalledExactlyOnceWith(item.id,item.fingerprint,'approve',true,true);
  expect(native.addStandalone).toHaveBeenCalledExactlyOnceWith('owner',item.id,'Interview','2031-01-01T01:00:00Z',recurrence,expect.any(Function));
});

it('fences a pending recurring-alarm registration when Actions is revoked or the account changes',async()=>{
  vi.resetAllMocks();
  let stored:string|null=null;
  const prefs=new PreferencesController({read:async()=>stored,write:async v=>{stored=v},clear:async()=>{stored=null}},'https://buddy.example',()=>{});
  await prefs.open('owner',false); await prefs.change('owner',{allowActions:true});
  const rule={zone:'Asia/Kolkata',time:'06:30',days:[1,3]};
  const repeating={...item,payload:{kind:'schedule_reminder' as const,scheduledAt:'2031-01-01T01:00:00Z',deviceAlarm:{title:'Interview',recurrence:rule}}};
  native.status.mockResolvedValue({...allowed,recurringSupported:true});
  const current=()=>prefs.snapshot().owner==='owner' && prefs.snapshot().prefs.allowActions && !prefs.snapshot().busy;
  const decide=vi.fn().mockImplementation(async()=>{await prefs.change('owner',{allowActions:false});return executed;});
  const api={decideApproval:decide} as unknown as BuddyApi;
  expect((await decideWithAlarm(api,'owner',repeating,'approve',false,current)).notice).toContain('not confirmed');
  expect(native.addStandalone).not.toHaveBeenCalled();
  await prefs.open('other',true); expect(prefs.snapshot().prefs.allowActions).toBe(false);
  await expect(decideWithAlarm(api,'owner',repeating,'approve',false,current)).rejects.toThrow('no longer active');
  expect(decide).toHaveBeenCalledTimes(1);
});

it('uses the same captured approval authority for manual and scoped consent; withdrawal/re-enable does not resurrect it',async()=>{
  const {approvalAuthority}=await import('../src/approval-alarm');
  let version=4,foreground=true;
  const api={consentVersion:()=>version};
  const grant=approvalAuthority(api,()=>foreground,'approve');
  const reject=approvalAuthority(api,()=>foreground,'reject');
  expect(grant()).toBe(true);
  version++;
  expect(grant()).toBe(false);
  expect(reject()).toBe(true);
  expect(approvalAuthority(api,()=>foreground,'approve')()).toBe(true);
  foreground=false;
  expect(reject()).toBe(false);
});
