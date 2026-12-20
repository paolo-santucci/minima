/* SPDX-License-Identifier: MPL-2.0 */
/**
 * Reads the local inputs of the shelf and keeps the last good ones (FR-09). Every port is a
 * local read: no session, no provider request and no book bytes are reachable from here.
 */
import type { LibraryEntry } from './model';
import { buildShelf, type ShelfEntry, type ShelfInput } from './shelf';
import { emptyJournal, heads, type Journal, type Operation } from './sync/journal';
import type { PersistentJournalRepository } from './sync/persistent';
import { SHELF_PAGE_SIZE, type RemoteFileKey, type RemoteShelfPort, type ShelfRow } from './sync/remote-library';

/** The format's cap on the sources of one book, which native matching also enforces. */
const MAX_MATCH_SOURCES = 16;

type ShelfReads = Pick<RemoteShelfPort, 'shelf' | 'matchSources'>;

export interface ShelfLoaderPorts {
  list(): Promise<LibraryEntry[]>;
  journal: Pick<PersistentJournalRepository, 'loadObserved'>;
  /** Asked on every load because the provider can change; undefined in the preview or with none. */
  remoteShelf(): ShelfReads | undefined;
}

type JournalPart = ShelfInput['journal'];
/** Found rows and their matches are one answer: they are kept or replaced together. */
type FoundPart = Pick<ShelfInput, 'found' | 'matches'>;
type MatchRequest = Parameters<RemoteShelfPort['matchSources']>[0][number];

const NOTHING_FOUND: FoundPart = { found: { scope: 'not-current', rows: [] }, matches: [] };

/** The sources of the nearest live values below a tombstone, which has no value of its own. */
function supersededSources(tombstones: Operation[], byId: Map<string, Operation>): RemoteFileKey[] {
  const sources: RemoteFileKey[] = [];
  const pending = tombstones.flatMap(operation => operation.parents);
  const seen = new Set<string>();
  for (let id = pending.pop(); id !== undefined; id = pending.pop()) {
    const operation = byId.get(id);
    if (seen.has(id) || operation?.kind !== 'book') continue;
    seen.add(id);
    if (operation.value) sources.push(...(operation.value.sources ?? []));
    else pending.push(...operation.parents);
  }
  return sources;
}

/**
 * Path and revision only, once each and at most the native cap, which rejects the whole call
 * when exceeded. Ordered first, so the ones kept do not depend on the order of the heads.
 */
function matchSourcesOf(sources: RemoteFileKey[]): RemoteFileKey[] {
  const unique = new Map(sources.map(({ path, revision }) => [path + '\0' + revision, { path, revision }]));
  const ordered = [...unique].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  return ordered.slice(0, MAX_MATCH_SOURCES).map(([, source]) => source);
}

/** Splits the book heads into live, conflicted and removed, and lists what to match for each. */
function readJournal(journal: Journal): { part: JournalPart; requests: MatchRequest[] } {
  const part: JournalPart = { live: new Map(), conflicted: new Set(), removed: new Map() };
  const requests: MatchRequest[] = [];
  const byId = new Map(journal.operations.map(operation => [operation.id, operation]));
  for (const group of heads(journal).values()) {
    const versions = group.flatMap(operation => (operation.kind === 'book' ? [operation] : []));
    if (versions.length === 0) continue;
    const [{ bookId, value }] = versions;
    const values = versions.flatMap(version => (version.value ? [version.value] : []));
    const sources = matchSourcesOf(
      values.length ? values.flatMap(live => live.sources ?? []) : supersededSources(versions, byId));
    if (values.length === 0) part.removed.set(bookId, sources);
    else if (versions.length === 1 && value) part.live.set(bookId, value);
    else part.conflicted.add(bookId);
    if (sources.length) requests.push({ bookId, sources });
  }
  return { part, requests };
}

/**
 * A removal on this device commits its tombstone straight to the journal, with nothing awaiting
 * capture, so a stored tombstone is never older than what was kept. Without this a removed
 * book would come back as a cloud card as soon as anything else awaits capture.
 */
function withRemovals(
  kept: ReturnType<typeof readJournal>, stored: JournalPart,
): ReturnType<typeof readJournal> {
  const removed = new Map([...kept.part.removed, ...stored.removed]);
  return { ...kept, part: { ...kept.part, removed } };
}

/** Every page of the shelf; null when native code refused one or the cursor does not advance. */
async function readRows(reads: ShelfReads): Promise<ShelfInput['found'] | null> {
  const rows: ShelfRow[] = [];
  let after: RemoteFileKey | undefined;
  do {
    const reply = await reads.shelf(after);
    if (!reply.ok) return null;
    const { scope, next } = reply.value;
    // The folder or grant changed: nothing already read belongs on the shelf.
    if (scope === 'not-current') return NOTHING_FOUND.found;
    if (next && next.path === after?.path && next.revision === after.revision) {
      throw new Error('The remote shelf cursor did not advance');
    }
    rows.push(...reply.value.rows);
    after = next;
  } while (after);
  return { scope: 'current', rows };
}

/** The found rows and source matches; null when either read failed (advisory, EC-06). */
async function readFound(reads: ShelfReads, requests: MatchRequest[]): Promise<FoundPart | null> {
  try {
    const found = await readRows(reads);
    if (!found) return null;
    if (found.scope === 'not-current') return NOTHING_FOUND;
    const matches: ShelfInput['matches'] = [];
    for (let start = 0; start < requests.length; start += SHELF_PAGE_SIZE) {
      const reply = await reads.matchSources(requests.slice(start, start + SHELF_PAGE_SIZE));
      if (!reply.ok) return null;
      matches.push(...reply.value);
    }
    return { found, matches };
  } catch (error) {
    console.error('Minima: the remote shelf could not be read', error);
    return null;
  }
}

/**
 * Creates the loader of one library's shelf.
 *
 * The journal part is kept while local changes await capture (adding the removals already
 * stored) or when the journal cannot be read (none on a first load), and the found part when
 * its native read fails: neither failure may hide the books on this device. Both failures are
 * logged, as the load has no other channel. Only the newest load replaces what is kept, so a
 * slow older load cannot bring back the files of a folder that is no longer connected.
 *
 * The returned load rejects only when the library list cannot be read.
 */
export function shelfLoader(ports: ShelfLoaderPorts): () => Promise<ShelfEntry[]> {
  let keptJournal: ReturnType<typeof readJournal> | null = null;
  let keptFound = NOTHING_FOUND;
  let newest = 0;

  return async () => {
    const mine = ++newest;
    const [local, read] = await Promise.all([
      ports.list(),
      ports.journal.loadObserved()
        // With nothing kept yet, the committed journal is still the best complete list.
        .then(observed => {
          const stored = readJournal(observed.journal);
          return observed.pending && keptJournal ? withRemovals(keptJournal, stored.part) : stored;
        })
        .catch((error: unknown) => {
          console.error('Minima: the journal could not be read for the shelf', error);
          return null;
        }),
    ]);
    const journal = read ?? keptJournal ?? readJournal(emptyJournal());
    const reads = ports.remoteShelf();
    const found = reads ? await readFound(reads, journal.requests) : NOTHING_FOUND;
    const current = found ?? keptFound;
    if (mine === newest) {
      // A journal that was never read is not kept: a later pending read must not prefer it.
      keptJournal = read ?? keptJournal;
      keptFound = current;
    }
    return buildShelf({ local, journal: journal.part, ...current });
  };
}
