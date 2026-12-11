/* SPDX-License-Identifier: MPL-2.0 */
import type { BookMetadata } from '../model';
import type { RemoteCatalogEntry } from './remote-catalog';
import type { BookConflictSelection } from './book-conflict';

interface MergedCatalog {
  revision: number;
  entries: RemoteCatalogEntry[];
}

export interface CatalogAvailabilityEntry extends RemoteCatalogEntry {
  local: 'native' | 'legacy-candidate' | 'absent';
  canRequestDownload: boolean;
}

export interface CatalogAvailability {
  revision: number;
  entries: CatalogAvailabilityEntry[];
}

/** Combine the last merged journal with read-only local catalog information.
 * Legacy keys indicate possible copies, not verified bytes. Native rows win.
 * The result is advisory across storage snapshots; explicit selection must
 * recheck migration, reader leases, journal revision and outbox atomically.
 * No metadata migration, EPUB reads, provider calls or writes occur here.
 * Null means pending local capture; storage errors propagate. */
export async function listCatalogAvailability(
  journal: {listRemoteCatalog(): Promise<MergedCatalog | null>},
  native: {list(): Promise<BookMetadata[]>},
  legacy: {ids(): Promise<string[]>},
): Promise<CatalogAvailability | null> {
  const snapshot = await journal.listRemoteCatalog();
  if (snapshot === null) return null;
  const [books, legacyIds] = await Promise.all([native.list(),legacy.ids()]);
  const nativeIds = new Set(books.map(book => book.id));
  const candidates = new Set(legacyIds);
  return {
    revision:snapshot.revision,
    // Preserve all causal heads, including tombstones and conflicts, in order.
    entries:snapshot.entries.map(entry => {
      const local = nativeIds.has(entry.bookId) ? 'native'
        : candidates.has(entry.bookId) ? 'legacy-candidate' : 'absent';
      return {...entry,local,canRequestDownload:
        local === 'absent' && entry.status === 'live' && entry.observedOperation === null};
    }),
  };
}

/** A user selection is bound to the displayed journal revision and causal head. */
export interface CatalogDownloadSelection {
  bookId: string;
  revision: number;
  operationId: string;
}

/** Does not initiate a download. Conflicts and ineligible rows stay visible. */
export function selectCatalogDownload(catalog: CatalogAvailability, bookId: string): CatalogDownloadSelection | null {
  const entry = catalog.entries.find(candidate => candidate.bookId === bookId);
  if (!entry?.canRequestDownload || entry.status !== 'live' || entry.versions.length !== 1) return null;
  const [version] = entry.versions;
  if (version.metadata === null) return null;
  return {bookId,revision:catalog.revision,operationId:version.operationId};
}

/** Bind an explicit live-version choice to the complete displayed conflict.
 * Eligible scopes are observed native rows and unobserved remote-only rows.
 * This is advisory: the corresponding native transaction revalidates the full review.
 * Tombstone, possible legacy copies and previously observed absences cannot authorize resolution. */
export function selectCatalogConflict(catalog: CatalogAvailability, bookId: string,
  selectedId: string): BookConflictSelection | null {
  const entry = catalog.entries.find(candidate => candidate.bookId === bookId);
  if (!entry || entry.status !== 'conflict' ||
      entry.versions.length < 2 || entry.versions.length > 128) return null;
  const eligible = entry.local === 'native' ? entry.observedOperation !== null
    : entry.local === 'absent' && entry.observedOperation === null;
  if (!eligible) return null;
  const selected = entry.versions.find(version => version.operationId === selectedId);
  if (!selected || selected.metadata === null) return null;
  return {bookId,revision:catalog.revision,headIds:entry.versions.map(version=>version.operationId),selectedId};
}
