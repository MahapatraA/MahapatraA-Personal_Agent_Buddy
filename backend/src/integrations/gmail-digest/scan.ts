import type { GoogleClient } from '../google/client';
import { MAX_DIGEST_MESSAGES, MAX_DIGEST_PAGES, type InboxScan } from './digest';

export type InboxWindow = { from: Date; to: Date; unreadOnly?: boolean };
type SearchPage = (query: string, pageToken?: string, signal?: AbortSignal) => ReturnType<GoogleClient['search']>;
export function inboxQuery(window: InboxWindow): string {
  const from = Math.floor(window.from.getTime() / 1000), to = Math.floor(window.to.getTime() / 1000);
  if (!Number.isSafeInteger(from) || !Number.isSafeInteger(to) || from < 0 || to <= from || to - from > 26 * 3600)
    throw new Error('Invalid inbox window');
  return 'in:inbox ' + (window.unreadOnly ? 'is:unread ' : '') + 'after:' + from + ' before:' + to;
}

// A single access token is used for the complete scan. Page tokens never leave the backend.
export async function scanInboxPages(search: SearchPage, window: InboxWindow, signal: AbortSignal, beforePage?: () => Promise<boolean>): Promise<InboxScan> {
  const query = inboxQuery(window);
  const items = new Map<string, InboxScan['items'][number]>();
  const seen = new Set<string>();
  let pageToken: string | undefined;
  let pages = 0;
  for (let page = 0; page < MAX_DIGEST_PAGES; page++) {
    if (beforePage && !await beforePage()) throw new Error('Digest authorization invalidated');
    try {
      signal.throwIfAborted();
      const result = await search(query, pageToken, signal);
      signal.throwIfAborted();
      pages++;
      for (const { id, subject, snippet } of result.items) {
        if (!items.has(id) && items.size < MAX_DIGEST_MESSAGES) items.set(id, { id, subject, snippet });
      }
      if (!result.nextPageToken) return { items: [...items.values()], complete: true };
      if (seen.has(result.nextPageToken) || items.size >= MAX_DIGEST_MESSAGES) break;
      seen.add(result.nextPageToken);
      pageToken = result.nextPageToken;
    } catch (error) {
      if (!pages) throw error;
      break; // Preserve a bounded partial result; never label it as an empty full scan.
    }
  }
  return { items: [...items.values()], complete: false };
}
