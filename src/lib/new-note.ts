// SPDX-License-Identifier: MPL-2.0
/**
 * A new book note (spec OBS-001, OBS-002, OBS-010): the placeholder values of one
 * book, the file name and the content. Pure; the destinations decide where the
 * note goes and `obsidian-note.ts` owns the managed highlights block.
 */
import { renderTemplate, type TemplateValues } from './export-template';
import { highlightLink } from './highlight-link';
import { declaredDate } from './library-entry';
import type { BookMetadata, CatalogAuthor, Highlight, LibraryEntry } from './model';
import { sanitizeFileName } from './safe-path';
import type { SettingsModel } from './settings';

/** The catalog facts of one book beyond its identity, as the native `read_book_details` answers them. */
export interface BookDetails {
  readonly subtitle: string | null;
  readonly authors: readonly CatalogAuthor[] | null;
  /** `YYYY`, `YYYY-MM` or `YYYY-MM-DD`, as stored. */
  readonly published: string | null;
  readonly publisher: string | null;
  readonly language: string | null;
  readonly series: string | null;
  readonly seriesIndex: number | null;
  readonly isbn10: string | null;
  readonly isbn13: string | null;
  readonly subjects: readonly string[];
  readonly pages: number | null;
}

/** The details a library row already carries: all the browser preview knows. */
export function entryDetails(entry: Partial<LibraryEntry>): BookDetails {
  return {
    subtitle: null, authors: entry.authors ?? null, published: entry.published ?? null, publisher: null,
    language: entry.language ?? null, series: entry.series ?? null, seriesIndex: entry.seriesIndex ?? null,
    isbn10: null, isbn13: null, subjects: [], pages: null,
  };
}

/** Everything an export needs to update a book's note or to create it. */
export interface NoteDraft {
  readonly book: BookMetadata;
  readonly highlights: readonly Highlight[];
  /** File name of a new note, without extension. */
  readonly stem: string;
  readonly template: string;
  /** How each highlight is written, in a new note and in an existing one. */
  readonly highlightTemplate: string;
  readonly values: TemplateValues;
}

type NoteSettings = Pick<SettingsModel, 'obsidian.noteTitleTemplate' | 'obsidian.noteTemplate' | 'obsidian.highlightTemplate'>;

export function draftNote(
  book: BookMetadata, highlights: readonly Highlight[], settings: NoteSettings, details: BookDetails, now: Date,
): NoteDraft {
  const values = bookValues(book, details, now);
  return {
    book, highlights, values,
    stem: fileStem(settings['obsidian.noteTitleTemplate'], values, 'book'),
    template: settings['obsidian.noteTemplate'],
    highlightTemplate: settings['obsidian.highlightTemplate'],
  };
}

/** The values every template kind shares (spec §4.2); a value the EPUB does not declare is empty. */
export function bookValues(book: BookMetadata, details: BookDetails, now: Date): TemplateValues {
  const authors = details.authors?.length ? details.authors.map(author => author.name) : book.author ? [book.author] : [];
  const published = declaredDate(details.published) ?? '';
  return {
    title: book.title,
    subtitle: details.subtitle ?? '',
    authors,
    author: authors.join(', '),
    author_sort: details.authors?.[0]?.sort ?? book.author,
    year: published === '' ? '' : String(Number(published.slice(0, 4))),
    published,
    publisher: details.publisher ?? '',
    language: details.language ?? '',
    pages: details.pages === null ? '' : String(details.pages),
    genres: [...details.subjects],
    series: details.series ?? '',
    number: details.seriesIndex === null ? '' : String(details.seriesIndex),
    isbn: details.isbn10 ?? '',
    isbn13: details.isbn13 ?? '',
    minima_id: book.id,
    export_date: localDate(now),
    cover: '',
  };
}

/** The values of one highlight that every template with highlights shares. */
export function highlightValues(bookId: string, { id, note, chapter, createdAt }: Highlight): TemplateValues {
  return { note, chapter, highlight_id: id, created: localDate(new Date(createdAt)), minima_link: highlightLink({ bookId, highlightId: id }) };
}

/** `YYYY-MM-DD` on this device's calendar. */
export function localDate(date: Date): string {
  const two = (value: number) => String(value).padStart(2, '0');
  return `${String(date.getFullYear()).padStart(4, '0')}-${two(date.getMonth() + 1)}-${two(date.getDate())}`;
}

/**
 * The file name a title template gives. A separator left hanging by an empty value
 * is dropped, so a book without an author is `Emma`, not `Emma -`. `fallback` names
 * a file whose template gives nothing.
 */
export function fileStem(template: string, values: TemplateValues, fallback: string): string {
  const rendered = renderTemplate(template, 'title', values).replace(/^[-–—]\s+|\s+[-–—]$/g, '');
  return sanitizeFileName(rendered) || fallback;
}

/** The content of a new note around its managed highlights `block`. */
export function renderNewNote({ template, values, book }: NoteDraft, block: string): string {
  const note = withIdentity(renderTemplate(template, 'body', { ...values, highlights: block }), book.id);
  return note.endsWith('\n') ? note : note + '\n';
}

/**
 * Guarantees `minima_id` in the frontmatter: the next export finds the note by it
 * (OBS-015), so a template that lacks it, or that writes another value, is corrected.
 */
function withIdentity(note: string, id: string): string {
  const identity = `minima_id: "${id}"`;
  const lines = note.split('\n');
  const end = lines[0].trimEnd() === '---' ? lines.findIndex((line, index) => index > 0 && line.trimEnd() === '---') : -1;
  if (end < 0) return ['---', identity, '---', '', note].join('\n');
  const declared = lines.findIndex((line, index) => index < end && line.startsWith('minima_id:'));
  if (declared < 0) lines.splice(end, 0, identity);
  else lines[declared] = identity;
  return lines.join('\n');
}
