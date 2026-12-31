import { GoogleService } from '../google/service';
import { buildDigest, type GmailDigest } from './digest';
import type { GmailFocus } from './filters';
import type { InboxWindow } from './scan';

export class GmailDigestService {
  constructor(private readonly gmail: Pick<GoogleService, 'scanInbox'> = new GoogleService()) {}
  async summarize(userId: string, window: InboxWindow & { focus?: GmailFocus }, signal?: AbortSignal, beforePage?: () => Promise<boolean>): Promise<GmailDigest> {
    signal?.throwIfAborted();
    if (Math.floor(window.from.getTime() / 1000) === Math.floor(window.to.getTime() / 1000))
      return buildDigest({ items: [], complete: true }, window.from, window.to, window.focus, window.aggregate, !!(window.presentationLimit||window.includeSender),!!window.includeSender);
    const scan = await this.gmail.scanInbox(userId, window, signal, beforePage);
    signal?.throwIfAborted();
    return buildDigest(scan, window.from, window.to, window.focus, window.aggregate, !!(window.presentationLimit||window.includeSender),!!window.includeSender);
  }
}
