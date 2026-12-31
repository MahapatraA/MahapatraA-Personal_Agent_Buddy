import { MAX_READ_ALOUD, type VoiceController, type VoiceOutcome } from './voice';
import { parseMarkdown } from './markdown';

export const MAX_VOICE_TURNS = 10;
export const MAX_VOICE_SESSION_MS = 10 * 60000;
export const VOICE_TURN_GAP_MS = 600;
export const VOICE_RECOVERY_GAP_MS = 1500;
export const MAX_VOICE_EMPTY_RETRIES = 2;

export type ConversationVoicePhase = 'inactive' | 'listening' | 'processing' | 'speaking' | 'between';
export type ConversationVoiceState = {
  phase: ConversationVoicePhase; turns: number; allowActions: boolean; notice: string;
};
export interface ConversationVoicePort {
  voice: Pick<VoiceController, 'snapshot' | 'dictate' | 'speak' | 'cancelConversation'>;
  foreground: () => boolean;
  ready: () => boolean;
  send: (text: string, allowActions: boolean) => Promise<string | null>;
  replyComplete?: (reply:string,outcome:VoiceOutcome)=>void;
}

// Exact local stop command, never executed from a model reply or a retrieved result.
export function isVoiceStop(text: string) {
  return /^(?:(?:hey )?buddy[,: ]+)?(?:stop|end) (?:the )?voice (?:chat|conversation|session)[.!?]?$/i.test(text.trim());
}

// Keep the saved response intact. Read prose rather than raw Markdown and
// long URLs; source links and code remain visible in the conversation.
export function conversationalNarration(reply: string) {
  let omitted = false;
  const lines: string[] = [];
  for (const line of parseMarkdown(reply.slice(0, MAX_READ_ALOUD))) {
    if (line.kind === 'code') { omitted = true; continue; }
    const text = line.spans.map(span => span.text).join('')
      .replace(/\[([^\]\n]+)\]\(https?:\/\/[^)\s]+\)/gi, (_match, label: string) => { omitted = true; return label; })
      .replace(/https?:\/\/[^\s]+/gi, () => { omitted = true; return ''; }).trim();
    if (text) lines.push(text);
  }
  if (omitted) lines.push('Links or code are available in the chat.');
  if (reply.length > MAX_READ_ALOUD) lines.push('The rest of this reply is in the chat.');
  return lines.join('\n').trim() || 'The reply is available in the chat.';
}

/** Explicitly consented, foreground-only, serial turn-taking. No background
 * microphone, no overlapping recognition/playback, no implicit approvals.
 * Every async callback is fenced by a revocable session generation. */
