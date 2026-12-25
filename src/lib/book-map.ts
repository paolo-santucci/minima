// SPDX-License-Identifier: MPL-2.0
/**
 * The book map (bible §6.3): the table of contents and the highlights as one
 * list of rows, plus the e-ink pagination of that list (bible §8.2). Pure
 * functions over the publication's contents and the reading state; the
 * component owns rendering, measuring and navigation.
 */
import type { Highlight, TocItem } from './model';
import { readerStrings, type ReaderStrings } from './reader-strings';

export type MapFilter = 'everything' | 'chapters' | 'highlights';
export type ChapterState = 'read' | 'current' | 'unread';

/** One row of the map. A chapter without `href` holds highlights whose chapter is not in the contents. */
export type MapRow =
  | { kind: 'chapter'; key: string; label: string; href: string | null; depth: number; state: ChapterState;
      /** The chapter's first words, when they are known and the filter shows them. */
      opening?: string }
  /** `state` is its chapter's: the rail is drawn as read beside the highlights of a read chapter. */
  | { kind: 'highlight'; key: string; highlight: Highlight; state: ChapterState };

interface Chapter { label: string; href: string; depth: number }

function chapters(items: TocItem[], depth = 0): Chapter[] {
  return items.flatMap(item => [{ label: item.label, href: item.href, depth }, ...chapters(item.subitems ?? [], depth + 1)]);
}

/** Chapters before the current one are read; with no current chapter all are unread. */
function stateOf(index: number, current: number): ChapterState {
  if (current < 0 || index > current) return 'unread';
  return index === current ? 'current' : 'read';
}

/**
 * Builds the rows for one filter. Highlights are matched to chapters by the
 * chapter title recorded when they were made, in the order they were made;
 * highlights whose title is not in the contents follow under their own title.
 * `Highlights` keeps only chapters that have highlights, without their openings; `Chapters` drops the highlights.
 * `openings` are the chapters' first words by href.
 */
export function bookMapRows(toc: TocItem[], highlights: Highlight[], currentHref: string | null, filter: MapFilter,
  openings: ReadonlyMap<string, string> = new Map()): MapRow[] {
  const list = chapters(toc);
  const current = currentHref === null ? -1 : list.findIndex(chapter => chapter.href === currentHref);
  const byChapter = new Map<string, Highlight[]>();
  for (const item of highlights) byChapter.set(item.chapter, [...(byChapter.get(item.chapter) ?? []), item]);
  const known = new Set(list.map(chapter => chapter.label));
  const orphans = [...byChapter.keys()].filter(label => !known.has(label));
  const groups = [
    ...list.map((chapter, index) => ({ key: 'c' + index, chapter: { ...chapter, state: stateOf(index, current) } })),
    ...orphans.map((label, index) => ({ key: 'o' + index, chapter: { label, href: null, depth: 0, state: 'unread' as const } })),
  ];
  const rows: MapRow[] = [];
  // Each label's highlights are listed once, under the first chapter with that title.
  const listed = new Set<string>();
  for (const { key, chapter } of groups) {
    const own = listed.has(chapter.label) ? [] : byChapter.get(chapter.label) ?? [];
    listed.add(chapter.label);
    if (filter === 'highlights' && own.length === 0) continue;
    const opening = filter === 'highlights' || chapter.href === null ? undefined : openings.get(chapter.href);
    rows.push({ kind: 'chapter', key, ...chapter, ...(opening === undefined ? {} : { opening }) });
    if (filter === 'chapters') continue;
    for (const highlight of own) rows.push({ kind: 'highlight', key: 'h' + highlight.id, highlight, state: chapter.state });
  }
  return rows;
}

/** `Chapter 2 of 61` for the reader's place in the contents, or null when it is not in them. */
export function chapterPosition(toc: TocItem[], currentHref: string | null, strings: ReaderStrings = readerStrings): string | null {
  const list = chapters(toc);
  const index = currentHref === null ? -1 : list.findIndex(chapter => chapter.href === currentHref);
  return index < 0 ? null : strings.chapterOf(index + 1, list.length);
}

/** The muted line under the map's title: `Chapter 2 of 61 · 4% read · 3 highlights`. */
export function mapSummary(toc: TocItem[], currentHref: string | null, fraction: number, highlightCount: number,
  strings: ReaderStrings = readerStrings): string {
  const position = chapterPosition(toc, currentHref, strings);
  const parts = position === null ? [] : [position];
  parts.push(strings.percentRead(Math.round(Math.min(1, Math.max(0, fraction)) * 100)));
  parts.push(strings.highlightCount(highlightCount));
  return parts.join(' · ');
}

/**
 * Splits measured row heights into pages that each end on a whole row.
 * Returns the index of each page's first row. A row taller than the page
 * gets a page of its own; with no room to measure, everything is one page.
 */
export function mapPages(heights: number[], available: number): number[] {
  const starts = [0];
  if (available <= 0) return starts;
  let used = 0;
  heights.forEach((height, index) => {
    if (used > 0 && used + height > available) { starts.push(index); used = 0; }
    used += height;
  });
  return starts;
}
