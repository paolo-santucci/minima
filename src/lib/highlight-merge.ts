// SPDX-License-Identifier: MPL-2.0
import type { Highlight } from './model';

/** Journal limits mirrored from sync/journal.ts validValue; measured as String.length (UTF-16 code units). */
export const HIGHLIGHT_LIMITS = { cfi: 8192, text: 200000, note: 200000 } as const;

/** A range measured on the live section document: characters of body text before its start, and before its end. start <= end. */
export interface TextSpan { start: number; end: number }

/** An existing highlight with its span in the selection's section. Highlights that cannot be resolved are not candidates. */
export interface MergeCandidate { highlight: Highlight; span: TextSpan }

export interface HighlightPlanInput {
  selection: TextSpan;
  /** Same section as the selection, pending change already applied (the visible set). */
  candidates: readonly MergeCandidate[];
  /** Highlight IDs with more than one current head (annotation-review conflictedHighlights, for this book). */
  conflicted: ReadonlySet<string>;
}

export type MergeRefusal = 'conflict' | 'note-too-long' | 'text-too-long' | 'range-too-long';

export type HighlightPlan =
  | { kind: 'create' }
  | { kind: 'contained'; target: Highlight }
  | { kind: 'merge';
      /** Every merged highlight, in document order (span.start, then span.end, then id). */
      members: readonly Highlight[];
      /** Earliest Date.parse(createdAt); NaN sorts last; tie: lowest id. */
      survivorId: string;
      /** Non-blank member notes, document order, joined with a blank line. */
      note: string;
      /** The chapter of the range that starts first; null when the selection starts first. */
      chapter: string | null;
    }
  | { kind: 'refused'; reason: 'conflict' | 'note-too-long' };

const NOTE_SEPARATOR = '\n\n';

const byDocumentOrder = (a: MergeCandidate, b: MergeCandidate): number =>
  a.span.start - b.span.start || a.span.end - b.span.end ||
  (a.highlight.id < b.highlight.id ? -1 : a.highlight.id > b.highlight.id ? 1 : 0);

/** A missing or unparseable date must lose every comparison, so it maps to +Infinity. */
const timeOf = (highlight: Highlight): number => {
  const time = Date.parse(highlight.createdAt);
  return Number.isNaN(time) ? Number.POSITIVE_INFINITY : time;
};

function pickSurvivor(members: readonly Highlight[]): Highlight {
  return members.reduce((best, next) => {
    // Compared, not subtracted: Infinity - Infinity is NaN. Two unparseable dates tie on the id.
    if (timeOf(next) !== timeOf(best)) return timeOf(next) < timeOf(best) ? next : best;
    return next.id < best.id ? next : best;
  });
}

/**
 * Members of the closure: starting from the selection, every candidate whose span overlaps or
 * touches (a.start <= b.end && b.start <= a.end) the growing union, until none is left.
 * Sorting by start makes this a single sweep of connected components, O(n log n) (NFR-02).
 */
function closureOf(selection: TextSpan, candidates: readonly MergeCandidate[]): MergeCandidate[] {
  const sorted = [...candidates].sort(byDocumentOrder);
  let group: MergeCandidate[] = [];
  let groupEnd = Number.NEGATIVE_INFINITY;
  let selectionJoined = false;
  let selectionPending = true;
  // The selection takes its place in the sweep like any other interval.
  const visit = (span: TextSpan, candidate: MergeCandidate | null): void => {
    if (span.start > groupEnd) {
      if (selectionJoined) return;
      group = [];
    }
    groupEnd = Math.max(groupEnd, span.end);
    if (candidate) group.push(candidate);
    else selectionJoined = true;
  };
  for (const candidate of sorted) {
    if (selectionPending && selection.start <= candidate.span.start) {
      selectionPending = false;
      visit(selection, null);
    }
    if (selectionJoined && candidate.span.start > groupEnd) break;
    visit(candidate.span, candidate);
  }
  if (selectionPending) visit(selection, null);
  return selectionJoined ? group : [];
}

/**
 * Decides what a highlight action on a selection does. Pure and total: no input throws.
 * The conflict check runs before the note cap, so a conflicted member always reports 'conflict'.
 * A selection inside a single highlight is 'contained' and is never refused: nothing is merged.
 */
export function planHighlight(input: HighlightPlanInput): HighlightPlan {
  const { selection, candidates, conflicted } = input;
  const closure = closureOf(selection, candidates);
  if (closure.length === 0) return { kind: 'create' };
  const only = closure.length === 1 ? closure[0] : null;
  if (only && only.span.start <= selection.start && selection.end <= only.span.end) {
    return { kind: 'contained', target: only.highlight };
  }
  const members = closure.map(c => c.highlight);
  if (members.some(m => conflicted.has(m.id))) return { kind: 'refused', reason: 'conflict' };
  const note = members.map(m => m.note).filter(n => n.trim() !== '').join(NOTE_SEPARATOR);
  if (note.length > HIGHLIGHT_LIMITS.note) return { kind: 'refused', reason: 'note-too-long' };
  const first = closure[0];
  return {
    kind: 'merge', members, survivorId: pickSurvivor(members).id, note,
    chapter: first.span.start < selection.start ? first.highlight.chapter : null,
  };
}

/** The union as the engine measured it. */
export interface UnionRange { cfi: string; text: string; offset: number }

export type MergeResult =
  | { kind: 'merged'; before: readonly Highlight[]; after: Highlight }
  | { kind: 'refused'; reason: 'text-too-long' | 'range-too-long' };

/**
 * Builds the survivor: id, createdAt and section from survivorId's member; cfi, text and offset from
 * union; note and chapter from the plan. A value equal to its cap passes; one over is refused
 * ('text-too-long' is reported before 'range-too-long') and nothing is ever truncated.
 */
export function finishMerge(plan: Extract<HighlightPlan, { kind: 'merge' }>, union: UnionRange, selectionChapter: string): MergeResult {
  if (union.text.length > HIGHLIGHT_LIMITS.text) return { kind: 'refused', reason: 'text-too-long' };
  if (union.cfi.length > HIGHLIGHT_LIMITS.cfi) return { kind: 'refused', reason: 'range-too-long' };
  const survivor = plan.members.find(m => m.id === plan.survivorId) ?? plan.members[0];
  return {
    kind: 'merged',
    before: plan.members,
    after: {
      id: survivor.id, createdAt: survivor.createdAt, section: survivor.section,
      cfi: union.cfi, text: union.text, offset: union.offset,
      note: plan.note, chapter: plan.chapter ?? selectionChapter,
    },
  };
}
