// SPDX-License-Identifier: MPL-2.0
/**
 * Merges the copies of a book into the one the reader keeps: what was made in the others moves to
 * it, then they leave the library. A copy is removed only after everything it holds is stored, and
 * nothing at all is written while a highlight has no place in the kept copy. Repeating a merge that
 * stopped half way adds nothing twice, because a moved highlight keeps its id.
 */
import type { BookActionOutcome } from './book-actions';
import type { Highlight, ReadingState } from './model';
import type { CopyAnnotations } from './sync/copy-annotations';

/** The kept copy under its reader lease; `close` rejects when the enqueued state was not stored. */
export interface KeptCopySession {
  readState(): Promise<ReadingState>;
  readBook(): Promise<ArrayBuffer>;
  enqueueState(state: ReadingState, onError: (error: unknown) => void): void;
  close(): Promise<void>;
}

type Position = NonNullable<CopyAnnotations['position']>;

export interface MergeCopiesPorts {
  /** Moves staged edits to the journal; false when some are still staged. */
  capture(): Promise<boolean>;
  annotations(bookId: string): Promise<CopyAnnotations>;
  /** Null when the book is in use. */
  open(bookId: string): Promise<KeptCopySession | null>;
  /** Null for a highlight whose passage is not in these bytes. */
  place(bytes: ArrayBuffer, highlights: readonly Highlight[]): Promise<(Highlight | null)[]>;
  finish(bookId: string): Promise<BookActionOutcome>;
  /** Removes a copy from the library on every device; false when it stayed. */
  remove(bookId: string): Promise<boolean>;
}

export type MergeOutcome =
  | { kind: 'merged' }
  /** Nothing was changed. */
  | { kind: 'refused'; reason: 'busy' | 'conflict' | 'storage' }
  | { kind: 'refused'; reason: 'unplaced'; count: number }
  /** The kept copy has everything, and at least one other copy is still in the library. */
  | { kind: 'not-removed' };

const samePassage = (a: Highlight, b: Highlight): boolean => a.cfi === b.cfi && a.note === b.note;

/** Adds what the kept copy lacks. Its own position stays; without one it takes `position`. */
function withMoved(state: ReadingState, moved: readonly Highlight[], position: Position | null): ReadingState | null {
  const highlights = [...state.highlights];
  for (const highlight of moved) {
    if (!highlights.some(held => held.id === highlight.id || samePassage(held, highlight))) highlights.push(highlight);
  }
  const adopted = state.cfi === null ? position : null;
  if (highlights.length === state.highlights.length && !adopted) return null;
  return {
    ...state, highlights,
    ...(adopted && { cfi: adopted.cfi }),
    ...(adopted && adopted.fraction !== null && { fraction: adopted.fraction }),
  };
}

export class MergeCopies {
  constructor(private readonly ports: MergeCopiesPorts) {}

  /** Never rejects. */
  async merge(keptId: string, otherIds: readonly string[]): Promise<MergeOutcome> {
    let moved: MergeOutcome | null;
    try {
      moved = await this.moveAnnotations(keptId, otherIds);
    } catch {
      return { kind: 'refused', reason: 'storage' };
    }
    if (moved) return moved;
    try {
      // What was just stored is staged, and no copy can be removed while anything is.
      if (!await this.ports.capture()) return { kind: 'not-removed' };
      for (const id of otherIds) if (!await this.ports.remove(id)) return { kind: 'not-removed' };
    } catch {
      return { kind: 'not-removed' };
    }
    return { kind: 'merged' };
  }

  /** Null when the kept copy holds everything. */
  private async moveAnnotations(keptId: string, otherIds: readonly string[]): Promise<MergeOutcome | null> {
    if (!await this.ports.capture()) return { kind: 'refused', reason: 'busy' };
    const copies = await Promise.all(otherIds.map(id => this.ports.annotations(id)));
    if (copies.some(copy => copy.conflicted)) return { kind: 'refused', reason: 'conflict' };

    const session = await this.ports.open(keptId);
    if (!session) return { kind: 'refused', reason: 'busy' };
    let refused: MergeOutcome | null = null;
    try {
      const highlights = copies.flatMap(copy => copy.highlights);
      const placed = highlights.length === 0 ? [] : await this.ports.place(await session.readBook(), highlights);
      const moved = placed.filter(highlight => highlight !== null);
      if (moved.length < highlights.length) {
        refused = { kind: 'refused', reason: 'unplaced', count: highlights.length - moved.length };
      } else {
        const position = copies.find(copy => copy.position)?.position ?? null;
        const next = withMoved(await session.readState(), moved, position);
        // `close` reports the failure of this save.
        if (next) session.enqueueState(next, () => {});
      }
    } finally {
      await session.close();
    }
    if (refused) return refused;
    if (copies.some(copy => copy.finished)) {
      const finished = await this.ports.finish(keptId);
      // The highlights are stored already, so this is no longer "nothing was changed".
      if (finished.kind === 'failed') return { kind: 'not-removed' };
    }
    return null;
  }
}
