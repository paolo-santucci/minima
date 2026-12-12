/* SPDX-License-Identifier: MPL-2.0 */
import type { ReadingState } from '../model';
import type { HighlightProjection } from './materialization';

/** Shared by a reader session and background materialization. A reader must
 * hold its lease until all queued state saves have settled. In-process only;
 * native revision and state guards remain authoritative across processes. */
export class ReaderSessionGate {
  private held = new Set<string>();

  tryAcquire(bookId: string): (() => void) | null {
    if (this.held.has(bookId)) return null;
    this.held.add(bookId);
    let released = false;
    return () => {
      if (released) return;
      released = true;
      this.held.delete(bookId);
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
    private journal: HighlightRepository) {}

  async apply(bookId: string): Promise<InactiveHighlightResult> {
    const release = this.gate.tryAcquire(bookId);
    if (!release) return {status:'deferred',reason:'reader-busy'};
    try {
      const current = await this.states.getPersisted(bookId);
      const projection = current === undefined
        ? await this.journal.applyHighlightsForMissingState(bookId)
        : await this.journal.applyHighlights(current);
      return projection === null
        ? {status:'deferred',reason:'storage-contention'}
        : {status:'projected',projection};
    } finally {
      release();
    }
  }
}
