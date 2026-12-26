import { describe, expect, it } from 'vitest';
import { conversationTitle } from '../../src/utils/conversation-title';
describe('conversation titles', () => {
  it('normalizes whitespace and control characters', () => {
    expect(conversationTitle('  Find\n\t jobs  ')).toBe('Find jobs');
    expect(conversationTitle('a\u0000b\u202ec')).toBe('a b c');
    expect(conversationTitle('New conversation')).toBe('Conversation');
    expect(conversationTitle('\u0000')).toBe('Conversation');
  });
  it('bounds title length without splitting emoji', () => {
    const result = conversationTitle('😀'.repeat(100));
    expect(Array.from(result)).toHaveLength(60);
    expect(result).toBe('😀'.repeat(59) + '…');
  });
});
