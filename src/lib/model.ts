/* SPDX-License-Identifier: MPL-2.0 */
export interface BookMetadata {
  id: string;
  title: string;
  author: string;
  filename: string;
}
export interface CatalogAuthor {
  name: string;
  sort: string;
}
/** A listed book as the library reads it. Never passed where BookMetadata is
 * written or compared: pass `metadataOf(entry)` there. */
export interface LibraryEntry extends BookMetadata {
  titleSort: string | null;
  authors: CatalogAuthor[] | null;
  /** As stored; the 0101 no-date rule is applied by the consumer, not here. */
  published: string | null;
  series: string | null;
  seriesIndex: number | null;
  /** BCP 47 tag for the lang attribute of title and author. */
  language: string | null;
}
export interface BookRecord extends BookMetadata {
  data: ArrayBuffer | Blob; // Blob accepted for compatibility with the first PoC.
}
export interface Highlight {
  id: string;
  cfi: string;
  section: number;
  chapter: string;
  offset: number;
  text: string;
  note: string;
  createdAt: string;
}
export interface ReadingState {
  id: string;
  cfi: string | null;
  highlights: Highlight[];
  wordsPerMinute: number;
  /** Fraction of the book read, 0 to 1 with three decimals; absent when unknown, never null. */
  fraction?: number;
}
export const emptyState = (id: string): ReadingState => ({ id, cfi: null, highlights: [], wordsPerMinute: 225 });
export interface TocItem { label: string; href: string; subitems?: TocItem[] }
export interface Location {
  forwardPageTurn?: boolean;
  cfi: string;
  section?: { current: number; total: number };
  tocItem?: TocItem;
  range?: Range;
  time?: { section: number; total: number };
  /** Fraction of the whole book up to the end of the visible page, from foliate's section progress. */
  fraction?: number;
  /** Whole pages after the visible one in this section; null without pages (scrolled layout). */
  pagesLeft?: number | null;
}
