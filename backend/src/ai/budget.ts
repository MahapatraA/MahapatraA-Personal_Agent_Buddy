import type { AIProvider, AIRequest } from './types';
import { AIProviderError } from './types';

// UTF-8 JSON bytes, not a tokenizer estimate. Provider token accounting remains
// authoritative; this thermal/cost guard works even when usage is not returned.
export const MODEL_CALL_BYTES = 32 * 1024;
export const MODEL_REQUEST_BYTES = 80 * 1024;
export const MODEL_REQUEST_CALLS = 8;
export class ModelBudget {
  private bytes = 0;
  private calls = 0;
  wrap(factory: () => AIProvider): () => AIProvider {
    return () => {
      const provider=factory();
      return {generate:async (request:AIRequest)=>{
        request.signal.throwIfAborted();
        const bytes=Buffer.byteLength(JSON.stringify({messages:request.messages,tools:request.tools}));
        if(bytes>MODEL_CALL_BYTES||this.bytes+bytes>MODEL_REQUEST_BYTES||this.calls>=MODEL_REQUEST_CALLS)
          throw new AIProviderError('request');
        this.calls++;this.bytes+=bytes;
        return provider.generate(request);
      }};
    };
  }
}
