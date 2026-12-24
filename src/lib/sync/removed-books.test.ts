/* SPDX-License-Identifier: MPL-2.0 */
import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { emptyState, type BookMetadata } from '../model';
import { strings } from '../strings';
import type { CatalogAvailabilityEntry } from './catalog-availability';
import type { Expected, RefusedReason, DeferredReason } from './materialization-contract';
import type { Journal, Operation } from './journal';
import {
  buildRemovedBooks,
  journalRemovedBooks,
  planRestore,
  type JournalRemovedBook,
  type RemovedBookRow,
} from './removed-books';

const ID_A = 'a'.repeat(64);
const ID_B = 'b'.repeat(64);
const ID_C = 'c'.repeat(64);
const ID_D = 'd'.repeat(64);
const ID_E = 'e'.repeat(64);
const ID_F = 'f'.repeat(64);

const head = (n: number): string =>
  `00000000-0000-4000-8000-${n.toString(16).padStart(12, '0')}`;
const HEAD_1 = head(1);
const HEAD_2 = head(2);
const HEAD_3 = head(3);
const HEAD_4 = head(4);
const HEAD_5 = head(5);
const HEAD_6 = head(6);
const HEAD_7 = head(7);

function metadata(
  id: string,
  title = 'Title',
  author = 'Author',
  filename = 'book.epub',
): BookMetadata {
  return { id, title, author, filename };
}

function liveBook(
  id: string,
  bookId: string,
  parents: string[] = [],
  title = 'Title',
  author = 'Author',
): Operation {
  return { id, parents, kind: 'book', bookId, value: { title, author, filename: 'book.epub' } };
}

function tombstone(id: string, bookId: string, parents: string[] = []): Operation {
  return { id, parents, kind: 'book', bookId, value: null };
}

function nonBookHeads(bookId: string, n: number): Operation[] {
  return [
    {
      id: head(n), parents: [], kind: 'highlight', bookId, highlightId: head(n + 1), value: null,
    },
    {
      id: head(n + 2), parents: [], kind: 'progress', bookId, deviceId: head(n + 3),
      value: { cfi: null, wordsPerMinute: 200, readAt: '2026-01-01T00:00:00Z' },
    },
    {
      id: head(n + 4), parents: [], kind: 'finished', bookId,
      value: { finishedAt: '2026-01-01T00:00:00Z' },
    },
  ];
}

