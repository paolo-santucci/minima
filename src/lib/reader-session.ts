/* SPDX-License-Identifier: MPL-2.0 */
import type { ReadingState } from './model';
import { withReceived, type ReceivedHighlights } from './received-highlights';
import type { BookAccessLease, NativeBookLeasePort, ReaderSessionGate } from './sync/inactive-highlights';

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

/** What a lent book received, and the last capture made without knowing it. */
interface Receipt {
  readonly through: number;
  readonly highlights: ReceivedHighlights;
}

/** Owns a per-book lease until every accepted save has settled.
 * Closing rejects new saves immediately, but never releases the lease early.
 * `lend` is the one time another owner holds the book while the session lives. */
export class ReaderSession {
  private pending: Promise<void> = Promise.resolve();
  private closing: Promise<void> | undefined;
  private captured = 0;
  private inFlight = 0;
  private durable = 0;
  private retained: RetainedSave | undefined;
  private listener: ((status: SaveStatus) => void) | undefined;
  private lastEmitted: SaveStatus = { kind: 'idle' };
  private readonly receipts: Receipt[] = [];
  /** The stored state changed in a way this session could not read: saving would undo it. */
  private outdated = false;

  /** `lease` is null only while the book is lent, or after it could not be taken back. */
  private constructor(
    private lease: BookAccessLease | null,
    private readonly bookId: string,
    private readonly ports?: ReaderSessionPorts,
    private readonly gate?: ReaderSessionGate,
  ) {}

  static tryOpen(gate: ReaderSessionGate, bookId: string): ReaderSession | null {
    const release = gate.tryAcquire(bookId);
    return release ? new ReaderSession({ leaseId: undefined, release: async () => release() }, bookId) : null;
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
    return new ReaderSession(access.lease, bookId, ports, gate);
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

  /**
   * Lets `work` own the book for as long as it runs, without closing the reader. Accepted saves
   * settle first and later ones wait. `received` runs before any of them with the highlights `work`
   * stored; a snapshot captured before that call gets them too, so no save can undo what arrived.
   * Returns false, without running `work`, when the session is closing or its last save failed.
   */
  lend(work: () => Promise<void>, received: (highlights: ReceivedHighlights) => void): Promise<boolean> {
    const { ports } = this;
    if (this.closing || !ports) return Promise.resolve(false);
    const task = this.pending.catch(() => {}).then(async () => {
      if (this.closing || this.outdated || this.saveStatus.kind === 'failed') return false;
      const before = (await ports.readState(this.bookId)).highlights;
      await this.releaseLease();
      try {
        await work();
      } finally {
        await this.receive(ports, before, received);
        // A lease that cannot be taken back now is asked for again by the next save.
        await this.ownedLease().catch(() => undefined);
      }
      return true;
    });
    this.pending = task.then(() => undefined, () => undefined);
    return task;
  }

  private async receive(
    ports: ReaderSessionPorts,
    before: ReceivedHighlights['before'],
    received: (highlights: ReceivedHighlights) => void,
  ): Promise<void> {
    let highlights: ReceivedHighlights;
    try {
      highlights = { before, after: (await ports.readState(this.bookId)).highlights };
    } catch {
      this.outdated = true;
      return;
    }
    this.receipts.push({ through: this.captured, highlights });
    received(highlights);
  }

  /** The snapshot with everything that was received after it was captured. */
  private current(seq: number, state: ReadingState): ReadingState {
    return this.receipts.filter(receipt => seq <= receipt.through).reduce(
      (known, receipt) => ({ ...known, highlights: withReceived(known.highlights, receipt.highlights) }), state);
  }

  private async releaseLease(): Promise<void> {
    const { lease } = this;
    this.lease = null;
    await lease?.release();
  }

  private async ownedLease(): Promise<BookAccessLease> {
    if (this.lease) return this.lease;
    const access = await this.gate?.acquire(this.bookId, 'reader', this.ports?.leases);
    if (access?.kind !== 'acquired') throw new LocalSaveError('runtime-unavailable');
    this.lease = access.lease;
    return this.lease;
  }

  private submit(seq: number, state: ReadingState, onError: (error: unknown) => void): void {
    this.inFlight += 1;
    this.emit();
    const ports = this.ports;
    this.pending = this.pending
      .catch(() => {})
      .then(async () => {
        if (!ports || this.outdated) throw new LocalSaveError('runtime-unavailable');
        if (state.id !== this.bookId) throw new LocalSaveError('invalid-request');
        const { leaseId } = await this.ownedLease();
        await ports.saveState(this.current(seq, state), leaseId);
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
          await this.releaseLease();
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
