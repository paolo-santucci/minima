/* SPDX-License-Identifier: MPL-2.0 */
/**
 * Pure removed-books list and restore planning (spec §5.1.4).
 *
 * The removed list combines retained native removed rows from the already-loaded
 * catalog with journal-only tombstone identities from the already-loaded journal
 * snapshot. Restore planning validates the displayed row facts and returns one
 * guarded native request plan or a closed outcome; it performs no read, provider
 * request or mutation.
 */
import type { BookMetadata } from '../model';
import { strings } from '../strings';
import {
  catalogReasonMessage,
  type CatalogAvailabilityEntry,
} from './catalog-availability';
import { bookMetadataOf, heads, type Journal, type Operation } from './journal';
import {
  MAX_HEAD_SET,
  sameBookMetadata,
  type DeferredReason,
  type Expected,
  type RefusedReason,
} from './materialization-contract';

/** One current book identity whose exact current book heads are all tombstones. */
export interface JournalRemovedBook {
  bookId: string;
  /** Exact current tombstone heads in deterministic order. */
  heads: string[];
  /** Unique nearest causal live ancestor metadata, or null when absent or conflicting. */
  metadata: BookMetadata | null;
}

/** One row listed in Settings → Synchronization, among the books in the cloud. */
export interface RemovedBookRow {
  bookId: string;
  /** Metadata title (non-empty), then filename, then the catalog `Removed` label. */
  title: string;
  /** Metadata author, or an empty string when absent. */
  author: string;
  source: 'native' | 'journal';
  /** Exact current book heads from the loaded snapshot. */
  heads: string[];
  metadata: BookMetadata | null;
}

/** Guarded restore request facts bound to the displayed row and revision. */
export interface RestoreMutationPlan {
  bookId: string;
  revision: number;
  expected: Expected;
  reviewedHeads: string[];
  exactHeads: string[];
}

/** Closed restore planning result. */
export type RestoreDecision =
  | { kind: 'restore'; plan: RestoreMutationPlan }
  | { kind: 'unchanged' }
  | { kind: 'deferred'; reason: DeferredReason; message: string }
  | { kind: 'refused'; reason: RefusedReason; message: string };

const UUID = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/;

function compareText(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}

/**
 * Nearest causal live `book` ancestors of the current tombstone head set,
 * mirroring the native restore ancestry search. Returns null when no live
 * ancestor exists or the nearest candidates disagree on the four metadata fields.
 */
function nearestCausalLiveAncestorMetadata(
  tombstones: readonly Operation[],
  byId: ReadonlyMap<string, Operation>,
  bookId: string,
): BookMetadata | null {
  const distances = new Map<string, number>();
  const queue: string[] = [];
  for (const tombstone of tombstones) {
    for (const parent of tombstone.parents) {
      if (!distances.has(parent)) {
        distances.set(parent, 1);
        queue.push(parent);
      }
    }
  }
  let nearest: number | null = null;
  const candidates: BookMetadata[] = [];
  for (let index = 0; index < queue.length; index += 1) {
    const id = queue[index] as string;
    const distance = distances.get(id) as number;
    if (nearest !== null && distance > nearest) continue;
    const operation = byId.get(id);
    if (!operation) throw new Error('Missing or unrelated sync parent');
    if (operation.kind !== 'book' || operation.bookId !== bookId) continue;
    if (operation.value !== null) {
      const metadata = bookMetadataOf(bookId, operation.value);
      if (nearest === null) {
        nearest = distance;
        candidates.push(metadata);
      } else if (distance < nearest) {
        nearest = distance;
        candidates.length = 0;
        candidates.push(metadata);
      } else if (distance === nearest) {
        candidates.push(metadata);
      }
      continue;
    }
    if (nearest !== null && distance >= nearest) continue;
    for (const parent of operation.parents) {
      if (!distances.has(parent)) {
        distances.set(parent, distance + 1);
        queue.push(parent);
      }
    }
  }
  const first = candidates[0];
  if (!first) return null;
  return candidates.every(candidate => sameBookMetadata(candidate, first)) ? first : null;
}

/**
 * Derive journal-only tombstones from the loaded journal snapshot. Only book
 * entities whose exact current heads are all tombstones are returned; live,
 * conflicting (including live-plus-tombstone) and non-book heads are ignored.
 * Head identifiers are ordered deterministically.
 */
