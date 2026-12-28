/** An exact spoken local command. Never interpreted from a model response or web page. */
export function isWakeRearm(text: string): boolean {
  return /^(?:(?:hey )?buddy[,: ]+)?rearm hey buddy[.!?]?$/i.test(text.trim());
}
