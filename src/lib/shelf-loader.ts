/* SPDX-License-Identifier: MPL-2.0 */
/**
 * Reads the local inputs of the shelf and keeps the last good ones (FR-09). Every port is a
 * local read: no session, no provider request and no book bytes are reachable from here.
 */
import type { LibraryEntry } from './model';
import { buildShelf, type ShelfEntry, type ShelfInput } from './shelf';
import { emptyJournal, heads, type Journal } from './sync/journal';
import type { PersistentJournalRepository } from './sync/persistent';

export interface ShelfLoaderPorts {
  list(): Promise<LibraryEntry[]>;
  journal: Pick<PersistentJournalRepository, 'loadObserved'>;
}

type JournalPart = ShelfInput['journal'];

/** Splits the book heads into live, conflicted and removed. */
function readJournal(journal: Journal): JournalPart {
  const part: JournalPart = { live: new Map(), conflicted: new Set(), removed: new Set() };
  for (const group of heads(journal).values()) {
    const versions = group.flatMap(operation => (operation.kind === 'book' ? [operation] : []));
    if (versions.length === 0) continue;
    const [{ bookId, value }] = versions;
    if (versions.every(version => version.value === null)) part.removed.add(bookId);
    else if (versions.length === 1 && value) part.live.set(bookId, value);
    else part.conflicted.add(bookId);
  }
  return part;
}

/**
 * A removal on this device commits its tombstone straight to the journal, with nothing awaiting
 * capture, so a stored tombstone is never older than what was kept. Without this a removed
 * book would come back as a cloud card as soon as anything else awaits capture.
 */
function withRemovals(kept: JournalPart, stored: JournalPart): JournalPart {
  return { ...kept, removed: new Set([...kept.removed, ...stored.removed]) };
}

/**
 * Creates the loader of one library's shelf.
 *
 * The journal part is kept while local changes await capture (adding the removals already
 * stored) or when the journal cannot be read (none on a first load): that failure may not hide
 * the books on this device. It is logged, as the load has no other channel. Only the newest load
 * replaces what is kept, so a slow older load cannot overwrite a newer one.
 *
 * The returned load rejects only when the library list cannot be read.
 */
export function shelfLoader(ports: ShelfLoaderPorts): () => Promise<ShelfEntry[]> {
  let keptJournal: JournalPart | null = null;
  let newest = 0;

  return async () => {
    const mine = ++newest;
    const [local, read] = await Promise.all([
      ports.list(),
      ports.journal.loadObserved()
        // With nothing kept yet, the committed journal is still the best complete list.
        .then(observed => {
          const stored = readJournal(observed.journal);
          return observed.pending && keptJournal ? withRemovals(keptJournal, stored) : stored;
        })
        .catch((error: unknown) => {
          console.error('Minima: the journal could not be read for the shelf', error);
          return null;
        }),
    ]);
    const journal = read ?? keptJournal ?? readJournal(emptyJournal());
    // A journal that was never read is not kept: a later pending read must not prefer it.
    if (mine === newest) keptJournal = read ?? keptJournal;
    return buildShelf({ local, journal });
  };
}