describe('journalRemovedBooks', () => {
  it('derives only current book tombstone heads with deterministic order and unique ancestor metadata', () => {
    const operations: Operation[] = [
      liveBook(HEAD_1, ID_A, [], 'Ancestor', 'Writer'),
      tombstone(HEAD_5, ID_A, [HEAD_1]),
      liveBook(HEAD_2, ID_B, [], 'Live', 'Writer'),
      tombstone(HEAD_6, ID_C, []),
      liveBook(HEAD_3, ID_D, [], 'Same', 'Writer'),
      liveBook(HEAD_4, ID_D, [], 'Same', 'Writer'),
      tombstone(HEAD_7, ID_D, [HEAD_3, HEAD_4]),
      ...nonBookHeads(ID_A, 20),
    ];
    const derived = journalRemovedBooks({ version: 2, operations });
    expect([...derived.keys()]).toEqual([ID_A, ID_C, ID_D]);
    expect(derived.get(ID_A)).toEqual({
      bookId: ID_A,
      heads: [HEAD_5],
      metadata: metadata(ID_A, 'Ancestor', 'Writer', 'book.epub'),
    });
    expect(derived.get(ID_C)).toEqual({ bookId: ID_C, heads: [HEAD_6], metadata: null });
    expect(derived.get(ID_D)).toEqual({
      bookId: ID_D,
      heads: [HEAD_7],
      metadata: metadata(ID_D, 'Same', 'Writer', 'book.epub'),
    });
    expect(derived.has(ID_B)).toBe(false);
  });

  it('returns sorted concurrent tombstone heads and null metadata for conflicting nearest ancestors', () => {
    const sameAncestor: Journal = {
      version: 2,
      operations: [
        liveBook(HEAD_1, ID_A, [], 'Ancestor', 'Writer'),
        tombstone(HEAD_6, ID_A, [HEAD_1]),
        tombstone(HEAD_5, ID_A, [HEAD_1]),
        liveBook(HEAD_2, ID_B, [], 'First', 'Writer'),
        liveBook(HEAD_3, ID_B, [], 'Second', 'Writer'),
        tombstone(HEAD_7, ID_B, [HEAD_2, HEAD_3]),
      ],
    };
    const derived = journalRemovedBooks(sameAncestor);
    expect(derived.get(ID_A)?.heads).toEqual([HEAD_5, HEAD_6]);
    expect(derived.get(ID_A)?.metadata).toEqual(
      metadata(ID_A, 'Ancestor', 'Writer', 'book.epub'),
    );
    expect(derived.get(ID_B)?.heads).toEqual([HEAD_7]);
    expect(derived.get(ID_B)?.metadata).toBeNull();
  });

  it('ignores live, conflicting and non-book heads and never mutates the journal', () => {
    const operations: Operation[] = [
      liveBook(HEAD_1, ID_A),
      tombstone(HEAD_2, ID_A),
      ...nonBookHeads(ID_B, 10),
      liveBook(HEAD_6, ID_C),
      tombstone(HEAD_7, ID_C),
    ];
    const journal: Journal = { version: 2, operations };
    const snapshot = JSON.stringify(journal);
    const derived = journalRemovedBooks(journal);
    expect(derived.has(ID_A)).toBe(false);
    expect(derived.has(ID_B)).toBe(false);
    expect(derived.has(ID_C)).toBe(false);
    expect(derived.size).toBe(0);
    expect(JSON.stringify(journal)).toBe(snapshot);
  });

  it('returns an empty map for an empty journal', () => {
    expect(journalRemovedBooks({ version: 2, operations: [] }).size).toBe(0);
  });
});

function availabilityEntry(
  overrides: Partial<CatalogAvailabilityEntry> & { bookId: string },
): CatalogAvailabilityEntry {
  const base: CatalogAvailabilityEntry = {
    bookId: overrides.bookId,
    status: 'tombstone',
    versions: [{ operationId: HEAD_1, metadata: null }],
    observedOperation: null,
    local: 'native',
    localMetadata: metadata(overrides.bookId, 'Native'),
    content: { kind: 'present', generation: 1, byteLength: 10 },
    removed: true,
    recoverability: { kind: 'missing' },
    pendingCapture: false,
    canOpen: false,
    canRequestDownload: false,
    transfer: {
      kind: 'none',
      reason: 'removed',
      message: 'This book was removed from the library. Restore it in Settings.',
    },
  };
  return { ...base, ...overrides };
}

function journalRow(bookId: string, title: string, author = 'Author'): JournalRemovedBook {
  return {
    bookId,
    heads: [HEAD_4],
    metadata: metadata(bookId, title, author, 'journal.epub'),
  };
}