export function journalRemovedBooks(journal: Journal): ReadonlyMap<string, JournalRemovedBook> {
  const byId = new Map(journal.operations.map(operation => [operation.id, operation]));
  const groups = [...heads(journal)].sort(([left], [right]) => compareText(left, right));
  const removed = new Map<string, JournalRemovedBook>();
  const suffix = '/book';
  for (const [key, candidates] of groups) {
    if (!key.endsWith(suffix)) continue;
    const bookId = key.slice(0, -suffix.length);
    if (bookId === '' || candidates.length === 0) continue;
    if (!candidates.every(
      operation => operation.kind === 'book' && operation.bookId === bookId && operation.value === null,
    )) {
      continue;
    }
    removed.set(bookId, {
      bookId,
      heads: candidates.map(operation => operation.id).sort(compareText),
      metadata: nearestCausalLiveAncestorMetadata(candidates, byId, bookId),
    });
  }
  return removed;
}

function removedRow(
  bookId: string,
  source: RemovedBookRow['source'],
  metadata: BookMetadata | null,
  heads: readonly string[],
): RemovedBookRow {
  const title = metadata !== null && metadata.title.trim() !== ''
    ? metadata.title
    : metadata !== null && metadata.filename.trim() !== ''
      ? metadata.filename
      : strings.removedLabel;
  return {
    bookId,
    title,
    author: metadata !== null && metadata.author.trim() !== '' ? metadata.author : '',
    source,
    heads: [...heads],
    metadata,
  };
}

const collator = new Intl.Collator(undefined, { sensitivity: 'base' });

/**
 * Union retained native removed entries with journal-only tombstones. The loaded
 * catalog is optional (null before it arrives); a native row wins a duplicate
 * identity. Rows sort by title collation, then bookId.
 */
export function buildRemovedBooks(input: {
  entries: readonly CatalogAvailabilityEntry[] | null;
  journalRemoved: ReadonlyMap<string, JournalRemovedBook>;
}): RemovedBookRow[] {
  const rows = new Map<string, RemovedBookRow>();
  const nativeRows = new Set<string>();
  if (input.entries !== null) {
    for (const entry of input.entries) {
      if (entry.local === 'native') nativeRows.add(entry.bookId);
      if (entry.removed !== true || rows.has(entry.bookId)) continue;
      nativeRows.add(entry.bookId);
      rows.set(entry.bookId, removedRow(
        entry.bookId,
        'native',
        entry.localMetadata,
        entry.versions.map(version => version.operationId),
      ));
    }
  }
  for (const [bookId, removed] of input.journalRemoved) {
    if (rows.has(bookId) || nativeRows.has(bookId)) continue;
    rows.set(bookId, removedRow(bookId, 'journal', removed.metadata, removed.heads));
  }
  return [...rows.values()].sort(
    (left, right) => collator.compare(left.title, right.title) ||
      compareText(left.bookId, right.bookId),
  );
}

function refused(reason: RefusedReason): RestoreDecision {
  return { kind: 'refused', reason, message: catalogReasonMessage(reason) };
}

/**
 * Validate one displayed removed-book row against the caller's expected rows.
 * Native rows require `removed: true` and matching metadata; journal-only rows
 * require the null-expected journal shape. Pending capture defers before any
 * planning; empty, duplicate, non-UUID or over-cap heads refuse closed.
 */
export function planRestore(
  row: RemovedBookRow,
  input: { revision: number; expected: Expected; pendingCapture: boolean },
): RestoreDecision {
  if (input.pendingCapture) {
    return {
      kind: 'deferred',
      reason: 'pending-capture',
      message: catalogReasonMessage('pending-capture'),
    };
  }
  if (row.heads.length === 0) return refused('invalid-selection');
  if (row.heads.length > MAX_HEAD_SET) return refused('journal-limit');
  const seen = new Set<string>();
  for (const head of row.heads) {
    if (!UUID.test(head) || seen.has(head)) return refused('invalid-selection');
    seen.add(head);
  }
  if (row.source === 'native') {
    if (!input.expected.removed || !sameBookMetadata(input.expected.metadata, row.metadata)) {
      return refused('stale-review');
    }
  } else if (row.source === 'journal') {
    if (
      input.expected.removed ||
      input.expected.metadata !== null ||
      input.expected.state !== null ||
      input.expected.content !== null
    ) {
      return refused('stale-review');
    }
  } else {
    return refused('unavailable');
  }
  if (row.metadata === null) return refused('unavailable');
  const reviewedHeads = [...row.heads];
  return {
    kind: 'restore',
    plan: {
      bookId: row.bookId,
      revision: input.revision,
      expected: input.expected,
      reviewedHeads,
      exactHeads: [...reviewedHeads],
    },
  };
}
