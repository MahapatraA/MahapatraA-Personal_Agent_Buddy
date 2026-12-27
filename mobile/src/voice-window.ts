/** Wait for the actual Android activity window, not a guessed modal-animation delay.
 * The caller invalidates the scope on navigation, cancellation or backgrounding. */
export async function waitForVoiceWindow(
  current: () => boolean,
  ready: () => Promise<boolean>,
  sleep: (ms: number) => Promise<void> = ms => new Promise(resolve => setTimeout(resolve, ms)),
  attempts = 20
): Promise<boolean> {
  for (let i = 0; i < attempts; i++) {
    if (!current()) return false;
    try { if (await ready() && current()) return true; } catch { /* bounded retry */ }
    if (!current()) return false;
    if (i + 1 < attempts) await sleep(150);
  }
  return false;
}
