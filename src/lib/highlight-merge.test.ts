// SPDX-License-Identifier: MPL-2.0
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import type { Highlight } from './model';
import { decodeJournal } from './sync/journal';
import {
  HIGHLIGHT_LIMITS, finishMerge, planHighlight,
  type HighlightPlan, type MergeCandidate, type TextSpan,
} from './highlight-merge';

const hl = (id: string, createdAt = '2026-12-08T00:00:00.000Z', note = ''): Highlight =>
  ({ id, cfi: `epubcfi(/6/2!/${id})`, section: 0, chapter: `ch-${id}`, offset: 0, text: `t-${id}`, note, createdAt });
const cand = (highlight: Highlight, start: number, end: number): MergeCandidate => ({ highlight, span: { start, end } });
const span = (start: number, end: number): TextSpan => ({ start, end });
const plan = (selection: TextSpan, candidates: MergeCandidate[], conflicted: string[] = []) =>
  planHighlight({ selection, candidates, conflicted: new Set(conflicted) });
type Merge = Extract<HighlightPlan, { kind: 'merge' }>;
const merged = (p: HighlightPlan): Merge => {
  if (p.kind !== 'merge') throw new Error(`expected merge, got ${p.kind}`);
  return p;
};
const ids = (p: HighlightPlan) => merged(p).members.map(m => m.id);

describe('planHighlight closure', () => {
  const a = hl('a'), b = hl('b'), c = hl('c'), d = hl('d');

  it('creates when nothing overlaps or touches', () => {
    expect(plan(span(10, 20), [cand(a, 0, 9), cand(b, 21, 30)])).toEqual({ kind: 'create' });
    expect(plan(span(10, 20), [])).toEqual({ kind: 'create' });
  });

  it.each([[0, 10], [20, 30], [0, 12]])('merges one candidate that touches or overlaps (%i..%i)', (s, e) => {
    expect(ids(plan(span(10, 20), [cand(a, s, e)]))).toEqual(['a']);
  });

  it('reports contained for a selection inside or equal to the only highlight', () => {
    expect(plan(span(5, 10), [cand(a, 0, 30)])).toEqual({ kind: 'contained', target: a });
    expect(plan(span(0, 30), [cand(a, 0, 30)])).toEqual({ kind: 'contained', target: a });
  });

  it('merges when a contained selection also touches a second highlight', () => {
    expect(ids(plan(span(5, 10), [cand(a, 0, 30), cand(b, 30, 40)]))).toEqual(['a', 'b']);
  });

  it('chains through touching highlights and leaves the gap one out', () => {
    const candidates = [cand(a, 0, 10), cand(b, 12, 20), cand(c, 20, 25), cand(d, 26, 30)];
    expect(ids(plan(span(10, 12), candidates))).toEqual(['a', 'b', 'c']);
    expect(ids(plan(span(10, 12), [...candidates].reverse()))).toEqual(['a', 'b', 'c']);
  });

  it('orders members by start, then end, then id', () => {
    const p = plan(span(0, 50), [cand(hl('z'), 5, 9), cand(hl('y'), 5, 8), cand(hl('x'), 5, 8), cand(hl('w'), 1, 2)]);
    expect(ids(p)).toEqual(['w', 'x', 'y', 'z']);
  });
});

describe('survivor', () => {
  const survivor = (...members: Highlight[]) => merged(plan(span(0, 100),
    members.map((m, i) => cand(m, i * 10, i * 10 + 5)))).survivorId;

  it('is the earliest in time, not in the document', () => {
    expect(survivor(hl('a', '2026-12-10T00:00:00Z'), hl('b', '2026-12-01T00:00:00Z'))).toBe('b');
  });
  it('breaks equal times by lowest id with plain code-unit order', () => {
    expect(survivor(hl('a'), hl('B'))).toBe('B');
  });
  it('treats a date-only value as UTC midnight', () => {
    expect(survivor(hl('b', '2026-12-08T00:00:00.000Z'), hl('a', '2026-12-08'))).toBe('a');
  });
  it('sorts an unparseable date last', () => {
    expect(survivor(hl('a', 'garbage'), hl('b', '2030-01-01T00:00:00Z'))).toBe('b');
    expect(survivor(hl('b', 'garbage'), hl('a', 'nope'))).toBe('a');
  });
});

describe('merged note and chapter', () => {
  it('joins non-blank notes in document order with a blank line', () => {
    const p = plan(span(0, 100), [cand(hl('a', undefined, 'A'), 0, 5), cand(hl('m', undefined, '  \n'), 10, 15), cand(hl('b', undefined, 'B'), 20, 25)]);
    expect(merged(p).note).toBe('A\n\nB');
  });
  it('is empty when no member has a note', () => {
    expect(merged(plan(span(0, 100), [cand(hl('a'), 0, 5), cand(hl('b', undefined, ' '), 10, 15)])).note).toBe('');
  });
  it('takes the chapter of the range that starts first', () => {
    expect(merged(plan(span(10, 20), [cand(hl('a'), 5, 12)])).chapter).toBe('ch-a');
    expect(merged(plan(span(10, 20), [cand(hl('a'), 15, 30)])).chapter).toBeNull();
    expect(merged(plan(span(10, 40), [cand(hl('a'), 10, 30)])).chapter).toBeNull();
  });
});

