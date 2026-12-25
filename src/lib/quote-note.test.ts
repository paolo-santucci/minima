// SPDX-License-Identifier: MPL-2.0
import { describe, expect, it } from 'vitest';
import type { BookMetadata, Highlight } from './model';
import { entryDetails } from './new-note';
import { renderQuoteNote } from './quote-note';
import { DEFAULT_SETTINGS } from './settings';

const book: BookMetadata = { id: 'a'.repeat(64), title: 'Emma', author: 'Jane Austen', filename: 'x.epub' };
const highlight: Highlight = {
  id: 'h-1', cfi: 'epubcfi(/6/2)', section: 0, offset: 0, chapter: 'Volume "I"', text: 'Seldom, very seldom', note: 'Truth',
  createdAt: new Date(2026, 0, 2, 12).toISOString(),
};
const render = (template = DEFAULT_SETTINGS['quote.template'], title = DEFAULT_SETTINGS['quote.titleTemplate'], of = highlight) =>
  renderQuoteNote(book, of, { 'quote.template': template, 'quote.titleTemplate': title }, entryDetails(book), new Date(2026, 5, 1));

describe('a quote note', () => {
  it('fills the default templates, dated by the highlight', () => {
    expect(render()).toEqual({
      stem: 'Emma - 2026-01-02',
      content: ['---', 'title: "Emma"', 'author: "Jane Austen"', 'chapter: "Volume \\"I\\""', `minima_id: "${book.id}"`,
        'minima_highlight: "h-1"', 'type: quote', '---', '', 'Seldom, very seldom', '', '— Jane Austen, *Emma*', '', 'Truth', ''].join('\n'),
    });
  });
  it('ends after the attribution when there is no note', () => {
    expect(render(undefined, undefined, { ...highlight, note: '' }).content.endsWith('— Jane Austen, *Emma*\n')).toBe(true);
  });
  it('is never mistaken for the note of its book', () => {
    expect(render('---\nminima_id: "{{minima_id}}"\n---\n{{quote}}').content)
      .toBe(`---\nminima_id: "${book.id}"\nminima_highlight: "h-1"\n---\nSeldom, very seldom\n`);
  });
  it('leaves a template without the identity as it is', () => {
    expect(render('> {{quote}}').content).toBe('> Seldom, very seldom\n');
  });
  it('falls back to a fixed name', () => {
    expect(render(undefined, '{{subtitle}}').stem).toBe('quote');
  });
});
