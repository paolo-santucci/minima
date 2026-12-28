/* SPDX-License-Identifier: MPL-2.0 */
/**
 * The form that edits a book's metadata (LIB-021): what each field shows for a book, and what the
 * typed text changes. Pure; the authors follow Calibre's notation, one field with the names split
 * by `&`, and `&&` for an ampersand inside a name.
 */
import { declaredDate } from './library-entry';
import type { LibraryEntry } from './model';

/** The text of each field, as shown and typed. */
export interface MetadataFields { title: string; authors: string; year: string; series: string; number: string }
export type MetadataField = keyof MetadataFields;

/** Only what the reader changed: an absent key keeps its value and null clears it. */
export interface MetadataChanges {
  title?: string;
  authors?: string[];
  published?: string | null;
  series?: string | null;
  seriesIndex?: number | null;
}

export type MetadataProblem = 'title-missing' | 'too-long' | 'not-a-year' | 'not-a-number';
export type MetadataEdit =
  | { kind: 'changes'; changes: MetadataChanges }
  | { kind: 'invalid'; problems: Partial<Record<MetadataField, MetadataProblem>> };

/** What a sheet needs of a book; the grid's entry has it all. */
export type EditableBook = Pick<LibraryEntry, 'title' | 'author' | 'authors' | 'published' | 'series' | 'seriesIndex'>;

// The bounds of the native columns and of the journal, in UTF-8 bytes.
const MAX_TITLE = 4096;
const MAX_NAME = 1024;
const MAX_AUTHORS = 32;
const MAX_NUMBER = 1e6;
const YEAR = /^\d{4}$/;
const NUMBER = /^\d+(?:[.,]\d+)?$/;

const oneLine = (text: string): string => text.trim().replace(/\s+/g, ' ');
const fits = (text: string, limit: number): boolean => new TextEncoder().encode(text).length <= limit;

export function formatAuthors(names: readonly string[]): string {
  return names.map(name => name.replaceAll('&', '&&')).join(' & ');
}

export function parseAuthors(text: string): string[] {
  // A pair is read before a single one, so it can never split.
  const parts = text.match(/(?:&&|[^&])+/g) ?? [];
  return parts.map(part => oneLine(part.replaceAll('&&', '&'))).filter(Boolean);
}

/** `decimalSeparator` is the interface language's; both are accepted when typed. */
export function fieldsOf(book: EditableBook, decimalSeparator: string): MetadataFields {
  const names = book.authors?.map(author => author.name) ?? (book.author.trim() ? [book.author] : []);
  return {
    title: book.title,
    authors: formatAuthors(names),
    year: declaredDate(book.published)?.slice(0, 4) ?? '',
    series: book.series ?? '',
    number: book.seriesIndex === null ? '' : String(book.seriesIndex).replace('.', decimalSeparator),
  };
}

/** Compares the typed fields with the ones first shown, so an untouched field is never rewritten. */
export function editOf(shown: MetadataFields, typed: MetadataFields): MetadataEdit {
  const changes: MetadataChanges = {};
  const problems: Partial<Record<MetadataField, MetadataProblem>> = {};
  const changed = (field: MetadataField): boolean => oneLine(typed[field]) !== oneLine(shown[field]);

  if (changed('title')) {
    changes.title = oneLine(typed.title);
    if (!changes.title) problems.title = 'title-missing';
    else if (!fits(changes.title, MAX_TITLE)) problems.title = 'too-long';
  }
  if (changed('authors')) {
    changes.authors = parseAuthors(typed.authors);
    if (changes.authors.length > MAX_AUTHORS || !changes.authors.every(name => fits(name, MAX_NAME))
      || !fits(changes.authors.join(', '), MAX_TITLE)) problems.authors = 'too-long';
  }
  if (changed('year')) {
    const year = typed.year.trim();
    changes.published = year || null;
    if (year && !YEAR.test(year)) problems.year = 'not-a-year';
  }
  const series = oneLine(typed.series);
  if (changed('series')) {
    changes.series = series || null;
    if (!fits(series, MAX_NAME)) problems.series = 'too-long';
  }
  // A number counts only inside a series: without one the store drops it too.
  if (series && changed('number')) {
    const number = typed.number.trim();
    changes.seriesIndex = number ? Number(number.replace(',', '.')) : null;
    if (number && (!NUMBER.test(number) || Number(changes.seriesIndex) > MAX_NUMBER)) problems.number = 'not-a-number';
  }
  return Object.keys(problems).length ? { kind: 'invalid', problems } : { kind: 'changes', changes };
}
