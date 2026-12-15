/* SPDX-License-Identifier: MPL-2.0 */
import type { Highlight, ReadingState } from '../model';
import { emptyState } from '../model';
import { heads, mergeJournals, type Journal } from './journal';
import { sameHighlight, type DeferredReason, type RefusedReason } from './materialization-contract';

export interface HighlightProjection {
  state: ReadingState;
  /** Advance these versions only in the same transaction as the reader state. */
  observedUpdates: Record<string, string>;
  /** Conflicting journal heads or local values not matching the observed version. */
  deferred: string[];
}

/** Whole-publication blocking outcome shared by pure projection planners. */
export type BlockingOutcome =
  | { kind: 'deferred'; reason: DeferredReason }
  | { kind: 'refused'; reason: RefusedReason };

/** One intended remote highlight change with its resulting value. */
export interface PlannedHighlightChange {
  highlightId: string;
  operationId: string;
  value: Highlight | null;
}

/** One highlight entity considered by whole-publication planning. */
export interface HighlightPlanEntity {
  entityKey: string;
  highlightId: string;
  changed: boolean;
  block: BlockingOutcome | null;
}

/** All-or-nothing highlight projection plan for one publication. */
export interface HighlightProjectionPlan {
  /** Next reading state preserving local CFI and pace; original reference when blocked. */
  state: ReadingState | null;
  /** Intended highlight changes; always empty when blocked. */
  changes: PlannedHighlightChange[];
  /** Observed versions to commit with the state; always empty when blocked. */
  observedUpdates: Record<string, string>;
  /** Highlight entities with their planned status. */
  entities: HighlightPlanEntity[];
  /** Publication-level blocker when any entity blocks the unit, else null. */
  block: BlockingOutcome | null;
}

const BLOCK_PRIORITY: readonly DeferredReason[] = [
  'annotation-conflict',
  'local-divergence',
];

function pickBlock(blocks: readonly BlockingOutcome[]): BlockingOutcome {
  const deferred = blocks.filter(
    (block): block is { kind: 'deferred'; reason: DeferredReason } => block.kind === 'deferred',
  );
  for (const reason of BLOCK_PRIORITY) {
    const found = deferred.find(block => block.reason === reason);
    if (found) return found;
  }
  return blocks[0] ?? { kind: 'deferred', reason: 'local-divergence' };
}

function selectionMap(
  selection: readonly { highlightId: string; operationId: string }[] | undefined,
): Map<string, string> | null {
  if (selection === undefined) return null;
  const result = new Map<string, string>();
  for (const entry of selection) {
    if (result.has(entry.highlightId)) throw new Error('Invalid highlight selection');
    result.set(entry.highlightId, entry.operationId);
  }
  return result;
}

/** Plan every highlight of one publication as one all-or-nothing unit.
 * Ambiguous heads defer the whole publication with `annotation-conflict`;
 * divergent local rows, mismatched observed mappings and omitted changed heads
 * defer with `local-divergence`. An optional head selection must cover every
 * changed or unobserved highlight and match the stored sole head exactly.
 * Remote progress operations are never consulted. The returned state keeps the
 * local CFI, pace and unrelated highlights; no observed update survives a block.
 */
