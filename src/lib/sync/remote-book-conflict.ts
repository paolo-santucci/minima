/* SPDX-License-Identifier: MPL-2.0 */
import type { BookMetadata } from '../model';
import type { BookConflictSelection } from './book-conflict';
import type { ReaderSessionGate } from './inactive-highlights';

interface NativeCatalog {
  list(): Promise<BookMetadata[]>;
}
interface LegacyCatalog {
  ids(): Promise<string[]>;
}
interface ConflictRepository {
  resolveRemoteBookConflict(selection: BookConflictSelection): Promise<boolean>;
}

export type RemoteBookConflictResult =
  | {status:'deferred'; reason:'book-busy' | 'local-copy' | 'review-required'}
  | {status:'resolved'};

/** Coordinate an explicitly confirmed remote-only live conflict review.
 * Check both catalogs without migration or EPUB reads under the shared reader
 * lease. Native revision, outbox and catalog absence guards remain authoritative
 * across processes; the legacy key check is advisory across storage systems.
 * No download, deletion or provider access is authorized by resolution.
 * Storage failures propagate; deferral requires a fresh review, not a retry. */
export class RemoteBookConflictResolver {
  constructor(private gate: ReaderSessionGate, private native: NativeCatalog,
    private legacy: LegacyCatalog, private journal: ConflictRepository) {}

  async resolve(selection: BookConflictSelection): Promise<RemoteBookConflictResult> {
    if (!/^[a-f0-9]{64}$/.test(selection.bookId)) throw new Error('Invalid publication identity');
    const release = this.gate.tryAcquire(selection.bookId);
    if (!release) return {status:'deferred',reason:'book-busy'};
    try {
      if ((await this.native.list()).some(book => book.id === selection.bookId)) {
        return {status:'deferred',reason:'local-copy'};
      }
      if ((await this.legacy.ids()).includes(selection.bookId)) {
        return {status:'deferred',reason:'local-copy'};
      }
      return await this.journal.resolveRemoteBookConflict(selection)
        ? {status:'resolved'} : {status:'deferred',reason:'review-required'};
    } finally {
      release();
    }
  }
}