export class VoiceConversation {
  private state: ConversationVoiceState = { phase: 'inactive', turns: 0, allowActions: false, notice: '' };
  private generation = 0;
  private timer?: ReturnType<typeof setTimeout>;
  private expiry?: ReturnType<typeof setTimeout>;
  private interrupting = false;
  private system = false;
  private emptyRetries = 0;
  private firstCapture = true;
  private observers = new Set<(state: ConversationVoiceState) => void>();
  constructor(private readonly port: ConversationVoicePort) {}
  snapshot() { return this.state; }
  subscribe(observer: (state: ConversationVoiceState) => void) {
    this.observers.add(observer); observer(this.state);
    return () => { this.observers.delete(observer); };
  }
  private update(change: Partial<ConversationVoiceState>) {
    this.state = { ...this.state, ...change };
    this.observers.forEach(observer => observer(this.state));
  }
  private current(generation: number) {
    return generation === this.generation && this.state.phase !== 'inactive' && this.port.foreground();
  }
  start(system = false, initialNarration?: string, initialComplete?: (outcome:VoiceOutcome)=>void) {
    if (this.state.phase !== 'inactive' || !this.port.foreground() || !this.port.ready() || this.port.voice.snapshot().phase !== 'idle') return false;
    const generation = ++this.generation;
    this.system = system; this.emptyRetries = 0; this.firstCapture = true;
    this.update({ phase: 'between', turns: 0, allowActions: false, notice: '' });
    this.expiry = setTimeout(() => { if (this.generation === generation) this.end('Voice session time limit reached. Start again when ready.'); }, MAX_VOICE_SESSION_MS);
    if (initialNarration?.trim()) {
      this.update({ phase: 'speaking' });
      void this.port.voice.speak(initialNarration, 'conversation', outcome => {if(this.current(generation))initialComplete?.(outcome);this.finishedSpeaking(generation,outcome);})
        .catch(() => { if (this.generation === generation) this.end('Could not read the briefing.'); });
    } else this.listen(generation);
    return true;
  }
  authorizeNextTurn(value: boolean) {
    if (this.state.phase !== 'listening' || !this.port.foreground() || this.port.voice.snapshot().phase !== 'listening') return;
    this.update({ allowActions: value });
  }
  end(notice = '') {
    if (this.state.phase === 'inactive') return;
    ++this.generation; clearTimeout(this.timer); clearTimeout(this.expiry); this.interrupting = false;
    this.update({ phase: 'inactive', allowActions: false, notice });
    // Do not cancel another feature's native voice session.
    void this.port.voice.cancelConversation().catch(() => undefined);
  }
  private listen(generation: number) {
    if (!this.current(generation)) { if (this.generation === generation) this.end(); return; }
    if (!this.port.ready() || this.port.voice.snapshot().phase !== 'idle') { this.end('Voice conversation paused. Use text or start again when ready.'); return; }
    this.update({ phase: 'listening', allowActions: false, notice: '' });
    let transcript = '';
    const requestPermission = this.firstCapture; this.firstCapture = false;
    void this.port.voice.dictate(text => { if (this.current(generation)) transcript = text; }, this.system ? 'conversation-network' : 'conversation', outcome => {
      if (!this.current(generation)) { if (this.generation === generation) this.end(); return; }
      if (outcome.cancelled || outcome.error || !transcript.trim()) {
        // Recover from a bounded number of empty/busy turns, never from a
        // permission failure, an unconfirmed stop or user-cancelled capture.
        if (((!outcome.cancelled && ['no-speech', 'speech-timeout', 'busy', 'start-failed', 'client'].includes(outcome.code ?? '')) ||
            (outcome.retryable && outcome.code === 'start-timeout')) &&
            this.emptyRetries < MAX_VOICE_EMPTY_RETRIES) {
          this.emptyRetries++;
          this.update({ phase: 'between', allowActions: false, notice: 'Speech service interrupted or no clear speech. Listening again shortly…' });
          this.timer = setTimeout(() => this.listen(generation), VOICE_RECOVERY_GAP_MS);
          return;
        }
        this.end(outcome.error || 'Voice conversation ended.'); return;
      }
      this.emptyRetries = 0;
      if (isVoiceStop(transcript)) { this.end('Voice conversation ended.'); return; }
      const allowActions = this.state.allowActions;
      this.update({ phase: 'processing', turns: this.state.turns + 1, allowActions: false });
      void this.reply(generation, transcript, allowActions);
    }, requestPermission).catch(() => { if (this.generation === generation) this.end('Speech recognition failed. Use text instead.'); });
  }
  private async reply(generation: number, text: string, allowActions: boolean) {
    try {
      if (!this.current(generation)) { if (this.generation === generation) this.end(); return; }
      const reply = await this.port.send(text, allowActions);
      if (!this.current(generation)) { if (this.generation === generation) this.end(); return; }
      if (!reply?.trim()) { this.end('Voice conversation stopped. Check your message or retry in chat.'); return; }
      if (this.port.voice.snapshot().phase !== 'idle') { this.end('Voice is busy. Your reply is available in chat.'); return; }
      this.update({ phase: 'speaking' });
      await this.port.voice.speak(conversationalNarration(reply), 'conversation', outcome => {if(this.current(generation))this.port.replyComplete?.(reply,reply.length>MAX_READ_ALOUD?{...outcome,truncated:true}:outcome);this.finishedSpeaking(generation,outcome);});
    } catch {
      if (this.generation === generation) this.end('Voice conversation stopped. Check your message or retry in chat.');
    }
  }
  private finishedSpeaking(generation: number, outcome: VoiceOutcome) {
    if (!this.current(generation)) { if (this.generation === generation) this.end(); return; }
    const interrupted = this.interrupting;
    this.interrupting = false;
    if (outcome.error || (outcome.cancelled && !interrupted)) { this.end(outcome.error || 'Voice conversation ended.'); return; }
    if (this.state.turns >= MAX_VOICE_TURNS) { this.end('Voice turn limit reached. Start again to continue.'); return; }
    this.update({ phase: 'between' });
    // Avoid feeding the speech engine's trailing audio into the recognizer.
    this.timer = setTimeout(() => this.listen(generation), VOICE_TURN_GAP_MS);
  }
  async interrupt() {
    if (this.state.phase !== 'speaking' || this.interrupting || !this.port.foreground()) return;
    const generation = this.generation;
    this.interrupting = true;
    try { await this.port.voice.cancelConversation(); }
    catch { if (this.generation === generation) this.end('Could not stop playback. Use Cancel voice.'); return; }
    if (this.generation === generation && this.port.voice.snapshot().phase !== 'idle')
      this.end('Playback stop not confirmed. Use Cancel voice before starting again.');
  }
}
