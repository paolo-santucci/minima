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

/** Why the newest captured snapshot is not durable. Never carries raw messages. */
export type SaveFailureReason = 'storage-error' | 'lease-rejected' | 'identity-mismatch' | 'unavailable';

/** Durability of the newest snapshot captured by one session. */
export type SaveStatus =
  | { kind: 'idle' }
  | { kind: 'saving' }
  | { kind: 'saved' }
  | { kind: 'failed'; reason: SaveFailureReason };

/** Rejection of `close()` when the newest capture is not durable. */
export class ReaderSaveFailedError extends Error {
  readonly reason: SaveFailureReason;
  constructor(reason: SaveFailureReason) {
    super('Reading position could not be saved.');
    this.name = 'ReaderSaveFailedError';
    this.reason = reason;
  }
}

/** Local failures carry a closed code, like native errors, so mapping stays on `code`. */
class LocalSaveError extends Error {
  constructor(readonly code: 'invalid-request' | 'runtime-unavailable') {
    super(code);
  }
}

/** Maps an error to a closed reason by its `code` only; messages are never read. */
function failureReason(error: unknown): SaveFailureReason {
  const code = typeof error === 'object' && error !== null ? (error as { code?: unknown }).code : undefined;
  if (code === 'caller-authorization-rejected' || code === 'stale-session') return 'lease-rejected';
  if (code === 'invalid-request') return 'identity-mismatch';
  if (code === 'runtime-unavailable' || code === 'port-unavailable') return 'unavailable';
  return 'storage-error';
}

interface RetainedSave {
  seq: number;
  state: ReadingState;
  reason: SaveFailureReason;
  onError: (error: unknown) => void;
}

/** Owns a per-book lease until every accepted save has settled.
 * Closing rejects new saves immediately, but never releases the lease early. */
export class ReaderSession {
  private pending: Promise<void> = Promise.resolve();
  private closing: Promise<void> | undefined;
  private captured = 0;
  private inFlight = 0;
  private durable = 0;
  private retained: RetainedSave | undefined;
  private listener: ((status: SaveStatus) => void) | undefined;
  private lastEmitted: SaveStatus = { kind: 'idle' };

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
   * is accepted before close and settles before either lease is released.
   * Each call is numbered; a failure of the newest capture is retained for retry(). */
  enqueueState(state: ReadingState, onError: (error: unknown) => void): void {
    if (this.closing) return;
    this.captured += 1;
    this.retained = undefined;
    this.submit(this.captured, state, onError);
  }

  /** Durability of the newest capture. */
  get saveStatus(): SaveStatus {
    if (this.captured === 0) return { kind: 'idle' };
    if (this.inFlight === 0 && this.retained?.seq === this.captured && this.retained.seq > this.durable) {
      return { kind: 'failed', reason: this.retained.reason };
    }
    return this.durable === this.captured ? { kind: 'saved' } : { kind: 'saving' };
  }

  /** One listener; replaces any previous one. Never called once close() starts. */
  onSaveStatus(listener: (status: SaveStatus) => void): () => void {
    this.listener = listener;
    return () => {
      if (this.listener === listener) this.listener = undefined;
    };
  }

  /** Re-submits the retained snapshot while it is still the newest capture.
   * Returns false when nothing is retained, a newer capture exists, or the
   * session is closing. Each call enqueues one submission behind pending saves. */
  retry(): boolean {
    const retained = this.retained;
    if (this.closing || !retained || retained.seq !== this.captured) return false;
    this.submit(retained.seq, retained.state, retained.onError);
    return true;
  }

  private submit(seq: number, state: ReadingState, onError: (error: unknown) => void): void {
    this.inFlight += 1;
    this.emit();
    const ports = this.ports;
    this.pending = this.pending
      .catch(() => {})
      .then(async () => {
        if (!ports) throw new LocalSaveError('runtime-unavailable');
        if (state.id !== this.bookId) throw new LocalSaveError('invalid-request');
        await ports.saveState(state, this.leaseId);
      })
      .then(
        () => {
          this.inFlight -= 1;
          this.durable = Math.max(this.durable, seq);
          if (this.retained?.seq === seq) this.retained = undefined;
          this.emit();
        },
        (error: unknown) => {
          this.inFlight -= 1;
          // Only the newest capture is retained; an older failure is superseded.
          if (seq === this.captured) this.retained = { seq, state, reason: failureReason(error), onError };
          this.emit();
          onError(error);
        },
      );
  }

  private emit(): void {
    if (this.closing) return;
    const status = this.saveStatus;
    const last = this.lastEmitted;
    const same = status.kind === last.kind && (status.kind !== 'failed' || (last.kind === 'failed' && last.reason === status.reason));
    if (same) return;
    this.lastEmitted = status;
    this.listener?.(status);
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
          if (failure === undefined && this.saveStatus.kind !== 'failed') throw releaseError;
        }
        if (failure !== undefined) throw failure;
        const status = this.saveStatus;
        if (status.kind === 'failed') throw new ReaderSaveFailedError(status.reason);
      })();
    }
    return this.closing;
  }
}
