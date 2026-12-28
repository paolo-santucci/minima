// SPDX-License-Identifier: MPL-2.0
/**
 * The actions of a library book's menu (edit the metadata, mark finished or unfinished, clear highlights and notes)
 * over injected ports, so the native app and the browser preview share one lease and outcome
 * contract.
 */
import type { AnnotationCount, BookMarks } from './reading-marks';
import type { ShelfEntry } from './shelf';
import type { MetadataChanges } from './metadata-edit';
import type { BookAccessReply } from './sync/inactive-highlights';

/** The LIB-013 action slots; the divider is a layout row rather than an action. */
export type BookActionSlot = 'export' | 'edit' | 'finish' | 'unfinish' | 'merge' | 'evict' | 'clear' | 'remove';
export type BookMenuRow = BookActionSlot | 'divider';

/** Header facts and ordered rows of the book-actions sheet. */
export interface BookActionsModel {
  title: string;
  author: string;
  state: 'on-device' | 'not-on-device';
  annotations: AnnotationCount;
  /** The other copies of the book that `merge` would fold into this one. */
  copies: number;
  rows: BookMenuRow[];
}

const NO_MARKS: BookMarks = { mark: { kind: 'none' }, highlights: 0, notes: 0, finishedBasis: [] };

/** Bible §6.6 order; rows that do not apply are left out; a divider only before clear or remove. */
export function bookMenuRows({ onDevice, editable = false, marks, lifecycle, copies = 0 }: {
  /** Export reads the EPUB's cover and this device's highlights, so the book must be here (OBS-011). */
  onDevice: boolean;
  /** This store can edit a book it holds (LIB-021). */
  editable?: boolean;
  marks: BookMarks;
  lifecycle: { evict: boolean; remove: boolean } | null;
  /** Other copies that can be removed. The kept one takes their highlights, so it must be here. */
  copies?: number;
}): BookMenuRow[] {
  const rows: BookMenuRow[] = onDevice ? ['export'] : [];
  if (onDevice && editable) rows.push('edit');
  rows.push(marks.mark.kind === 'finished' ? 'unfinish' : 'finish');
  if (onDevice && copies > 0) rows.push('merge');
  if (lifecycle?.evict) rows.push('evict');
  const danger: BookMenuRow[] = [];
  if (marks.highlights > 0) danger.push('clear');
  if (lifecycle?.remove) danger.push('remove');
  if (danger.length > 0) rows.push('divider', ...danger);
  return rows;
}

/**
 * The sheet model for one shelf entry. It derives only from the shelf entry, the book's
 * marks and the caller's lifecycle facts and performs no read: missing marks add no
 * finished mark or annotation, and a null lifecycle (browser preview or no lifecycle
 * support) omits eviction and removal. Eviction additionally requires a local entry;
 * removal follows the lifecycle facts for both local and cloud entries.
 */
export function bookActionModel({ entry, marks, lifecycle, copies = 0, editable = false }: {
  entry: ShelfEntry;
  marks?: BookMarks | null;
  lifecycle?: { evict: boolean; remove: boolean } | null;
  copies?: number;
  editable?: boolean;
}): BookActionsModel {
  const lifecycleFacts = lifecycle
    ? { evict: entry.origin === 'local' && lifecycle.evict, remove: lifecycle.remove }
    : null;
  const { highlights, notes } = marks ?? NO_MARKS;
  return {
    title: entry.book.title,
    author: entry.book.authors[0]?.name ?? '',
    state: entry.origin === 'local' ? 'on-device' : 'not-on-device',
    annotations: { highlights, notes },
    copies,
    rows: bookMenuRows({ onDevice: entry.origin === 'local', editable, marks: marks ?? NO_MARKS, lifecycle: lifecycleFacts, copies }),
  };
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

/** Native: `edit_book_metadata`. The preview has none. */
export interface MetadataEditor {
  edit(bookId: string, changes: MetadataChanges, leaseId: string | undefined): Promise<'applied' | 'unchanged'>;
}

export interface BookActionPorts {
  /** The book's mutation lease. */
  acquire(bookId: string): Promise<BookAccessReply>;
  finished: FinishedWriter;
  clearer: HighlightClearer;
  editor?: MetadataEditor;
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

  confirmClear(plan: ClearPlan): Promise<BookActionOutcome> {
    return this.writeUnderLease(plan.bookId, leaseId => this.ports.clearer.apply(plan, leaseId));
  }

  /** Whether this store can edit a book's metadata at all. */
  get canEdit(): boolean {
    return this.ports.editor !== undefined;
  }

  async editMetadata(bookId: string, changes: MetadataChanges): Promise<BookActionOutcome> {
    const { editor } = this.ports;
    if (!editor) return { kind: 'failed', reason: 'storage' };
    return this.writeUnderLease(bookId, leaseId => editor.edit(bookId, changes, leaseId));
  }

  private setFinishedUnderLease(
    bookId: string, finished: boolean, basis: readonly string[] | null,
  ): Promise<BookActionOutcome> {
    return this.writeUnderLease(bookId, () => this.ports.finished.setFinished(bookId, finished, basis, this.ports.now()));
  }

  private async writeUnderLease(
    bookId: string, write: (leaseId: string | undefined) => Promise<'applied' | 'unchanged' | 'stale'>,
  ): Promise<BookActionOutcome> {
    try {
      const access = await this.ports.acquire(bookId);
      if (access.kind === 'deferred') return { kind: 'failed', reason: 'busy' };
      try {
        return outcomeOf(await write(access.lease.leaseId));
      } finally {
        await access.lease.release().catch(() => {});
      }
    } catch {
      return { kind: 'failed', reason: 'storage' };
    }
  }
}