describe('buildRemovedBooks', () => {
  it('renders journal rows when entries are null with title fallback, author and ordering', () => {
    const journalRemoved = new Map<string, JournalRemovedBook>([
      [ID_C, { bookId: ID_C, heads: [HEAD_2], metadata: null }],
      [ID_A, journalRow(ID_A, 'Zulu')],
      [ID_B, {
        bookId: ID_B,
        heads: [HEAD_5, HEAD_6],
        metadata: metadata(ID_B, '', '', 'fallback.epub'),
      }],
    ]);
    const before = JSON.stringify([...journalRemoved]);
    const rows = buildRemovedBooks({ entries: null, journalRemoved });
    expect(rows).toEqual([
      {
        bookId: ID_B, title: 'fallback.epub', author: '', source: 'journal', heads: [HEAD_5, HEAD_6],
        metadata: metadata(ID_B, '', '', 'fallback.epub'),
      },
      {
        bookId: ID_C, title: strings.removedLabel, author: '', source: 'journal',
        heads: [HEAD_2], metadata: null,
      },
      {
        bookId: ID_A, title: 'Zulu', author: 'Author', source: 'journal', heads: [HEAD_4],
        metadata: metadata(ID_A, 'Zulu', 'Author', 'journal.epub'),
      },
    ]);
    expect(JSON.stringify([...journalRemoved])).toBe(before);
  });

  it('unions native removed entries with journal tombstones, native winning duplicates', () => {
    const entries: CatalogAvailabilityEntry[] = [
      availabilityEntry({
        bookId: ID_A,
        versions: [{ operationId: HEAD_1, metadata: null }],
        localMetadata: metadata(ID_A, 'Dune', 'Frank', 'dune.epub'),
      }),
      availabilityEntry({
        bookId: ID_B,
        removed: false,
        localMetadata: metadata(ID_B, 'Still here', 'Author', 'here.epub'),
      }),
      availabilityEntry({
        bookId: ID_D,
        versions: [{ operationId: HEAD_2, metadata: null }],
        localMetadata: metadata(ID_D, '', '', ''),
      }),
    ];
    const journalRemoved = new Map<string, JournalRemovedBook>([
      [ID_A, journalRow(ID_A, 'Journal Dune')],
      [ID_B, journalRow(ID_B, 'Still present')],
      [ID_C, journalRow(ID_C, 'Emma', 'Jane')],
      [ID_E, { bookId: ID_E, heads: [HEAD_7], metadata: null }],
      [ID_F, journalRow(ID_F, 'alpha')],
    ]);
    const snapshot = JSON.stringify({ entries, journal: [...journalRemoved] });
    const rows = buildRemovedBooks({ entries, journalRemoved });
    expect(rows.map(row => [row.title, row.source, row.bookId])).toEqual([
      ['alpha', 'journal', ID_F],
      ['Dune', 'native', ID_A],
      ['Emma', 'journal', ID_C],
      ['Removed', 'native', ID_D],
      [strings.removedLabel, 'journal', ID_E],
    ]);
    expect(rows.find(row => row.bookId === ID_A)).toEqual({
      bookId: ID_A, title: 'Dune', author: 'Frank', source: 'native', heads: [HEAD_1],
      metadata: metadata(ID_A, 'Dune', 'Frank', 'dune.epub'),
    });
    expect(rows.filter(row => row.bookId === ID_A)).toHaveLength(1);
    expect(rows.find(row => row.bookId === ID_B)).toBeUndefined();
    expect(rows.find(row => row.bookId === ID_D)).toEqual({
      bookId: ID_D, title: strings.removedLabel, author: '', source: 'native', heads: [HEAD_2],
      metadata: metadata(ID_D, '', '', ''),
    });
    expect(JSON.stringify({ entries, journal: [...journalRemoved] })).toBe(snapshot);
  });

  it('breaks equal title collation by bookId and renders empty results', () => {
    const journalRemoved = new Map<string, JournalRemovedBook>([
      [ID_F, journalRow(ID_F, 'Same')],
      [ID_E, journalRow(ID_E, 'Same')],
      [ID_D, journalRow(ID_D, 'alpha')],
      [ID_C, journalRow(ID_C, 'Zulu')],
    ]);
    const rows = buildRemovedBooks({ entries: [], journalRemoved });
    expect(rows.map(row => row.bookId)).toEqual([ID_D, ID_E, ID_F, ID_C]);
    expect(buildRemovedBooks({ entries: null, journalRemoved: new Map() })).toEqual([]);
    expect(buildRemovedBooks({ entries: [], journalRemoved: new Map() })).toEqual([]);
  });
});

function nativeRow(overrides: Partial<RemovedBookRow> = {}): RemovedBookRow {
  return {
    bookId: ID_A,
    title: 'Title',
    author: 'Author',
    source: 'native',
    heads: [HEAD_1],
    metadata: metadata(ID_A),
    ...overrides,
  };
}

