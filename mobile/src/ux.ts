export const palette = {
  background: '#F5F7FA', surface: '#FFFFFF', ink: '#17243B', muted: '#4B5B70',
  primary: '#245B52', primaryPressed: '#19483F', primarySoft: '#E5F2EE',
  border: '#C9D3DD', disabled: '#E3E8ED', danger: '#952F36', dangerSoft: '#FCEDEF'
} as const;

export function canSendMessage(state: {
  historyReady: boolean; busy: boolean; voiceBusy: boolean; hasMore: boolean; pending: boolean; draft: string;
}): boolean {
  return !state.busy && !state.voiceBusy && !state.hasMore &&
    (state.pending || (state.historyReady && !!state.draft.trim()));
}

export function consentSummary(useMemory: boolean, allowActions: boolean): string {
  return 'Memory ' + (useMemory ? 'on' : 'off') + ' · Actions ' + (allowActions ? 'on' : 'off');
}

// Measure the unpadded host, not the composer; native resize already subtracts the IME.
export function keyboardOverlap(top: number, height: number, keyboardTop: number | null): number {
  if (keyboardTop === null || ![top, height, keyboardTop].every(Number.isFinite) || height <= 0) return 0;
  return Math.max(0, Math.min(height, Math.ceil(top + height - keyboardTop)));
}

export const chatCommands = [
  { label: 'Summarize recent emails', draft: 'Summarise my recent emails' },
  { label: 'Upcoming calendar', draft: 'Show my calendar' },
  { label: 'Latest jobs', draft: 'Find new software engineer jobs in Bengaluru' },
  { label: 'Daily briefing', draft: 'Read my daily briefing' },
  { label: 'Schedule an event', draft: 'Schedule OA tomorrow at 6 pm remind me 15 minutes before' },
  { label: 'Set a reminder', draft: 'Remind me in 30 minutes' },
  { label: 'Monitor jobs', draft: 'Monitor software engineer jobs in Bengaluru daily at 08:00 and notify me' }
] as const;

// Only a persisted local jobs reply may expose links. Other message text stays inert.
export function officialJobLinks(content: string, localCommand?: string | null): string[] {
  if (localCommand !== 'jobs') return [];
  const canonical = /^https:\/\/(?:(?:boards|job-boards)\.greenhouse\.io\/[a-z0-9][a-z0-9_-]{0,63}\/jobs\/[1-9]\d{0,15}|jobs\.lever\.co\/[a-z0-9][a-z0-9_-]{0,63}\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/i;
  return [...new Set(content.split('\n').map(line => line.trim()).filter(line => canonical.test(line)))].slice(0, 5);
}
