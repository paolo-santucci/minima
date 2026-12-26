/* SPDX-License-Identifier: MPL-2.0 */
import { describe, expect, it } from 'vitest';
import type { Highlight } from './model';
import { changedMarks, withReceived } from './received-highlights';

const mark = (id: string, note = ''): Highlight =>
  ({ id, cfi: 'epubcfi(/6/2!/' + id + ')', section: 0, chapter: 'One', offset: 0, text: id, note, createdAt: '2026-12-26' });

describe('withReceived', () => {
  it('adds, updates and removes what the other device changed', () => {
    const received = { before: [mark('a'), mark('b')], after: [mark('a', 'new'), mark('c')] };
    expect(withReceived([mark('a'), mark('b')], received)).toEqual([mark('a', 'new'), mark('c')]);
  });
  it('keeps what the reader changed meanwhile', () => {
    const received = { before: [mark('a'), mark('b'), mark('c')], after: [mark('a', 'theirs'), mark('b'), mark('d')] };
    // `a` was edited here, `b` removed here, `c` edited here and removed there, `mine` is new.
    expect(withReceived([mark('a', 'mine'), mark('c', 'mine'), mark('mine')], received))
      .toEqual([mark('a', 'mine'), mark('c', 'mine'), mark('mine'), mark('d')]);
  });
  it('changes nothing when applied twice', () => {
    const received = { before: [mark('a')], after: [mark('a', 'new'), mark('b')] };
    const once = withReceived([mark('a')], received);
    expect(withReceived(once, received)).toEqual(once);
  });
});

describe('changedMarks', () => {
  it('names only the marks that differ', () => {
    expect(changedMarks([mark('a'), mark('b'), mark('c')], [mark('a'), mark('b', 'n'), mark('d')]))
      .toEqual({ gone: [mark('b'), mark('c')], arrived: [mark('b', 'n'), mark('d')] });
  });
});
