import {describe,it,expect,vi} from 'vitest';
import {FcmClient,providerRetryDelay} from '../../src/integrations/notifications/fcm';
import {nextDeliveryRetry} from '../../src/integrations/notifications/retry-policy';
const cfg={projectId:'test',clientEmail:'test@example.org',privateKey:'fake',tokenKey:Buffer.alloc(32)};
describe('durable provider retry',()=>{
  it('honors quota minimum, provider delay, exponential backoff and deadline',()=>{
    const now=new Date('2031-01-01T00:00:00Z'),deadline=new Date(+now+300000);
    expect(nextDeliveryRetry({reason:'quota',delayMs:1000},1,now,deadline)).toEqual({at:new Date(+now+60000),deadline,attempt:2});
    expect(nextDeliveryRetry({reason:'quota',delayMs:90000},2,now,deadline)?.at).toEqual(new Date(+now+120000));
    expect(nextDeliveryRetry({reason:'unavailable',delayMs:290000},1,now,deadline)).toBeUndefined();
    expect(nextDeliveryRetry({reason:'unavailable',delayMs:10000},3,now,deadline)).toBeUndefined();
    expect(providerRetryDelay('120',+now,60000)).toBe(120000);
    expect(providerRetryDelay(new Date(+now+90000).toUTCString(),+now,60000)).toBe(90000);
    expect(providerRetryDelay('invalid',+now,60000)).toBeNull();
  });
  it('reports only explicit rejections to a scheduler, never waits or retries ambiguous transport',async()=>{
    const fetcher=vi.fn<typeof fetch>().mockResolvedValueOnce(new Response(JSON.stringify({error:{status:'RESOURCE_EXHAUSTED'}}),{status:429,headers:{'Retry-After':'90'}}))
      .mockResolvedValueOnce(new Response(JSON.stringify({error:{status:'UNAVAILABLE'}}),{status:503,headers:{'Retry-After':'50'}}))
      .mockRejectedValueOnce(Error('network')).mockResolvedValueOnce(new Response('{}',{status:429}));
    const pause=vi.fn(),rejected=vi.fn(),current=vi.fn(async()=>true),client=new FcmClient(cfg,async()=>'mock',fetcher,pause);
    const send=()=>client.send('mock','reminder',undefined,new Date(Date.now()+300000),undefined,{current,rejected});
    expect(await send()).toBe('quota');
    expect(rejected).toHaveBeenLastCalledWith({reason:'quota',delayMs:90000});
    expect(await send()).toBe('unavailable');
    expect(rejected).toHaveBeenLastCalledWith({reason:'unavailable',delayMs:50000});
    expect(await send()).toBe('failed');
    expect(await send()).toBe('quota');
    expect(rejected).toHaveBeenCalledTimes(2);expect(pause).not.toHaveBeenCalled();
    current.mockResolvedValue(false);
    expect(await send()).toBe('failed');expect(fetcher).toHaveBeenCalledTimes(4);
  });
});
