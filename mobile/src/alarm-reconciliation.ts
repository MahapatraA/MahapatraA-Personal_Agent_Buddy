/** Prevent delayed settings reads from applying a native alarm schedule after
 * a newer read, user change or session transition. Native writes are serialized
 * even when an earlier bridge call has already started. */
export class AlarmReconciliation {
  private revision = 0;
  private writers = 0;
  private tail: Promise<unknown> = Promise.resolve();
  readTicket() { return this.writers ? null : ++this.revision; }
  invalidate() { ++this.revision; }
  beginUpdate() {
    this.invalidate();
    this.writers++;
    let finished = false;
    return () => {
      if (finished) return;
      finished = true;
      this.writers--;
      this.invalidate();
    };
  }
  private queue<T>(work: () => Promise<T>) {
    const result = this.tail.then(work);
    this.tail = result.catch(() => undefined);
    return result;
  }
  read<T>(ticket: number | null, apply: () => Promise<T>, stale: () => Promise<T>) {
    return this.queue(() => ticket !== null && ticket === this.revision && !this.writers ? apply() : stale());
  }
  write<T>(apply: () => Promise<T>) {
    this.invalidate();
    return this.queue(apply);
  }
  // Reconcile the authenticated owner in order with other writes. A foreground
  // refresh of the same owner need not invalidate independent settings reads.
  reconcile<T>(apply: () => Promise<T>) { return this.queue(apply); }
}