describe('refusals', () => {
  const big = (n: number) => 'x'.repeat(n);
  it('refuses a conflicted member, even when the note is also over the cap', () => {
    const candidates = [cand(hl('a', undefined, big(200001)), 0, 5), cand(hl('b'), 5, 9)];
    expect(plan(span(4, 6), candidates, ['b'])).toEqual({ kind: 'refused', reason: 'conflict' });
  });
  it('ignores a conflict outside the closure', () => {
    expect(ids(plan(span(4, 6), [cand(hl('a'), 0, 5), cand(hl('far'), 50, 60)], ['far']))).toEqual(['a']);
  });
  it('accepts a note of exactly the cap and refuses one over', () => {
    expect(merged(plan(span(0, 9), [cand(hl('a', undefined, big(200000)), 0, 5)])).note).toHaveLength(200000);
    expect(plan(span(0, 9), [cand(hl('a', undefined, big(200001)), 0, 5)])).toEqual({ kind: 'refused', reason: 'note-too-long' });
  });
  it('counts the separator when joined notes cross the cap', () => {
    const p = plan(span(0, 99), [cand(hl('a', undefined, big(100000)), 0, 5), cand(hl('b', undefined, big(100000)), 6, 9)]);
    expect(p).toEqual({ kind: 'refused', reason: 'note-too-long' });
  });
});

describe('finishMerge', () => {
  const base = merged(plan(span(3, 100), [cand(hl('a', '2026-12-02T00:00:00Z', 'A'), 1, 5), cand(hl('b', '2026-12-01T00:00:00Z', 'B'), 6, 9)]));
  const union = { cfi: 'epubcfi(/6/2!/u)', text: 'union', offset: 3 };

  it('builds the survivor from the members, the union and the plan', () => {
    const r = finishMerge(base, union, 'sel-ch');
    expect(r).toEqual({ kind: 'merged', before: base.members, after: {
      id: 'b', createdAt: '2026-12-01T00:00:00Z', section: 0, cfi: union.cfi, text: 'union', offset: 3,
      note: 'A\n\nB', chapter: 'ch-a' } });
  });
  it('uses the selection chapter when the selection starts first', () => {
    const r = finishMerge({ ...base, chapter: null }, union, 'sel-ch');
    expect(r.kind === 'merged' && r.after.chapter).toBe('sel-ch');
  });
  it('checks the text cap, then the range cap, truncating nothing', () => {
    expect(finishMerge(base, { ...union, text: 'x'.repeat(200000) }, 'c').kind).toBe('merged');
    expect(finishMerge(base, { ...union, text: 'x'.repeat(200001) }, 'c')).toEqual({ kind: 'refused', reason: 'text-too-long' });
    expect(finishMerge(base, { ...union, cfi: 'x'.repeat(8192) }, 'c').kind).toBe('merged');
    expect(finishMerge(base, { ...union, cfi: 'x'.repeat(8193) }, 'c')).toEqual({ kind: 'refused', reason: 'range-too-long' });
  });
  it('reports text-too-long when both caps are exceeded', () => {
    expect(finishMerge(base, { cfi: 'x'.repeat(8193), text: 'x'.repeat(200001), offset: 0 }, 'c'))
      .toEqual({ kind: 'refused', reason: 'text-too-long' });
  });
});

describe('properties and performance', () => {
  it('keeps every non-blank note verbatim and in document order (seeded, 250 merges)', () => {
    let seed = 20261224;
    const rnd = (n: number) => { seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0; return seed % n; };
    for (let run = 0; run < 250; run++) {
      const count = 2 + rnd(5);
      const candidates = Array.from({ length: count }, (_, i) => {
        const start = i * 10 + rnd(4);
        return cand(hl(`h${i}`, undefined, rnd(3) === 0 ? ' ' : `note-${i}-${rnd(1000)}`), start, start + 1 + rnd(8));
      });
      const shuffled = [...candidates].sort(() => rnd(3) - 1);
      const p = merged(planHighlight({ selection: span(0, count * 10 + 10), candidates: shuffled, conflicted: new Set() }));
      const expected = candidates.map(c => c.highlight.note).filter(n => n.trim() !== '');
      expect(p.members.map(m => m.id)).toEqual(candidates.map(c => c.highlight.id));
      expect(p.note).toBe(expected.join('\n\n'));
    }
  });
  it('plans 2000 candidates with a 300 long chain in 50 ms', () => {
    const candidates: MergeCandidate[] = [];
    for (let i = 0; i < 300; i++) candidates.push(cand(hl(`c${i}`), i * 10, i * 10 + 10));
    for (let i = 0; i < 1700; i++) candidates.push(cand(hl(`f${i}`), 10000 + i * 10, 10000 + i * 10 + 5));
    const t0 = performance.now();
    const p = plan(span(0, 5), candidates);
    expect(performance.now() - t0).toBeLessThanOrEqual(50);
    expect(merged(p).members).toHaveLength(300);
  });
});

describe('journal mirror and boundary', () => {
  const uuid = '11111111-1111-4111-8111-111111111111';
  const accepts = (over: Partial<Highlight>): boolean => {
    const value = { id: uuid, cfi: 'c', section: 0, chapter: 'ch', offset: 0, text: 't', note: '', createdAt: '2026-12-08', ...over };
    const operation = { id: uuid, parents: [], kind: 'highlight', bookId: 'a'.repeat(64), highlightId: uuid, value };
    try { decodeJournal(JSON.stringify({ version: 2, operations: [operation] })); return true; } catch { return false; }
  };
  it.each(['cfi', 'text', 'note'] as const)('%s limit matches journal validValue at limit and limit + 1', field => {
    const limit = HIGHLIGHT_LIMITS[field];
    expect(accepts({ [field]: 'x'.repeat(limit) })).toBe(true);
    expect(accepts({ [field]: 'x'.repeat(limit + 1) })).toBe(false);
  });
  it('imports only ./model', () => {
    const source = readFileSync(new URL('./highlight-merge.ts', import.meta.url), 'utf8');
    const specifiers = [...source.matchAll(/(?:from|import)\s+['"]([^'"]+)['"]/g)].map(m => m[1]);
    expect(specifiers).toEqual(['./model']);
  });
});
