import type { Mail } from '../google/client';

// The provider's list ordering is not relied on. Narrow the earliest time
// interval until it fits a batch; only then fetch metadata for new IDs.
export type IncrementalCursor = { start: number; end: number; pageToken?: string; mode?: "recent" | "reconcile"; arrivalSince?:number };
export type IncrementalPage = { ids: string[]; next: string | null };
export type IncrementalBatch = {
  items: Mail[]; ids: string[]; previouslyReviewed: number; newlyReceived?:number; complete: boolean;
  cursor: IncrementalCursor; bindingId: string;
};
export class ExpiredInboxCursor extends Error {}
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
  // Alternate a new-arrival pass with a bounded oldest-first reconciliation.
  // This detects older mail newly marked unread without rereading known metadata.
  let mode = checkpoint?.mode,arrivalSince=checkpoint?.arrivalSince;
  if (checkpoint && start >= sweepEnd) {
    mode = mode === 'recent' ? 'reconcile' : 'recent';
    arrivalSince=sweepEnd;
    start = mode === 'reconcile' ? 0 : Math.max(0,sweepEnd-1);
  }
  const scanEnd = checkpoint && checkpoint.start < sweepEnd ? sweepEnd : end;
  if (start < 0 || scanEnd > end || start >= scanEnd) throw Error('Invalid checkpoint');
  let upper = checkpoint?.pageToken ? Math.min(start + 1, scanEnd) : scanEnd;
  let token = checkpoint?.pageToken;
  let page: IncrementalPage;
  try {
    page = await port.list(start, upper, limit, token);
    if (token && page.next === token) throw new ExpiredInboxCursor('Repeated continuation');
  } catch (error) {
    // Restart only the same crowded second. Durable IDs prevent duplicate
    // metadata/summary processing. Never retry revoked authorization here.
    if (!token || !(error instanceof ExpiredInboxCursor)) throw error;
    token = undefined;
    page = await port.list(start, upper, limit);
  }
  // Empty prefixes are skipped via binary partition. A crowded second uses
  // pagination and does not advance until the last page.
  while (page.next && upper - start > 1) {
    const mid = start + Math.floor((upper - start) / 2);
    const left = await port.list(start, mid, limit);
    if (left.ids.length || left.next) { upper = mid; page = left; }
    else { start = mid; page = await port.list(start, upper, limit); }
  }
  if (page.next && page.next === token) throw Error('Invalid inbox continuation');
  const ids = [...new Set(page.ids)];
  const known = await port.known(ids);
  const fresh = ids.filter(id => !known.has(id));
  const items = await port.read(fresh);
  if (items.length !== fresh.length || fresh.some(id => !items.some(item => item.id === id))) throw Error('Incomplete Gmail metadata');
  const cursor = { start: page.next ? start : upper, end: scanEnd, ...(page.next ? { pageToken: page.next } : {}), ...(mode ? { mode } : {}), ...(arrivalSince!==undefined?{arrivalSince}:{}) };
  const newlyReceived=arrivalSince!==undefined&&items.every(i=>i.internalDate!==undefined)?items.filter(i=>i.internalDate!>=arrivalSince!*1000).length:undefined;
  return { items, ids: fresh, previouslyReviewed: ids.length - fresh.length, ...(newlyReceived!==undefined?{newlyReceived}:{}), complete: !page.next && upper === scanEnd, cursor };
}