export function planHighlightProjection(
  journal: Journal,
  bookId: string,
  state: ReadingState | null,
  observed: Readonly<Record<string, string>>,
  highlightHeads?: readonly { highlightId: string; operationId: string }[],
): HighlightProjectionPlan {
  if (!/^[a-f0-9]{64}$/.test(bookId) || (state !== null && state.id !== bookId)) {
    throw new Error('Invalid publication identity');
  }
  const validated = mergeJournals(journal);
  const versions = heads(validated);
  const byId = new Map(validated.operations.map(op => [op.id, op]));
  const local = new Map<string, Highlight>();
  if (state !== null) {
    for (const highlight of state.highlights) {
      if (local.has(highlight.id)) throw new Error('Duplicate local highlight');
      local.set(highlight.id, highlight);
    }
  }
  const selected = selectionMap(highlightHeads);
  const seenSelected = new Set<string>();
  const keys = [...versions.keys()]
    .filter(key => key.startsWith(bookId + '/highlight/'))
    .sort();
  const entities: HighlightPlanEntity[] = [];
  const changes: PlannedHighlightChange[] = [];
  const observedUpdates: Record<string, string> = {};

  for (const key of keys) {
    const candidates = versions.get(key) ?? [];
    const first = candidates[0];
    if (!first || first.kind !== 'highlight' || first.bookId !== bookId) {
      throw new Error('Invalid highlight head');
    }
    const highlightId = first.highlightId;
    if (selected?.has(highlightId)) seenSelected.add(highlightId);
    if (candidates.length !== 1) {
      entities.push({
        entityKey: key,
        highlightId,
        changed: false,
        block: { kind: 'deferred', reason: 'annotation-conflict' },
      });
      continue;
    }
    const next = first;
    const previousId = observed[key];
    let previousValue: Highlight | null = null;
    if (previousId !== undefined) {
      const previous = byId.get(previousId);
      if (
        !previous ||
        previous.kind !== 'highlight' ||
        previous.bookId !== bookId ||
        previous.highlightId !== highlightId
      ) {
        entities.push({
          entityKey: key,
          highlightId,
          changed: false,
          block: { kind: 'deferred', reason: 'local-divergence' },
        });
        continue;
      }
      previousValue = previous.value;
    }
    const current = local.get(highlightId) ?? null;
    if (!sameHighlight(current, previousValue)) {
      entities.push({
        entityKey: key,
        highlightId,
        changed: false,
        block: { kind: 'deferred', reason: 'local-divergence' },
      });
      continue;
    }
    const selectedHead = selected?.get(highlightId);
    if (selectedHead !== undefined && selectedHead !== next.id) {
      entities.push({
        entityKey: key,
        highlightId,
        changed: false,
        block: { kind: 'refused', reason: 'invalid-selection' },
      });
      continue;
    }
    const changed = previousId !== next.id;
    if (selected !== null && changed && selectedHead === undefined) {
      entities.push({
        entityKey: key,
        highlightId,
        changed: false,
        block: { kind: 'deferred', reason: 'local-divergence' },
      });
      continue;
    }
    if (changed) {
      changes.push({
        highlightId,
        operationId: next.id,
        value: next.value === null ? null : { ...next.value },
      });
      observedUpdates[key] = next.id;
      if (next.value === null) local.delete(highlightId);
      else local.set(highlightId, { ...next.value });
    }
    entities.push({ entityKey: key, highlightId, changed, block: null });
  }

  if (selected !== null) {
    for (const highlightId of selected.keys()) {
      if (seenSelected.has(highlightId)) continue;
      entities.push({
        entityKey: bookId + '/highlight/' + highlightId,
        highlightId,
        changed: false,
        block: { kind: 'refused', reason: 'invalid-selection' },
      });
    }
    entities.sort((left, right) => left.entityKey.localeCompare(right.entityKey));
  }

  const blocks = entities
    .map(entity => entity.block)
    .filter((block): block is BlockingOutcome => block !== null);
  if (blocks.length > 0) {
    const block = pickBlock(blocks);
    return {
      state,
      changes: [],
      observedUpdates: {},
      entities: entities.map(entity => ({ ...entity, changed: false, block })),
      block,
    };
  }

  if (changes.length === 0) {
    return { state, changes, observedUpdates, entities, block: null };
  }
  const base = state ?? emptyState(bookId);
  return {
    state: { ...base, highlights: [...local.values()] },
    changes,
    observedUpdates,
    entities,
    block: null,
  };
}

/** Project only unambiguous highlights for a live book.
 * A caller must atomically compare the original state, journal revision and
 * absence of pending edits before applying the state and observed updates.
 * This pure function never changes the journal or chooses a progress position.
 */
export function projectHighlights(journal: Journal, state: ReadingState,
  observed: Readonly<Record<string, string>>): HighlightProjection {
  const validated = mergeJournals(journal);
  const versions = heads(validated);
  const result: HighlightProjection = {state, observedUpdates:{}, deferred:[]};
  const bookKey = state.id + '/book';
  const bookHeads = versions.get(bookKey);
  if (!bookHeads || bookHeads.length !== 1 || bookHeads[0].value === null) {
    if (bookHeads) result.deferred.push(bookKey);
    return result;
  }
  const byId = new Map(validated.operations.map(op => [op.id, op]));
  const local = new Map(state.highlights.map(h => [h.id, h]));
  if (local.size !== state.highlights.length) throw new Error('Duplicate local highlight');
  for (const [key, candidates] of versions) {
    const next = candidates[0];
    if (next.kind !== 'highlight' || next.bookId !== state.id) continue;
    if (candidates.length !== 1) {
      result.deferred.push(key);
      continue;
    }
    const previousId = observed[key];
    const previous = previousId === undefined ? undefined : byId.get(previousId);
    if (previousId !== undefined && (!previous || previous.kind !== 'highlight' ||
        previous.bookId !== state.id || previous.highlightId !== next.highlightId)) {
      throw new Error('Invalid observed highlight version');
    }
    const current = local.get(next.highlightId) ?? null;
    const expected = previous?.kind === 'highlight' ? previous.value : null;
    if (!sameHighlight(current, expected)) {
      result.deferred.push(key);
      continue;
    }
    if (previousId === next.id) continue;
    if (next.value === null) local.delete(next.highlightId);
    else local.set(next.highlightId, {...next.value});
    result.observedUpdates[key] = next.id;
  }
  if (Object.keys(result.observedUpdates).length) {
    result.state = {...state, highlights:[...local.values()]};
  }
  return result;
}
