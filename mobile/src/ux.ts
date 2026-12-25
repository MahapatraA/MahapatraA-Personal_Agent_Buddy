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
