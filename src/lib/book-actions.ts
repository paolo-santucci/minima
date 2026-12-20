// SPDX-License-Identifier: MPL-2.0
/**
 * The actions of a library book's menu (mark finished or unfinished, clear highlights and notes)
 * over injected ports, so the native app and the browser preview share one lease and outcome
 * contract.
 */
import type { BookMarks } from './reading-marks';
import type { BookAccessReply } from './sync/inactive-highlights';

export type BookMenuRow = 'finish' | 'unfinish' | 'evict' | 'divider' | 'clear' | 'remove';

// <!-- CANON GAP: bible §6.6 "Interim book menu" lists no mark or clear rows (spec OQ-02); the
// order here follows its "Book actions" paragraph. -->
/** Bible §6.6 order; rows that do not apply are left out; a divider only before clear or remove. */
export function bookMenuRows({ marks, lifecycle }: {
  marks: BookMarks;
  lifecycle: { evict: boolean; remove: boolean } | null;
}): BookMenuRow[] {
  const rows: BookMenuRow[] = [marks.mark.kind === 'finished' ? 'unfinish' : 'finish'];
  if (lifecycle?.evict) rows.push('evict');
  const danger: BookMenuRow[] = [];
  if (marks.annotated) danger.push('clear');
  if (lifecycle?.remove) danger.push('remove');
  if (danger.length > 0) rows.push('divider', ...danger);
  return rows;
}

/** `busy`: the book is in use; `changed`: it moved under the caller; `storage`: a port threw. */
export type BookActionOutcome =
  | { kind: 'done' }
  | { kind: 'failed'; reason: 'busy' | 'changed' | 'storage' };

/** What a confirmation states; a clearer may carry more for its own `apply`. */
export interface ClearPlan { readonly bookId: string; readonly highlights: number; readonly notes: number }

/** Native: the journal repository. Preview: the IndexedDB marks store. */
export interface FinishedWriter {
  setFinished(bookId: string, finished: boolean, basis: readonly string[] | null, at: string):
    Promise<'applied' | 'unchanged' | 'stale'>;
}

/** Native: the journal and `clear_book_highlights`. Preview: the IndexedDB states. */
export interface HighlightClearer {
  /** Null when there is nothing to clear. */
  plan(bookId: string): Promise<ClearPlan | null>;
  apply(plan: ClearPlan, leaseId: string | undefined): Promise<'applied' | 'stale'>;
}

export interface BookActionPorts {
  /** The book's mutation lease. */
  acquire(bookId: string): Promise<BookAccessReply>;
  finished: FinishedWriter;
  clearer: HighlightClearer;
  now(): string;
}

function outcomeOf(written: 'applied' | 'unchanged' | 'stale'): BookActionOutcome {
  return written === 'stale' ? { kind: 'failed', reason: 'changed' } : { kind: 'done' };
}

/**
 * No method rejects except `planClear`, and nothing is retried. A failed lease release does not
 * replace the outcome: the write is already decided, and reporting a failure would claim that a
 * committed change was not made.
 */
export class BookActions {
  constructor(private readonly ports: BookActionPorts) {}

  markFinished(bookId: string): Promise<BookActionOutcome> {
    return this.setFinishedUnderLease(bookId, true, null);
  }

  /** `basis`: the finished heads the reader saw; refused as `changed` when they moved. */
  markUnfinished(bookId: string, basis: readonly string[]): Promise<BookActionOutcome> {
    return this.setFinishedUnderLease(bookId, false, basis);
  }

  /** From the open reader: its session owns the book, so no lease is taken. */
  async finishFromReader(bookId: string): Promise<BookActionOutcome> {
    try {
      return outcomeOf(await this.ports.finished.setFinished(bookId, true, null, this.ports.now()));
    } catch {
      return { kind: 'failed', reason: 'storage' };
    }
  }

  /** Reads only, so no lease; rejects when the clearer cannot read. */
  planClear(bookId: string): Promise<ClearPlan | null> {
    return this.ports.clearer.plan(bookId);
  }

  async confirmClear(plan: ClearPlan): Promise<BookActionOutcome> {
    try {
      const access = await this.ports.acquire(plan.bookId);
      if (access.kind === 'deferred') return { kind: 'failed', reason: 'busy' };
      try {
        return outcomeOf(await this.ports.clearer.apply(plan, access.lease.leaseId));
      } finally {
        await access.lease.release().catch(() => {});
      }
    } catch {
      return { kind: 'failed', reason: 'storage' };
    }
  }

  private async setFinishedUnderLease(
    bookId: string, finished: boolean, basis: readonly string[] | null,
  ): Promise<BookActionOutcome> {
    try {
      const access = await this.ports.acquire(bookId);
      if (access.kind === 'deferred') return { kind: 'failed', reason: 'busy' };
      try {
        return outcomeOf(await this.ports.finished.setFinished(bookId, finished, basis, this.ports.now()));
      } finally {
        await access.lease.release().catch(() => {});
      }
    } catch {
      return { kind: 'failed', reason: 'storage' };
    }
  }
}
