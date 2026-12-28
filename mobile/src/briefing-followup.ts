import type { Briefing, ChatInput, ChatResult } from './api';
import { briefingNarration, briefingTopic, isBriefingStop } from './briefing-voice';

export type BriefingFollowup = { kind: 'stop' | 'unavailable' | 'stale' } |
  { kind: 'local' | 'draft' | 'ai'; text: string };
type FollowupPort = {
  current: () => boolean;
  conversationId: () => string | undefined;
  create: () => Promise<{ id: string }>;
  remember: (id: string) => void;
  chat: (input: ChatInput) => Promise<ChatResult>;
  requestId: () => string;
  timezone: () => string;
};

/** Local briefing text never enters the chat request. Only separately consented
 * user questions enter chat, with memory and action proposals disabled. */
export async function briefingFollowup(item: Briefing, question: string, aiEnabled: boolean, port: FollowupPort): Promise<BriefingFollowup> {
  if (!port.current()) return { kind: 'stale' };
  const text = question.trim();
  if (isBriefingStop(text)) return { kind: 'stop' };
  const topic = briefingTopic(text);
  if (topic) return { kind: 'local', text: briefingNarration(item, topic) };
  if (!aiEnabled || !text) return { kind: 'draft', text };
  try {
    let id = port.conversationId();
    if (!id) {
      const created = await port.create();
      if (!port.current()) return { kind: 'stale' };
      id = created.id;
      port.remember(id);
    }
    if (!port.current()) return { kind: 'stale' };
    const result = await port.chat({ conversationId: id, requestId: port.requestId(), message: text,
      useMemory: false, allowActions: false, deviceTimezone: port.timezone() });
    if (!port.current()) return { kind: 'stale' };
    if (result.run.status !== 'completed' || result.replayed || !result.message?.content) return { kind: 'unavailable' };
    return { kind: 'ai', text: result.message.content };
  } catch { return { kind: port.current() ? 'unavailable' : 'stale' }; }
}
