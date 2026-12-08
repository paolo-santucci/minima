/* SPDX-License-Identifier: MPL-2.0 */
import { describe, expect, it, vi } from 'vitest';
import { canonicalBoundaries, wordsToChapterEnd } from './chapter-index';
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
