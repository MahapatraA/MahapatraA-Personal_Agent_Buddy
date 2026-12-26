export const DEFAULT_TITLE = 'New conversation';
export const AUTO_TITLE_LIMIT = 60;

// Derive from the first user message, never from model output or tool data.
export function conversationTitle(message: string): string {
  const normalized = message.replace(/[\s\p{Cc}\p{Cf}]+/gu, ' ').trim();
  const characters = Array.from(normalized);
  if (!characters.length || normalized === DEFAULT_TITLE) return 'Conversation';
  return characters.length > AUTO_TITLE_LIMIT ? characters.slice(0, AUTO_TITLE_LIMIT - 1).join('') + '…' : normalized;
}
