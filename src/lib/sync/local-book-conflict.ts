/* SPDX-License-Identifier: MPL-2.0 */
import { metadataOf } from '../library-repository';
import type { BookMetadata } from '../model';
import type { BookConflictSelection } from './book-conflict';
import type { BookProjection } from './book-materialization';
import type { ReaderSessionGate } from './inactive-highlights';

interface NativeCatalog {
  list(): Promise<BookMetadata[]>;
}
interface ConflictRepository {
  resolveBookConflict(selection: BookConflictSelection, local: BookMetadata): Promise<BookProjection | null>;
}

export type LocalBookConflictResult =
  | {status:'deferred'; reason:'book-busy' | 'not-local' | 'review-required'}
  | {status:'resolved'; book:BookMetadata};

/** Coordinate an explicitly confirmed live conflict choice for a native row.
 * Hold the shared reader lease through the atomic repository call. A native
 * catalog read never starts network access; revision,
 * outbox and catalog CAS remain authoritative across processes. */
export class LocalBookConflictResolver {
  constructor(private gate: ReaderSessionGate, private catalog: NativeCatalog,
    private journal: ConflictRepository) {}

  async resolve(selection: BookConflictSelection): Promise<LocalBookConflictResult> {
    if (!/^[a-f0-9]{64}$/.test(selection.bookId)) throw new Error('Invalid publication identity');
    const release = this.gate.tryAcquire(selection.bookId);
    if (!release) return {status:'deferred',reason:'book-busy'};
    try {
      const local = (await this.catalog.list()).find(book => book.id === selection.bookId);
      if (!local) return {status:'deferred',reason:'not-local'};
      const projection = await this.journal.resolveBookConflict(selection,metadataOf(local));
      if (projection?.kind !== 'update') return {status:'deferred',reason:'review-required'};
      return {status:'resolved',book:projection.book};
    } finally {
      release();
    }
  }
}
