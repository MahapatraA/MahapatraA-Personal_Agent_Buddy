import { matchesHeaders, validFilters, type GmailFilters } from './filters';
import type { GoogleClient } from '../google/client';
import { MAX_DIGEST_MESSAGES, MAX_DIGEST_PAGES, MAX_AGGREGATE_MESSAGES, type InboxScan } from './digest';

import type { IncrementalCursor } from './incremental';
export type InboxCursor = { pageToken: string | null; skip: number; oldest?: IncrementalCursor; reviewedHashes?: string[] };
export type InboxWindow = { from: Date; to: Date; unreadOnly?: boolean; limit?: number; latest?: boolean; filters?: GmailFilters; periodDays?: 7; historical?: true; aggregate?: true; oldestUnread?: true; cursor?: InboxCursor; expectedBinding?: string };
type SearchPage = (query: string, pageToken?: string, signal?: AbortSignal, pageSize?: number) => ReturnType<GoogleClient['search']>;
export function inboxQuery(window: InboxWindow): string {
  const filters = window.filters ?? {};
  if (!validFilters(filters)) throw new Error('Invalid inbox filters');
  const suffix = (filters.sender ? ' from:' + filters.sender.toLowerCase() : '') +
    (filters.subject ? ' subject:"' + filters.subject + '"' : '');
  const from = Math.floor(window.from.getTime() / 1000), to = Math.floor(window.to.getTime() / 1000);
  if (window.latest) {
    if (!Number.isSafeInteger(window.limit) || window.limit! < 1 || window.limit! > (window.aggregate ? MAX_AGGREGATE_MESSAGES : MAX_DIGEST_MESSAGES) || !Number.isSafeInteger(to) || to <= 0) throw new Error('Invalid latest inbox request');
    return 'in:inbox ' + (window.unreadOnly ? 'is:unread ' : '') + 'before:' + to + suffix;
  }
  if (!Number.isSafeInteger(from) || !Number.isSafeInteger(to) || from < 0 || to <= from || (!window.historical && to - from > (window.periodDays === 7 ? 7 * 24 : 26) * 3600))
    throw new Error('Invalid inbox window');
  return 'in:inbox ' + (window.unreadOnly ? 'is:unread ' : '') + 'after:' + from + ' before:' + to + suffix;
}

// A single access token is used for the complete scan. Page tokens never leave the backend.
export async function scanInboxPages(search: SearchPage, window: InboxWindow, signal: AbortSignal, beforePage?: () => Promise<boolean>): Promise<InboxScan> {
  const query = inboxQuery(window);
  const maximum = window.aggregate ? MAX_AGGREGATE_MESSAGES : MAX_DIGEST_MESSAGES;
  const pageSize = window.aggregate ? 25 : 5;
  const limit = window.limit ?? maximum;
  if (!Number.isSafeInteger(limit) || limit < 1 || limit > maximum) throw new Error('Invalid digest limit');
  const items = new Map<string, InboxScan['items'][number]>();
  const seen = new Set<string>();
  let pageToken = window.cursor?.pageToken ?? undefined;
  let skip = window.cursor?.skip ?? 0;
  if (!Number.isInteger(skip) || skip < 0 || skip >= pageSize || (pageToken && pageToken.length > 2048)) throw new Error('Invalid inbox continuation');
  if (pageToken) seen.add(pageToken);
  const partial = (cursor?: InboxCursor): InboxScan => ({ items: [...items.values()], complete: false, ...(cursor ? { next: cursor } : {}) });
  let pages = 0;
  for (let page = 0; page < (window.aggregate ? 12 : MAX_DIGEST_PAGES); page++) {
    if (beforePage && !await beforePage()) throw new Error('Digest authorization invalidated');
    try {
      signal.throwIfAborted();
      const result = await search(query, pageToken, signal, ...(window.aggregate ? [pageSize] : []));
      signal.throwIfAborted();
      pages++;
      for (let index = skip; index < result.items.length; index++) {
        const mail = result.items[index];
        if (!matchesHeaders(mail, window.filters ?? {})) continue;
        const { id, subject, snippet } = mail;
        if (items.has(id)) continue;
        if (items.size >= limit) return partial({ pageToken: pageToken ?? null, skip: index });
        items.set(id, { id, subject, snippet });
      }
      if (!result.nextPageToken) return { items: [...items.values()], complete: true };
      if (seen.has(result.nextPageToken)) return partial(); // invalid/cyclic pagination
      if (items.size >= limit) return partial({ pageToken: result.nextPageToken, skip: 0 });
      seen.add(result.nextPageToken);
      pageToken = result.nextPageToken;
      skip = 0;
    } catch (error) {
      if (!pages) throw error;
      return partial({ pageToken: pageToken ?? null, skip }); // retry the unavailable page
    }
  }
  return partial({ pageToken: pageToken ?? null, skip });
}
