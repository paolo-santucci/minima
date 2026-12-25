// SPDX-License-Identifier: MPL-2.0
import { describe, expect, it, vi } from 'vitest';
import { chapterOpenings, shorten } from './chapter-openings';

describe('chapter openings', () => {
  it('cuts at a word near one line and drops hanging punctuation', () => {
    expect(shorten('It is a truth universally acknowledged, that a single man')).toBe('It is a truth universally acknowledged…');
    expect(shorten('A short line.')).toBe('A short line.');
    expect(shorten('x'.repeat(60))).toBe('x'.repeat(40) + '…');
  });

  it('leaves out a chapter that cannot be resolved or read, and keeps going', async () => {
    const createDocument = vi.fn(async (): Promise<Document> => { throw new Error('damaged'); });
    const openings = await chapterOpenings({
      toc: [{ label: 'One', href: 'one' }, { label: 'Two', href: 'two', subitems: [{ label: 'Three', href: 'three' }] }],
      sections: [{ createDocument }, { createDocument }],
      resolveHref: href => {
        if (href === 'one') throw new Error('bad href');
        return { index: href === 'two' ? 0 : 1, anchor: () => 0 };
      },
    });
    expect(openings.size).toBe(0);
    expect(createDocument).toHaveBeenCalledTimes(2);
  });
});
