/* SPDX-License-Identifier: MPL-2.0 */
/** The decisions synchronization leaves to the reader, one per book or highlight with competing versions (UX-010). */
import { selectCatalogConflict, type CatalogAvailability } from './catalog-availability';
import { syncStrings } from './sync-strings';

export interface SyncChoice {
  readonly key: string;
  readonly bookId: string;
  /** Null when the choice is between versions of the book itself. */
  readonly highlightId: string | null;
  readonly title: string;
  readonly detail: string;
}

/**
 * Only decisions that can be taken now are listed: a removed book shows none of its highlights, and a
 * catalog that waits for a capture is null and lists nothing.
 */
export function syncChoices(
  catalog: CatalogAvailability | null,
  annotationConflicts: Readonly<Record<string, readonly string[]>>,
): SyncChoice[] {
  if (catalog === null) return [];
  return catalog.entries.flatMap((entry): SyncChoice[] => {
    const { bookId } = entry;
    if (entry.removed || entry.pendingCapture) return [];
    const metadata = entry.versions.find((version) => version.metadata !== null)?.metadata ?? null;
    const title = metadata === null ? syncStrings.choices.untitled : metadata.title.trim() || metadata.filename;
    const book = entry.versions.some((version) => selectCatalogConflict(catalog, bookId, version.operationId) !== null)
      ? [{ key: bookId, bookId, highlightId: null, title, detail: syncStrings.choices.book(entry.versions.length) }] : [];
    return [...book, ...(annotationConflicts[bookId] ?? []).map((highlightId) => (
      { key: `${bookId}/${highlightId}`, bookId, highlightId, title, detail: syncStrings.choices.highlight }))];
  });
}
