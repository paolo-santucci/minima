// SPDX-License-Identifier: MPL-2.0
import { describe, expect, it } from 'vitest';
import { findPassage } from './passage-search';

describe('findPassage', () => {
  it('finds a passage inside one node', () => {
    expect(findPassage(['A quiet page.'], 'quiet', 0))
      .toEqual({ first: { node: 0, offset: 2 }, last: { node: 0, offset: 6 }, at: 2 });
  });

  it('finds a passage across nodes, whatever line breaks the selection reported', () => {
    expect(findPassage(['The end.', '\n  ', 'Another start'], 'end.\n\nAnother', 0))
      .toEqual({ first: { node: 0, offset: 4 }, last: { node: 2, offset: 6 }, at: 4 });
  });

  it('ignores case and soft hyphens', () => {
    expect(findPassage(['the quiet be\u00ADginning'], 'QUIET BEGINNING', 0)?.last).toEqual({ node: 0, offset: 19 });
  });

  it('keeps positions aligned after a letter whose lower case is longer', () => {
    expect(findPassage(['İstanbul is far'], 'far', 0)?.first).toEqual({ node: 0, offset: 12 });
  });

  it('takes the occurrence nearest to where the passage was', () => {
    const texts = ['He said no. ', 'She said no. ', 'They said no.'];
    expect(findPassage(texts, 'said no.', 0)?.first.node).toBe(0);
    expect(findPassage(texts, 'said no.', 17)?.first.node).toBe(1);
    expect(findPassage(texts, 'said no.', 900)?.first.node).toBe(2);
  });

  it.each([['a passage that is not there', 'loud'], ['a passage without text', ' \n']])('has no place for %s', (_name, passage) =>
    expect(findPassage(['A quiet page.'], passage, 0)).toBeNull());
});
