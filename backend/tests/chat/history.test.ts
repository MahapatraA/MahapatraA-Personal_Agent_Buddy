import { describe, expect, it } from 'vitest';
import type { Message } from '../../src/db/schema';
import { boundedHistory } from '../../src/services/chat.service';
const message = (role: 'user' | 'assistant', runId: string, content: string): Message => ({
  role, runId, content, id: runId + role, conversationId: 'test', sequence: 1, createdAt: new Date(0)
});
describe('boundedHistory', () => {
  it('retains complete recent turns without exceeding the character budget', () => {
    const items = [message('user','1','x'.repeat(13000)), message('assistant','1','x'.repeat(12000)),
      message('user','2','remember'), message('assistant','2','done')];
    expect(boundedHistory(items)).toEqual([{role:'user',content:'remember'},{role:'assistant',content:'done'}]);
  });
  it('does not include a mismatched or incomplete turn', () => {
    expect(boundedHistory([message('user','1','a'), message('assistant','2','b')])).toEqual([]);
  });
});
