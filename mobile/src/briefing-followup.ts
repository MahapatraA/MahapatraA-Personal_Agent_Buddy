import type { Briefing, ChatInput, ChatResult } from './api';
import { briefingEmailFollowup, briefingNarration, briefingTopic, isBriefingStop } from './briefing-voice';

export type BriefingFollowup = { kind: 'stop' | 'unavailable' | 'stale' } |
  { kind: 'local' | 'draft' | 'ai'; text: string; emailDraftPending?:true;query?:{kind:'email'|'event';runId:string} } | { kind: 'action'; text: string; runId: string; emailDraftPending?:true;query?:{kind:'email'|'event';runId:string} };
type FollowupPort = {
  current: () => boolean;
  conversationId: () => string | undefined;
  create: () => Promise<{ id: string }>;
  remember: (id: string) => void;
  chat: (input: ChatInput) => Promise<ChatResult>;
  requestId: () => string;
  timezone: () => string;
  recovering?: boolean;
};

/** Local briefing text never enters the chat request. Only separately consented
 * user questions enter chat. Action-only turns stay local; unified turns restrict proposals. */
export async function briefingFollowup(item: Briefing, question: string, aiEnabled: boolean, port: FollowupPort, actionMode = false, memory = false, reference?: ChatInput['briefingReference'], freshQuery=false, queryContinuation?:string,briefingGmailSnapshot?:ChatInput['briefingGmailSnapshot']): Promise<BriefingFollowup> {
  if (!port.current()) return { kind: 'stale' };
  const text = question.trim();
  if (isBriefingStop(text)) return { kind: 'stop' };
  const detail = freshQuery?null:briefingEmailFollowup(item, text);
  if (detail !== null) return { kind: 'local', text: detail };
  const topic = freshQuery?null:briefingTopic(text);
  if (topic) return { kind: 'local', text: briefingNarration(item, topic) };
  if ((!aiEnabled && !actionMode) || !text) return { kind: 'draft', text };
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
      useMemory: aiEnabled && memory, allowActions: actionMode, deviceTimezone: port.timezone(), ...(reference ? {briefingReference: reference} : {}), ...(queryContinuation?{queryContinuation}:{}),...(briefingGmailSnapshot?{briefingGmailSnapshot}:{}), ...(aiEnabled ? { briefingUnified: true } : actionMode ? { briefingActionOnly: true } : {}) });
    if (!port.current()) return { kind: 'stale' };
    if (result.run.status !== 'completed' || (result.replayed && !port.recovering) || !result.message?.content) return { kind: 'unavailable' };
    const query=aiEnabled&&result.freshQuery?{kind:result.freshQuery,runId:result.run.id}:undefined;
    const draftFlag=result.emailDraftPending&&reference?{emailDraftPending:true as const}:{};
    return actionMode && (!aiEnabled || result.run.localCommand === 'calendar' || result.run.localCommand === 'reminder') ? { kind: 'action', text: result.message.content, runId: result.run.id,...(query?{query}:{}) } : { kind: 'ai', text: result.message.content,...draftFlag,...(query?{query}:{}) };
  } catch { return { kind: port.current() ? 'unavailable' : 'stale' }; }
}