function journalOnlyRow(overrides: Partial<RemovedBookRow> = {}): RemovedBookRow {
  return {
    bookId: ID_B,
    title: 'Journal',
    author: 'Author',
    source: 'journal',
    heads: [HEAD_1, HEAD_2],
    metadata: metadata(ID_B, 'Journal'),
    ...overrides,
  };
}

function nativeExpected(overrides: Partial<Expected> = {}): Expected {
  return {
    metadata: metadata(ID_A),
    state: emptyState(ID_A),
    content: { kind: 'present', generation: 1, byteLength: 10 },
    removed: true,
    ...overrides,
  };
}

function journalExpected(overrides: Partial<Expected> = {}): Expected {
  return { metadata: null, state: null, content: null, removed: false, ...overrides };
}

describe('planRestore', () => {
  it('plans a retained native row restore with exact reviewed heads and expected rows', () => {
    const row = nativeRow({ heads: [HEAD_2, HEAD_1] });
    const expected = nativeExpected();
    const decision = planRestore(row, { revision: 7, expected, pendingCapture: false });
    expect(decision).toEqual({
      kind: 'restore',
      plan: {
        bookId: ID_A,
        revision: 7,
        expected,
        reviewedHeads: [HEAD_2, HEAD_1],
        exactHeads: [HEAD_2, HEAD_1],
      },
    });
    if (decision.kind === 'restore') {
      expect(decision.plan.reviewedHeads).not.toBe(row.heads);
      expect(decision.plan.exactHeads).not.toBe(row.heads);
    }
    expect(row.heads).toEqual([HEAD_2, HEAD_1]);
  });

  it('plans a journal-only row restore with null expected rows', () => {
    const row = journalOnlyRow();
    const expected = journalExpected();
    expect(planRestore(row, { revision: 3, expected, pendingCapture: false })).toEqual({
      kind: 'restore',
      plan: {
        bookId: ID_B,
        revision: 3,
        expected,
        reviewedHeads: [HEAD_1, HEAD_2],
        exactHeads: [HEAD_1, HEAD_2],
      },
    });
  });

  it('refuses stale native and journal expected shapes with fixed copy', () => {
    const nativeMismatch = nativeExpected({ metadata: metadata(ID_A, 'Other') });
    const cases: Array<[RemovedBookRow, Expected, DeferredReason | RefusedReason, string]> = [
      [nativeRow(), nativeExpected({ metadata: null }), 'stale-review',
        'This review is out of date. Review again.'],
      [nativeRow(), nativeMismatch, 'stale-review',
        'This review is out of date. Review again.'],
      [nativeRow(), nativeExpected({ removed: false }), 'stale-review',
        'This review is out of date. Review again.'],
      [journalOnlyRow(), journalExpected({ metadata: metadata(ID_B) }), 'stale-review',
        'This review is out of date. Review again.'],
      [journalOnlyRow(), journalExpected({ state: emptyState(ID_B) }), 'stale-review',
        'This review is out of date. Review again.'],
      [journalOnlyRow(), journalExpected({
        content: { kind: 'present', generation: 1, byteLength: 1 },
      }), 'stale-review', 'This review is out of date. Review again.'],
      [journalOnlyRow(), journalExpected({ removed: true }), 'stale-review',
        'This review is out of date. Review again.'],
    ];
    for (const [row, expected, reason, message] of cases) {
      expect(planRestore(row, { revision: 7, expected, pendingCapture: false })).toEqual({
        kind: 'refused',
        reason,
        message,
      });
    }
  });

  it('defers pending capture before planning', () => {
    expect(planRestore(nativeRow(), {
      revision: 7, expected: nativeExpected(), pendingCapture: true,
    })).toEqual({
      kind: 'deferred',
      reason: 'pending-capture',
      message: 'Some changes are not synchronized yet. Synchronize, then try again.',
    });
    expect(planRestore(journalOnlyRow(), {
      revision: 7, expected: journalExpected(), pendingCapture: true,
    })).toEqual({
      kind: 'deferred',
      reason: 'pending-capture',
      message: 'Some changes are not synchronized yet. Synchronize, then try again.',
    });
  });

  it('refuses a journal-only row with no ancestor metadata as unavailable', () => {
    const row = journalOnlyRow({ metadata: null, title: strings.removedLabel, author: '' });
    expect(planRestore(row, { revision: 7, expected: journalExpected(), pendingCapture: false }))
      .toEqual({
        kind: 'refused',
        reason: 'unavailable',
        message: 'This action is unavailable.',
      });
  });

  it('enforces head boundaries 0, 1, 128 and 129 with unique UUID validation', () => {
    const rowAt = (heads: string[], source: RemovedBookRow['source'] = 'journal') =>
      source === 'native'
        ? nativeRow({ heads })
        : journalOnlyRow({ heads });
    const validOne = planRestore(rowAt([HEAD_1]), {
      revision: 1, expected: journalExpected(), pendingCapture: false,
    });
    expect(validOne.kind).toBe('restore');

    const heads128 = Array.from({ length: 128 }, (_, index) => head(index + 1));
    expect(planRestore(rowAt(heads128), {
      revision: 1, expected: journalExpected(), pendingCapture: false,
    })).toMatchObject({
      kind: 'restore',
      plan: { reviewedHeads: heads128, exactHeads: heads128 },
    });

    const heads129 = Array.from({ length: 129 }, (_, index) => head(index + 1));
    expect(planRestore(rowAt(heads129), {
      revision: 1, expected: journalExpected(), pendingCapture: false,
    })).toEqual({
      kind: 'refused',
      reason: 'journal-limit',
      message: 'Journal capacity reached. Nothing was changed.',
    });

    const invalidCases = [
      rowAt([]),
      rowAt([HEAD_1, HEAD_1]),
      rowAt(['not-a-uuid']),
      rowAt([HEAD_1, '']),
    ];
    for (const row of invalidCases) {
      expect(planRestore(row, {
        revision: 1, expected: journalExpected(), pendingCapture: false,
      })).toEqual({
        kind: 'refused',
        reason: 'invalid-selection',
        message: 'This selection is invalid. Review again.',
      });
    }
  });

  it('refuses stale native shapes and leaves all inputs unchanged without port calls', () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch');
    const row = nativeRow({ heads: [HEAD_2, HEAD_1] });
    const expected = nativeExpected();
    const input = { revision: 9, expected, pendingCapture: false };
    const before = JSON.stringify({ row, input });
    planRestore(row, input);
    planRestore(journalOnlyRow(), { revision: 9, expected: journalExpected(), pendingCapture: false });
    expect(JSON.stringify({ row, input })).toBe(before);
    expect(fetchSpy).not.toHaveBeenCalled();
    fetchSpy.mockRestore();
  });
});

describe('removed-books purity', () => {
  it('has no runtime platform, provider, SQLite, Svelte or Tauri imports', () => {
    const source = readFileSync(new URL('./removed-books.ts', import.meta.url), 'utf8');
    const withoutTypeImports = source.replace(
      /import\s+type\b[\s\S]*?from\s+['"][^'"]+['"];?/g,
      '',
    );
    const imports = [...withoutTypeImports.matchAll(
      /import\s+(?:[\s\S]*?\s+from\s+)?['"]([^'"]+)['"]/g,
    )].map(match => match[1]).filter((specifier): specifier is string => specifier !== undefined);
    expect(imports.length).toBeGreaterThan(0);
    for (const specifier of imports) {
      expect(specifier).not.toMatch(
        /^(?:svelte|@tauri-apps|@zip\.js|fflate|sqlite|node:|\.\.\/storage|\.\/native-|.*provider)/,
      );
    }
    expect(source).not.toMatch(/\bfetch\s*\(/);
  });
});
