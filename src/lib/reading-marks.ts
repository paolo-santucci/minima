// SPDX-License-Identifier: MPL-2.0
/**
 * Turns local reading summaries and the merged journal into a mark per book. Pure: marks are
 * derived on read and never written back, so another device's progress cannot move the
 * position or pace stored here.
 */
import { heads, type Journal, type Operation } from './sync/journal';

export type ReadingMark =
  | { kind: 'none' }
  | { kind: 'progress'; fraction: number }   // 0 < fraction <= 1
  | { kind: 'finished' };
/** This device's stored reading of a book; `positioned` means it has a reading position here. */
export interface LocalReading {
  bookId: string; positioned: boolean; fraction: number | null; highlights: number;
  /** Highlights with a note; absent on the native side, whose journal has every highlight. */
  notes?: number;
}
/** How many highlights a book has, and how many of them carry a note. */
export interface AnnotationCount { readonly highlights: number; readonly notes: number }
/** `heads` are the operation ids of the current `finished` heads, tombstones included. */
export interface FinishedView { finished: boolean; heads: readonly string[] }
export interface JournalMarks {
  finished: ReadonlyMap<string, FinishedView>;
  /** Fraction of the newest `readAt` progress head per book; null when that head has none. */
  latestFraction: ReadonlyMap<string, number | null>;
  /** Live highlights per book; a book without any has no entry. */
  annotations: ReadonlyMap<string, AnnotationCount>;
}
/** `finishedBasis` is what an "unfinished" action supersedes: the heads this mark was read from. */
export interface BookMarks extends AnnotationCount { mark: ReadingMark; finishedBasis: readonly string[] }

/** Clamp to 0..1 and round to three decimals; undefined when not finite. */
export function storedFraction(raw: number | undefined): number | undefined {
  if (raw === undefined || !Number.isFinite(raw)) return undefined;
  return Math.round(Math.min(1, Math.max(0, raw)) * 1000) / 1000;
}

/** Whole percent for the accessible name, limited to 1..99. */
export function spokenPercent(fraction: number): number {
  return Math.min(99, Math.max(1, Math.round(fraction * 100)));
}

/** Any non-null head wins, so a concurrent "unfinished" never hides a "finished". */
function finishedView(current: readonly Operation[]): FinishedView {
  return { finished: current.some(op => op.value !== null), heads: current.map(op => op.id).sort() };
}

export function finishedOf(journal: Journal, bookId: string): FinishedView {
  return finishedView(heads(journal).get(bookId + '/finished') ?? []);
}

export function journalMarks(journal: Journal): JournalMarks {
  const finished = new Map<string, FinishedView>();
  const newest = new Map<string, { readAt: number; id: string; fraction: number | null }>();
  const annotations = new Map<string, AnnotationCount>();
  for (const current of heads(journal).values()) {
    // Heads are grouped by entity key, so one group holds one kind of one book.
    const [first] = current;
    if (first.kind === 'finished') finished.set(first.bookId, finishedView(current));
    // Competing versions of one highlight are one highlight.
    const live = current.flatMap(op => op.kind === 'highlight' && op.value !== null ? [op.value] : []);
    if (live.length > 0) {
      const { highlights, notes } = annotations.get(first.bookId) ?? { highlights: 0, notes: 0 };
      annotations.set(first.bookId, { highlights: highlights + 1, notes: notes + (live.some(({ note }) => note.trim() !== '') ? 1 : 0) });
    }
    for (const op of current) {
      if (op.value === null || op.kind !== 'progress') continue;
      const readAt = Date.parse(op.value.readAt);
      const best = newest.get(op.bookId);
      // Equal instants fall back to the operation id, so every device picks the same head.
      if (!best || readAt > best.readAt || (readAt === best.readAt && op.id > best.id))
        newest.set(op.bookId, { readAt, id: op.id, fraction: op.value.fraction ?? null });
    }
  }
  const latestFraction = new Map([...newest].map(([bookId, head]) => [bookId, head.fraction]));
  return { finished, latestFraction, annotations };
}

function markOf(reading: LocalReading | undefined, finished: boolean, remoteFraction: number | null): ReadingMark {
  if (finished) return { kind: 'finished' };
  const fraction = reading?.positioned ? reading.fraction : remoteFraction;
  return fraction !== null && fraction > 0 ? { kind: 'progress', fraction } : { kind: 'none' };
}

/** One entry per book known locally or to the journal. */
export function deriveBookMarks(local: readonly LocalReading[], remote: JournalMarks): Map<string, BookMarks> {
  const readings = new Map(local.map(reading => [reading.bookId, reading]));
  const bookIds = new Set([
    ...readings.keys(), ...remote.finished.keys(), ...remote.latestFraction.keys(), ...remote.annotations.keys(),
  ]);
  return new Map([...bookIds].map(bookId => {
    const reading = readings.get(bookId);
    const finished = remote.finished.get(bookId);
    // Every highlight reaches the journal; the preview has none, so its own states count.
    const { highlights, notes } = remote.annotations.get(bookId)
      ?? { highlights: reading?.highlights ?? 0, notes: reading?.notes ?? 0 };
    return [bookId, {
      mark: markOf(reading, finished?.finished ?? false, remote.latestFraction.get(bookId) ?? null),
      highlights, notes,
      finishedBasis: finished?.heads ?? [],
    }];
  }));
}
