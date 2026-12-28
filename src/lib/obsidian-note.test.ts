/* SPDX-License-Identifier: MPL-2.0 */
import { describe, expect, it } from 'vitest';
import { draftNote, entryDetails } from './new-note';
import { mergeNote as merge } from './obsidian-note';
import { DEFAULT_SETTINGS } from './settings';
import type { BookMetadata, Highlight } from './model';
const book: BookMetadata = { id:'a'.repeat(64), title:'Book', author:'Author', filename:'book.epub' };
const h: Highlight = { id:'one', cfi:'epubcfi(/6/2)', section:0, chapter:'Chapter 1', offset:1, text:'Original quote', note:'My note', createdAt:'2026-01-01' };
const mergeNote = (of: BookMetadata, highlights: Highlight[], existing: string | null) =>
  merge(draftNote(of, highlights, DEFAULT_SETTINGS, entryDetails(of), new Date(2026, 0, 2)), existing);
async function created(highlights = [h]) {
  const result = await mergeNote(book, highlights, null);
  if (result.kind === 'conflict') throw new Error(result.reason);
  return result.content;
}
describe('managed Obsidian note', () => {
  it('creates a deterministic note and repeats without changes', async () => {
    const content = await created();
    expect(content).toContain('> Original quote');
    expect(content).toContain('My note');
    expect(await mergeNote(book,[h],content)).toEqual({kind:'unchanged',content});
  });
  it('writes the default highlight format as every version before templates did', async () => {
    const plain = { ...h, id: 'two', offset: 2, text: 'Two\n\nlines', note: '' };
    expect(await created([h, plain])).toContain([
      '## Chapter 1', '', '<!-- minima:one -->', '> Original quote', '', 'My note', '',
      '<!-- minima:two -->', '> Two', '> ', '> lines', '', '<!-- minima-end:v1 -->',
    ].join('\n'));
  });
  it('gives the highlights of an existing note the format of a changed template', async () => {
    const existing = (await created()) + '\nMy own note\n';
    const settings = { ...DEFAULT_SETTINGS, 'obsidian.highlightTemplate': '> [!quote] {{author}}, {{chapter}}\n> {{highlight}}\n> [Apri]({{minima_link}})\n{{#note}}\n> > [!note]\n> > {{note}}\n{{/note}}' };
    const result = await merge(draftNote(book, [h], settings, entryDetails(book), new Date(2026, 0, 2)), existing);
    if (result.kind !== 'updated') throw new Error(result.kind);
    expect(result.content).toContain('<!-- minima:one -->\n> [!quote] Author, Chapter 1\n> Original quote\n> [Apri](minima://highlight/' + book.id + '/one)\n> > [!note]\n> > My note\n\n<!-- minima-end:v1 -->');
    expect(result.content.endsWith('\nMy own note\n')).toBe(true);
  });
  it('preserves arbitrary manual content and frontmatter outside the block', async () => {
    const original = (await created()).replace('type: book','type: book\ntags: [reading]').replace('# Book\n','# My title\nPersonal introduction\n');
    const existing = original + '\n## My thoughts\n[[Other book]]\n';
    const result = await mergeNote(book,[{...h,note:'Updated from Minima'}, {...h,id:'two',offset:2,text:'Second quote'}],existing);
    expect(result.kind).toBe('updated');
    if (result.kind === 'conflict') throw new Error(result.reason);
    expect(result.content).toContain('tags: [reading]');
    expect(result.content).toContain('Personal introduction');
    expect(result.content.endsWith('\n## My thoughts\n[[Other book]]\n')).toBe(true);
    expect(result.content.match(/<!-- minima:one -->/g)).toHaveLength(1);
    expect(result.content).toContain('Updated from Minima');
    expect(result.content).toContain('Second quote');
  });
  it('removes deleted highlights only from an unmodified managed section', async () => {
    const existing = (await created()) + '\nMy own note\n';
    const result = await mergeNote(book,[],existing);
    expect(result.kind).toBe('updated');
    if (result.kind === 'conflict') throw new Error(result.reason);
    expect(result.content).not.toContain('Original quote');
    expect(result.content).toContain('My own note');
    expect(await mergeNote(book,[],result.content)).toEqual({kind:'unchanged',content:result.content});
  });
  it('refuses manual managed edits, legacy snapshots, wrong books and duplicate markers', async () => {
    const content = await created();
    for (const note of [content.replace('Original quote','Edited quote'), '# Legacy note', content+content, content.replace(book.id+':','b'.repeat(64)+':')])
      expect((await mergeNote(book,[h],note)).kind).toBe('conflict');
  });
  it('preserves CRLF files and different line endings outside the block', async () => {
    const content = (await created()).replace(/\n/g,'\r\n')+'Outside\n';
    expect(await mergeNote(book,[h],content)).toEqual({kind:'unchanged',content});
  });
  it('reports a stable code next to the unchanged conflict reason', async () => {
    const content = await created();
    const invalidMarkers = 'Missing, duplicate or invalid minima markers. Existing note was not changed.';
    const cases: [string, string, string][] = [
      [content.replace('Original quote', 'Edited quote'), 'managed-region-edited', 'The managed highlights were edited. Move manual changes outside the minima markers before updating.'],
      [content.replace(book.id + ':', 'b'.repeat(64) + ':'), 'foreign-publication', 'Note belongs to another book or has invalid minima markers.'],
      [content + content, 'invalid-markers', invalidMarkers],
      [content.replace('<!-- minima-end:v1 -->', ''), 'invalid-markers', invalidMarkers],
      ['# Legacy note', 'invalid-markers', invalidMarkers],
    ];
    for (const [note, code, reason] of cases) expect(await mergeNote(book, [h], note)).toEqual({ kind: 'conflict', code, reason });
  });
  it('keeps text outside the region byte-identical across repeated merges, then becomes a no-op', async () => {
    const withCount = (count: number) => Array.from({ length: count }, (_, index) => ({ ...h, id: 'h' + index, offset: index, text: 'Quote ' + index }));
    for (const eol of ['\n', '\r\n']) {
      const outside = ['---', 'tags: [x]', '---', 'Above', ''].join(eol);
      const below = [eol, '## Below', 'tail without newline'].join(eol);
      const region = (await created()).replace(/^[\s\S]*?(?=<!-- minima-begin)/, '').replace(/\n/g, eol).replace(/\r?\n$/, '');
      let note = outside + region + below;
      for (const count of [1, 2, 3]) {
        const next = await mergeNote(book, withCount(count), note);
        if (next.kind === 'conflict') throw new Error(next.reason);
        expect(next.kind).toBe('updated');
        expect(next.content.startsWith(outside)).toBe(true);
        expect(next.content.endsWith(below)).toBe(true);
        note = next.content;
      }
      expect((await mergeNote(book, withCount(3), note)).kind).toBe('unchanged');
    }
  });
});
