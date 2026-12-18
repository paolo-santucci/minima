/* SPDX-License-Identifier: MPL-2.0 */
export interface BookMetadata {
  id: string;
  title: string;
  author: string;
  filename: string;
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
  /** Fraction of the whole book before this position, from foliate's section progress. */
  fraction?: number;
  /** Whole pages after the visible one in this section; null without pages (scrolled layout). */
  pagesLeft?: number | null;
}
