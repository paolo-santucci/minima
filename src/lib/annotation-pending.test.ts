// SPDX-License-Identifier: MPL-2.0
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  committedHighlights,
  heldIds,
  shownHighlights,
  type PendingAnnotationChange,
} from './annotation-pending';
import type { Highlight } from './model';

const hl = (id: string, text = id): Highlight => ({
  id,
  cfi: `cfi-${id}`,
  section: 0,
  chapter: 'One',
  offset: 0,
  text,
  note: '',
  createdAt: '2026-01-01T00:00:00.000Z',
});

const freeze = (list: Highlight[]): Highlight[] => {
  list.forEach(Object.freeze);
  return Object.freeze(list) as Highlight[];
};

const ids = (list: readonly Highlight[]) => list.map((h) => h.id);

describe('shownHighlights', () => {
  it('returns an equal new array without a pending change', () => {
    const list = freeze([hl('a'), hl('b')]);
    const shown = shownHighlights(list, null);
    expect(shown).toEqual(list);
    expect(shown).not.toBe(list);
  });

  it('removes the removed highlight', () => {
    const list = freeze([hl('a'), hl('b'), hl('c')]);
    expect(ids(shownHighlights(list, { kind: 'removal', removed: hl('b') }))).toEqual(['a', 'c']);
  });

  it('leaves the list unchanged when the removed id is absent', () => {
    const list = freeze([hl('a'), hl('c')]);
    const shown = shownHighlights(list, { kind: 'removal', removed: hl('b') });
    expect(shown).toEqual(list);
  });

  it('replaces the survivor in place and drops the other merged members', () => {
    const list = freeze([hl('a'), hl('x'), hl('b'), hl('c')]);
    const after = hl('a', 'merged');
    const shown = shownHighlights(list, { kind: 'merge', before: [hl('a'), hl('b'), hl('c')], after });
    expect(shown).toEqual([after, hl('x')]);
  });

  it('keeps the survivor position when it is not the first member', () => {
    const list = freeze([hl('a'), hl('x'), hl('b')]);
    const after = hl('b', 'merged');
    const shown = shownHighlights(list, { kind: 'merge', before: [hl('a'), hl('b')], after });
    expect(shown).toEqual([hl('x'), after]);
  });

  it('ignores a before id that is not in the list and never duplicates the survivor', () => {
    const list = freeze([hl('a'), hl('b')]);
    const after = hl('a', 'merged');
    const shown = shownHighlights(list, { kind: 'merge', before: [hl('a'), hl('ghost'), hl('b')], after });
    expect(shown).toEqual([after]);
    expect(ids(shown).filter((id) => id === 'a')).toHaveLength(1);
  });

  it('does not mutate its inputs', () => {
    const list = freeze([hl('a'), hl('b')]);
    const pending: PendingAnnotationChange = Object.freeze({
      kind: 'merge',
      before: Object.freeze([hl('a'), hl('b')]),
      after: hl('a', 'merged'),
    });
    expect(() => shownHighlights(list, pending)).not.toThrow();
    expect(ids(list)).toEqual(['a', 'b']);
    expect(list[0].text).toBe('a');
  });

  it('applying no commit leaves the original list as it was', () => {
    const list = freeze([hl('a'), hl('b')]);
    shownHighlights(list, { kind: 'removal', removed: hl('a') });
    expect(ids(list)).toEqual(['a', 'b']);
  });
});

describe('committedHighlights', () => {
  const list = freeze([hl('a'), hl('x'), hl('b')]);
  const cases: [string, PendingAnnotationChange | null][] = [
    ['null', null],
    ['removal', { kind: 'removal', removed: hl('x') }],
    ['merge', { kind: 'merge', before: [hl('a'), hl('b')], after: hl('a', 'merged') }],
  ];
  it.each(cases)('equals shownHighlights for %s', (_name, pending) => {
    expect(committedHighlights(list, pending)).toEqual(shownHighlights(list, pending));
  });
});

describe('heldIds', () => {
  it('is empty without a pending change', () => {
    expect(heldIds(null).size).toBe(0);
  });

  it('holds the removed id', () => {
    expect([...heldIds({ kind: 'removal', removed: hl('b') })]).toEqual(['b']);
  });

  it('holds every before id of a merge', () => {
    const held = heldIds({ kind: 'merge', before: [hl('a'), hl('b'), hl('c')], after: hl('a', 'm') });
    expect([...held].sort()).toEqual(['a', 'b', 'c']);
  });
});

describe('module boundary', () => {
  it('imports only ./model', () => {
    const source = readFileSync(new URL('./annotation-pending.ts', import.meta.url), 'utf8');
    const specifiers = [...source.matchAll(/^\s*(?:import|export)\b[^;]*?from\s+['"]([^'"]+)['"]/gms)].map((m) => m[1]);
    expect(specifiers).toEqual(['./model']);
  });
});
