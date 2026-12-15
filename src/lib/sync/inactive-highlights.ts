/* SPDX-License-Identifier: MPL-2.0 */
import type { ReadingState } from '../model';
import type {
  AcquireLeaseRequest,
  LeaseMode,
  LeaseReply,
  ReleaseLeaseRequest,
  ReleaseReply,
} from './materialization-contract';
import type { HighlightProjection } from './materialization';

/** Native lease adapter surface consumed by the shared per-book gate. */
export interface NativeBookLeasePort {
  acquireBookLease(input: AcquireLeaseRequest): Promise<LeaseReply>;
  releaseBookLease(input: ReleaseLeaseRequest): Promise<ReleaseReply>;
}

/** Why a reader or mutation did not become the book owner. */
export type BookAccessDeferral = 'reader-busy' | 'contention';

/** Paired native reader/mutation lease; releasing it clears both native and JS ownership. */
export interface BookAccessLease {
  readonly leaseId: string | undefined;
  release(): Promise<void>;
}

export type BookAccessReply =
  | { kind: 'acquired'; lease: BookAccessLease }
  | { kind: 'deferred'; reason: BookAccessDeferral };

interface HeldEntry {
  mode: LeaseMode;
  leaseId?: string;
}

/** Shared by a reader session and background materialization. A reader must
 * hold its lease until all queued state saves have settled. In-process only;
 * native revision and state guards remain authoritative across processes. */
export class ReaderSessionGate {
  private held = new Map<string, HeldEntry>();

  /** Acquire only the in-process JS gate. Legacy composition keeps this
   * synchronous, mode-agnostic behaviour; new composition uses `acquire`. */
  tryAcquire(bookId: string, mode: LeaseMode = 'reader'): (() => void) | null {
    if (this.held.has(bookId)) return null;
    const entry: HeldEntry = { mode };
    this.held.set(bookId, entry);
    let released = false;
    return () => {
      if (released) return;
      released = true;
      if (this.held.get(bookId) === entry) this.held.delete(bookId);
    };
  }

  private deferReason(bookId: string): BookAccessDeferral | null {
    const holder = this.held.get(bookId);
    if (!holder) return null;
    return holder.mode === 'reader' ? 'reader-busy' : 'contention';
  }

  /** Current in-process owner mode, or null when the book is free. */
  currentMode(bookId: string): LeaseMode | null {
    return this.held.get(bookId)?.mode ?? null;
  }

  /** Native token of the active reader lease for a book, if one was acquired. */
  readerLeaseId(bookId: string): string | undefined {
    const holder = this.held.get(bookId);
    return holder?.mode === 'reader' ? holder.leaseId : undefined;
  }

  /** Acquire the shared JS gate and, when supplied, the native lease in order.
   * Reader ownership is reported as `reader-busy` before mutation `contention`.
   * Failure to acquire or release the native lease never leaves the JS gate or
   * native ownership paired incorrectly. */
  async acquire(
    bookId: string,
    mode: LeaseMode,
    leases?: NativeBookLeasePort,
  ): Promise<BookAccessReply> {
    const blocked = this.deferReason(bookId);
    if (blocked) return { kind: 'deferred', reason: blocked };
    const entry: HeldEntry = { mode };
    this.held.set(bookId, entry);
    const releaseJs = () => {
      if (this.held.get(bookId) === entry) this.held.delete(bookId);
    };
    if (!leases) {
      let released = false;
      return {
        kind: 'acquired',
        lease: {
          leaseId: undefined,
          release: async () => {
            if (released) return;
            released = true;
            releaseJs();
          },
        },
      };
    }
    let reply: LeaseReply;
    try {
      reply = await leases.acquireBookLease({ bookId, mode });
    } catch (error) {
      releaseJs();
      throw error;
    }
    if (reply.kind !== 'acquired') {
      releaseJs();
      return { kind: 'deferred', reason: reply.reason };
    }
    entry.leaseId = reply.leaseId;
    let releaseTask: Promise<void> | undefined;
    return {
      kind: 'acquired',
      lease: {
        leaseId: reply.leaseId,
        release: () => {
          if (!releaseTask) {
            releaseTask = (async () => {
              try {
                await leases.releaseBookLease({ bookId, leaseId: reply.leaseId });
              } finally {
                releaseJs();
              }
            })();
          }
          return releaseTask;
        },
      },
    };
  }
}

interface PersistedStates {
  getPersisted(id: string): Promise<ReadingState | undefined>;
}
interface HighlightRepository {
  applyHighlights(state: ReadingState): Promise<HighlightProjection | null>;
  applyHighlightsForMissingState(bookId: string): Promise<HighlightProjection | null>;
}
export type InactiveHighlightResult =
  | {status:'deferred'; reason:'reader-busy' | 'storage-contention'}
  | {status:'projected'; projection:HighlightProjection};

/** Resolves legacy migration before choosing the existing or absent-row CAS.
 * The same gate must be used by every reader session in the composition.
 * Neither network access nor production scheduling is enabled here. */
export class InactiveHighlightMaterializer {
  constructor(private gate: ReaderSessionGate, private states: PersistedStates,
    private journal: HighlightRepository, private leases?: NativeBookLeasePort) {}

  async apply(bookId: string): Promise<InactiveHighlightResult> {
    let release: () => Promise<void>;
    if (this.leases) {
      const access = await this.gate.acquire(bookId, 'mutation', this.leases);
      if (access.kind === 'deferred') {
        return {
          status: 'deferred',
          reason: access.reason === 'reader-busy' ? 'reader-busy' : 'storage-contention',
        };
      }
      release = () => access.lease.release();
    } else {
      const gateRelease = this.gate.tryAcquire(bookId);
      if (!gateRelease) return {status:'deferred',reason:'reader-busy'};
      release = async () => { gateRelease(); };
    }
    try {
      const current = await this.states.getPersisted(bookId);
      const projection = current === undefined
        ? await this.journal.applyHighlightsForMissingState(bookId)
        : await this.journal.applyHighlights(current);
      return projection === null
        ? {status:'deferred',reason:'storage-contention'}
        : {status:'projected',projection};
    } finally {
      await release();
    }
  }
}
