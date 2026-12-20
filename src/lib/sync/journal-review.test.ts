/* SPDX-License-Identifier: MPL-2.0 */
import { describe, expect, it, vi } from 'vitest';
import { emptyState } from '../model';
import { appendChange, emptyJournal, type BookValue, type Journal } from './journal';
import { journalReview, type JournalReviewPorts } from './journal-review';
import type { CatalogItem } from './materialization-contract';

const id = 'a'.repeat(64);
const HEAD = '00000000-0000-4000-8000-000000000001';
const OTHER = '00000000-0000-4000-8000-000000000002';
const value: BookValue = { title: 'Book', author: 'Author', filename: 'book.epub' };
const metadata = { id, title: 'Book', author: 'Author', filename: 'book.epub' };
const flow = { generation: () => 1, isCurrent: () => true };

const live = appendChange(emptyJournal(), { kind: 'book', bookId: id, value }, HEAD, []);

interface Options {
  journal?: Journal;
  item?: Partial<CatalogItem>;
  pending?: boolean;
  catalogPending?: boolean;
  catalogRevision?: number;
}

function ports(options: Options = {}): JournalReviewPorts {
  const item = options.item && {
    metadata, content: { kind: 'absent', generation: 2 }, removed: false,
    recoverability: { kind: 'missing' }, ...options.item,
  } as CatalogItem;
  return {
    journal: {
      loadObserved: async () => ({
        revision: 7, journal: options.journal ?? live, observed: {}, pending: options.pending ?? false,
      }),
    },
    catalog: {
      listMaterializationCatalog: async () => ({
        revision: options.catalogRevision ?? 7,
        pendingCapture: options.catalogPending ?? false,
        items: item ? [item] : [],
      }),
    },
    state: { getV2: async () => undefined },
    flow,
  };
}

const review = (options?: Options) => journalReview(ports(options))(id);

describe('journal review', () => {
  it('answers unknown for a book the journal has never seen', async () => {
    expect(await review({ journal: emptyJournal() })).toEqual({ kind: 'unknown' });
  });

  it('answers known with its head and a download bound to the revision', async () => {
    expect(await review()).toMatchObject({
      kind: 'known',
      value: { title: 'Book' },
      heads: [HEAD],
      install: {
        selection: { bookId: id, revision: 7, operationId: HEAD, kind: 'download' },
        expected: { metadata: null, state: null, content: null, removed: false },
        flow,
      },
    });
  });

  it('plans a redownload over the retained row and its reading state', async () => {
    const p = ports({ item: {} });
    const state = emptyState(id);
    p.state.getV2 = vi.fn(async () => state);
    expect(await journalReview(p)(id)).toMatchObject({
      install: {
        selection: { kind: 'redownload' },
        expected: { metadata, state, content: { kind: 'absent', generation: 2 }, removed: false },
      },
    });
  });

  it('asks for no install when the bytes are already on this device', async () => {
    const item = { content: { kind: 'present', generation: 1, byteLength: 10 } } as const;
    expect(await review({ item })).toMatchObject({ kind: 'known', install: null });
  });

  it('answers removed for a tombstoned book', async () => {
    const journal = appendChange(live, { kind: 'book', bookId: id, value: null }, OTHER, [HEAD]);
    expect(await review({ journal })).toEqual({ kind: 'removed' });
  });

  it('answers removed for a row removed on this device', async () => {
    expect(await review({ item: { removed: true } })).toEqual({ kind: 'removed' });
  });

  it.each([
    ['two live versions', { ...value, title: 'Other' }],
    ['a deletion against a live version', null],
  ])('answers conflicted for %s', async (_name, other) => {
    const journal = appendChange(live, { kind: 'book', bookId: id, value: other }, OTHER, []);
    expect(await review({ journal })).toEqual({ kind: 'conflicted' });
  });

  it.each([{ pending: true }, { catalogPending: true }])('answers capture-pending for %o', async (options) => {
    expect(await review(options)).toEqual({ kind: 'capture-pending' });
  });

  it('rejects rows and journal read at different revisions', async () => {
    await expect(review({ catalogRevision: 8 })).rejects.toMatchObject({ code: 'journal-contention' });
  });
});
