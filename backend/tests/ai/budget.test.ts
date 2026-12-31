import {describe,it,expect,vi} from 'vitest';
import { ModelBudget, MODEL_CALL_BYTES, MODEL_REQUEST_BYTES, MODEL_REQUEST_CALLS } from '../../src/ai/budget';
import type { AIRequest } from '../../src/ai/types';
const request=(content:string):AIRequest=>({messages:[{role:'user',content}],tools:[],signal:new AbortController().signal});
describe('shared model input budget',()=>{
  it('bounds UTF-8 wire content, even without provider token accounting',async()=>{
    const generate=vi.fn().mockResolvedValue({content:'ok',toolCalls:[]});
    const factory=new ModelBudget().wrap(()=>({generate}));
    await expect(factory().generate(request('😀'.repeat(MODEL_CALL_BYTES/4)))).rejects.toThrow();
    expect(generate).not.toHaveBeenCalled();
    const chunk='x'.repeat(20000);
    for(let i=0;i<4;i++)await factory().generate(request(chunk));
    await expect(factory().generate(request('x'.repeat(MODEL_REQUEST_BYTES-80000)))).rejects.toThrow();
    expect(generate).toHaveBeenCalledTimes(4);
  });
  it('counts attempts across separate semantic and orchestration providers',async()=>{
    const generate=vi.fn().mockResolvedValue({content:'ok',toolCalls:[]});
    const factory=new ModelBudget().wrap(()=>({generate}));
    for(let n=0;n<MODEL_REQUEST_CALLS;n++)await factory().generate(request('short'));
    await expect(factory().generate(request('short'))).rejects.toThrow();
    expect(generate).toHaveBeenCalledTimes(MODEL_REQUEST_CALLS);
  });
});
