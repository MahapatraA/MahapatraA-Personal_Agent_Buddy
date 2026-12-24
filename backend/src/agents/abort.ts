export async function withAbort<T>(signal: AbortSignal, operation: () => Promise<T>): Promise<T> {
  signal.throwIfAborted();
  let abort!: () => void;
  const cancelled = new Promise<never>((_, reject) => {
    abort = () => reject(signal.reason);
    signal.addEventListener('abort', abort, { once: true });
  });
  try { return await Promise.race([cancelled, Promise.resolve().then(() => {
    signal.throwIfAborted();
    return operation();
  })]); }
  finally { signal.removeEventListener('abort', abort); }
}
