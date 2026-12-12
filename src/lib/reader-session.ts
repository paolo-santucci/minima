/* SPDX-License-Identifier: MPL-2.0 */
import type { ReaderSessionGate } from './sync/inactive-highlights';

/** Owns a per-book lease until every accepted save has settled.
 * Closing rejects new saves immediately, but never releases the lease early. */
export class ReaderSession {
  private pending: Promise<void> = Promise.resolve();
  private closing: Promise<void> | undefined;

  private constructor(private release: () => void) {}

  static tryOpen(gate: ReaderSessionGate, bookId: string): ReaderSession | null {
    const release = gate.tryAcquire(bookId);
    return release ? new ReaderSession(release) : null;
  }

  enqueue(save: () => Promise<void>, onError: (error: unknown) => void): void {
    if (this.closing) return;
    // Serialize snapshots in capture order, continuing after a failed write.
    this.pending = this.pending.catch(() => {}).then(save).catch(onError);
  }

  close(): Promise<void> {
    if (!this.closing) this.closing = this.pending.finally(this.release);
    return this.closing;
  }
}
