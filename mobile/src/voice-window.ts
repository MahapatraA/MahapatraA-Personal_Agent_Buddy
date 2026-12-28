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
    // A native bridge call can stall before the recognizer even starts.
    // Fail closed on a hung probe instead of accumulating more native calls.
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      const result = await Promise.race([ready(), new Promise<null>(resolve => {
        timer = setTimeout(() => resolve(null), 3000);
      })]);
      if (result === null) return false;
      if (result && current()) return true;
    } catch { /* bounded retry */ }
    finally { clearTimeout(timer); }
    if (!current()) return false;
    if (i + 1 < attempts) await sleep(150);
  }
  return false;
}
