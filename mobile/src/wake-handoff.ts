/** An exact spoken local command. Never interpreted from a model response or web page. */
export function isWakeRearm(text: string): boolean {
  return /^(?:(?:hey )?buddy[,: ]+)?rearm hey buddy[.!?]?$/i.test(text.trim());
}

// A round trip through another app or screen revokes an outstanding automatic
// launch even if the same route is showing again when the network responds.
export class WakeHandoff {
  private generation = 0;
  invalidate() { this.generation++; }
  begin() {
    const issued = ++this.generation;
    return () => issued === this.generation;
  }
}

export function supportsDirectVoice(androidApi: number) {
  // expo-speech-recognition selects the dedicated offline engine from API 33.
  return Number.isInteger(androidApi) && androidApi >= 33;
}
