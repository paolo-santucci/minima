/* SPDX-License-Identifier: MPL-2.0 */
import { describe, expect, it } from 'vitest';
import { validateEntries } from './epub-validation';
import { highlightBody } from './export';
import { wordCount } from './chapter-time';
import type { Highlight } from './model';

const entries = [{filename:'mimetype', uncompressedSize:20}, {filename:'META-INF/container.xml', uncompressedSize:100}];
describe('EPUB preflight', () => {
  it('accepts a basic EPUB archive structure', () => expect(() => validateEntries(entries)).not.toThrow());
  it('rejects DRM, traversal, duplicates and oversized data', () => {
    for (const filename of ['META-INF/encryption.xml','META-INF/rights.xml','META-INF/license.lcpl','../escape','mimetype'])
      expect(() => validateEntries([...entries,{filename,uncompressedSize:20}])).toThrow();
    expect(() => validateEntries([...entries,{filename:'big',uncompressedSize:100_000_000}])).toThrow();
  });
});
describe('Markdown', () => {
  const h: Highlight = { id:'one', cfi:'epubcfi(/6/2)', section:0, chapter:'Chapter 1', offset:1, text:'line 1\nline 2', note:'My note', createdAt:'2026-01-01' };
  it('is deterministic and sorts highlights in reading order', () => {
    const later = { ...h, id:'two', section:1, chapter:'Chapter 2', text:'Later' };
    const result = highlightBody([later,h], h => [h.text, h.note]);
    expect(result).toBe(highlightBody([h,later], h => [h.text, h.note]));
    expect(result).toContain('<!-- minima:one -->\nline 1\nline 2\nMy note\n\n');
    expect(result.indexOf('Chapter 1')).toBeLessThan(result.indexOf('Chapter 2'));
    expect(result).toContain('My note');
  });
});
describe('reading time', () => { it('counts words', () => expect(wordCount(' one   two\nthree ')).toBe(3)); });
