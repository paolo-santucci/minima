// SPDX-License-Identifier: MPL-2.0
/**
 * One highlight as a note of its own (spec OBS-014). Pure. The note is a snapshot:
 * nothing finds it again, so it has no managed block.
 */
import { renderTemplate } from './export-template';
import type { BookMetadata, Highlight } from './model';
import { bookValues, fileStem, localDate, type BookDetails } from './new-note';
import type { SettingsModel } from './settings';

export interface QuoteNote {
  /** File name without extension. */
  readonly stem: string;
  readonly content: string;
}

export function renderQuoteNote(
  book: BookMetadata, highlight: Highlight, settings: Pick<SettingsModel, 'quote.titleTemplate' | 'quote.template'>,
  details: BookDetails, now: Date,
): QuoteNote {
  const values = {
    ...bookValues(book, details, now),
    quote: highlight.text, note: highlight.note, chapter: highlight.chapter,
    highlight_id: highlight.id, created: localDate(new Date(highlight.createdAt)),
  };
  const content = withHighlightId(renderTemplate(settings['quote.template'], 'body', values), highlight.id);
  return { stem: fileStem(settings['quote.titleTemplate'], values, 'quote'), content: content.trimEnd() + '\n' };
}

/**
 * A note that declares `minima_id` without `minima_highlight` would pass for the book's own
 * note (OBS-015) and receive its highlights, so a template that drops the second one gets it back.
 */
function withHighlightId(note: string, id: string): string {
  const lines = note.split('\n');
  const end = lines[0].trimEnd() === '---' ? lines.findIndex((line, index) => index > 0 && line.trimEnd() === '---') : -1;
  const frontmatter = lines.slice(0, Math.max(end, 0));
  const identity = frontmatter.findIndex(line => line.startsWith('minima_id:'));
  if (identity < 0 || frontmatter.some(line => line.startsWith('minima_highlight:'))) return note;
  lines.splice(identity + 1, 0, `minima_highlight: "${id}"`);
  return lines.join('\n');
}
