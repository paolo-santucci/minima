/* SPDX-License-Identifier: MPL-2.0 */
import type { ReadingState } from './model';
import type { NativeBookLeasePort, ReaderSessionGate } from './sync/inactive-highlights';

/** Canonical repositories bound to one reader lease. */
export interface ReaderSessionPorts {
  leases?: NativeBookLeasePort;
  readState(bookId: string): Promise<ReadingState>;
  readBook(bookId: string): Promise<ArrayBuffer>;
  saveState(state: ReadingState, leaseId: string | undefined): Promise<void>;
}

/** Owns a per-book lease until every accepted save has settled.
 * Closing rejects new saves immediately, but never releases the lease early. */
export class ReaderSession {
  private pending: Promise<void> = Promise.resolve();
  private closing: Promise<void> | undefined;

  private constructor(
    private lease: () => Promise<void>,
    private readonly bookId: string,
    private readonly leaseId: string | undefined,
    private readonly ports?: ReaderSessionPorts,
  ) {}

  static tryOpen(gate: ReaderSessionGate, bookId: string): ReaderSession | null {
    const release = gate.tryAcquire(bookId);
    return release ? new ReaderSession(async () => release(), bookId, undefined) : null;
  }

  /** Acquire the shared JS gate and native reader lease before canonical
   * reads. A deferred admission returns null after releasing the JS gate. */
  static async open(
    gate: ReaderSessionGate,
    bookId: string,
    ports: ReaderSessionPorts,
  ): Promise<ReaderSession | null> {
    const access = await gate.acquire(bookId, 'reader', ports.leases);
    if (access.kind === 'deferred') return null;
    return new ReaderSession(access.lease.release, bookId, access.lease.leaseId, ports);
  }

  private requireOpen(): void {
    if (this.closing) throw new Error('Reader session closed');
  }

  /** Read the committed canonical state under the held reader lease. A read
   * failure releases both leases before propagating the original error. */
  async readState(): Promise<ReadingState> {
    this.requireOpen();
    if (!this.ports) throw new Error('Reader storage unavailable');
    try {
      return await this.ports.readState(this.bookId);
    } catch (error) {
      await this.closeQuietly();
      throw error;
    }
  }

  /** Read the committed publication bytes under the held reader lease. */
  async readBook(): Promise<ArrayBuffer> {
    this.requireOpen();
    if (!this.ports) throw new Error('Reader storage unavailable');
    try {
      return await this.ports.readBook(this.bookId);
    } catch (error) {
      await this.closeQuietly();
      throw error;
    }
  }

  private async closeQuietly(): Promise<void> {
    try {
      await this.close();
    } catch {
      // The original read failure is reported; paired release was attempted.
    }
  }

  enqueue(save: () => Promise<void>, onError: (error: unknown) => void): void {
    if (this.closing) return;
    // Serialize snapshots in capture order, continuing after a failed write.
    this.pending = this.pending.catch(() => {}).then(save).catch(onError);
  }

  /** Persist one state snapshot through the session's leased writer. The save
   * is accepted before close and settles before either lease is released. */
  enqueueState(state: ReadingState, onError: (error: unknown) => void): void {
    if (this.closing) return;
    const ports = this.ports;
    if (!ports) {
      onError(new Error('Reader storage unavailable'));
      return;
    }
    this.enqueue(async () => {
      if (state.id !== this.bookId) throw new Error('Reading state identity mismatch');
      await ports.saveState(state, this.leaseId);
    }, onError);
  }

  close(): Promise<void> {
    if (!this.closing) {
      const drained = this.pending;
      this.closing = (async () => {
        let failure: unknown;
        try {
          await drained;
        } catch (error) {
          failure = error;
        }
        try {
          await this.lease();
        } catch (releaseError) {
          if (failure === undefined) throw releaseError;
        }
        if (failure !== undefined) throw failure;
      })();
    }
    return this.closing;
  }
}
