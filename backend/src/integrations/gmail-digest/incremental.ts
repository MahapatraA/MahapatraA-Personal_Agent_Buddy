import type { Mail } from '../google/client';

// The provider's list ordering is not relied on. Narrow the earliest time
// interval until it fits a batch; only then fetch metadata for new IDs.
export type IncrementalCursor = { start: number; end: number; pageToken?: string };
export type IncrementalPage = { ids: string[]; next: string | null };
export type IncrementalBatch = {
  items: Mail[]; ids: string[]; previouslyReviewed: number; complete: boolean;
  cursor: IncrementalCursor; bindingId: string;
};
export type IncrementalPort = {
  list: (from: number, to: number, limit: number, token?: string) => Promise<IncrementalPage>;
  known: (ids: string[]) => Promise<Set<string>>;
  read: (ids: string[]) => Promise<Mail[]>;
};
export const validBatchSize = (n: number) => Number.isInteger(n) && n >= 1 && n <= 25;

export async function oldestUnreadBatch(port: IncrementalPort, now: Date, limit: number, checkpoint?: IncrementalCursor): Promise<Omit<IncrementalBatch, 'bindingId'>> {
  if (!validBatchSize(limit)) throw Error('Invalid incremental batch size');
  const end = Math.floor(+now / 1000);
  if (!Number.isSafeInteger(end) || end <= 0) throw Error('Invalid inbox time');
  let start = checkpoint?.start ?? 0;
  const sweepEnd = checkpoint?.end ?? end;
  // After completing the historical sweep, process only newly arrived
  // messages with a one-second overlap (the ledger absorbs duplicates).
  if (checkpoint && start >= sweepEnd) start = Math.max(0,sweepEnd-1);
  const scanEnd = checkpoint && checkpoint.start < sweepEnd ? sweepEnd : end;
  if (start < 0 || scanEnd > end || start >= scanEnd) throw Error('Invalid checkpoint');
  let upper = checkpoint?.pageToken ? Math.min(start + 1, scanEnd) : scanEnd;
  let page = await port.list(start, upper, limit, checkpoint?.pageToken);
  // Empty prefixes are skipped via binary partition. A crowded second uses
  // pagination and does not advance until the last page.
  while (page.next && upper - start > 1) {
    const mid = start + Math.floor((upper - start) / 2);
    const left = await port.list(start, mid, limit);
    if (left.ids.length || left.next) { upper = mid; page = left; }
    else { start = mid; page = await port.list(start, upper, limit); }
  }
  if (page.next && page.next === checkpoint?.pageToken) throw Error('Invalid inbox continuation');
  const ids = [...new Set(page.ids)];
  const known = await port.known(ids);
  const fresh = ids.filter(id => !known.has(id));
  const items = await port.read(fresh);
  if (items.length !== fresh.length || fresh.some(id => !items.some(item => item.id === id))) throw Error('Incomplete Gmail metadata');
  const cursor = page.next ? { start, end: scanEnd, pageToken: page.next } : { start: upper, end: scanEnd };
  return { items, ids: fresh, previouslyReviewed: ids.length - fresh.length, complete: !page.next && upper === scanEnd, cursor };
}
