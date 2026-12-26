/* SPDX-License-Identifier: MPL-2.0 */
import { describe, expect, it, vi } from 'vitest';
import { ChapterIndex, canonicalBoundaries, wordsToChapterEnd } from './chapter-index';
const point = { section: 1, word: 20, remaining: 80 };
describe('semantic chapter boundaries', () => {
  it('ends a chapter at an anchor within the current section', async () => {
    const count = vi.fn(async () => 100);
    expect(await wordsToChapterEnd(point, [{section:1,word:0},{section:1,word:50}], 4, count)).toBe(30);
    expect(count).not.toHaveBeenCalled();
  });
  it('includes intervening sections and the prefix of the next one', async () => {
    const count = vi.fn(async () => 100);
    expect(await wordsToChapterEnd(point, [{section:0,word:0},{section:3,word:40}], 4, count)).toBe(220);
    expect(count).toHaveBeenCalledExactlyOnceWith(2);
  });
  it('excludes non-linear sections and extends the final chapter to the end', async () => {
    expect(await wordsToChapterEnd(point, [{section:1,word:0}], 4, async () => 100, i => i !== 2)).toBe(180);
  });
  it('uses the section estimate if no known chapter contains the position', async () => {
    expect(await wordsToChapterEnd(point, [], 4, async () => 100)).toBe(80);
    expect(await wordsToChapterEnd(point, [{section:2,word:0}], 4, async () => 100)).toBe(80);
  });
  it('orders, deduplicates and discards invalid targets', () => {
    expect(canonicalBoundaries([{section:2,word:0},{section:0,word:20},{section:0,word:20},{section:-1,word:0}]))
      .toEqual([{section:0,word:20},{section:2,word:0}]);
  });
});

/** A section document of `words` words: just what the word count reads. */
const sectionOf = (words: number) => {
  const text = { nodeType: 3, nodeValue: 'word '.repeat(words), childNodes: [] };
  return { createDocument: async () => ({ body: { nodeType: 1, localName: 'body', childNodes: [text] }, querySelector: () => null }) as unknown as Document };
};
describe('chapters of the contents', () => {
  it('ends a chapter nested in a linked part at the next nested chapter, not at the next part', async () => {
    const hrefs = ['part1', 'one', 'two', 'part2', 'three'];
    const index = new ChapterIndex({
      toc: [
        { label: 'Part 1', href: 'part1', subitems: [{ label: '1', href: 'one' }, { label: '2', href: 'two' }] },
        { label: 'Part 2', href: 'part2', subitems: [{ label: '3', href: 'three' }] },
      ],
      sections: [2, 100, 5000, 2, 100].map(sectionOf),
      resolveHref: href => ({ index: hrefs.indexOf(href), anchor: () => 0 }),
    });
    expect(await index.remaining({ section: 1, word: 60, remaining: 40 })).toBe(40);
    expect(await index.remaining({ section: 2, word: 0, remaining: 5000 })).toBe(5000);
  });
});
