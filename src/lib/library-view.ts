// SPDX-License-Identifier: MPL-2.0
/**
 * Pure arrangement of the library grid: grouping, sorting and series folders
 * (spec LIB-010, LIB-011). It knows nothing about storage, Svelte or the
 * network; the grid renders whatever it returns.
 */

export interface LibraryBook {
  id: string;
  title: string;
  titleSort: string;
  authors: { name: string; sort: string }[];
  /** `YYYY`, `YYYY-MM` or `YYYY-MM-DD`; null when the EPUB declares no date. */
  published: string | null;
  series: string | null;
  seriesIndex: number | null;
}

export type GroupBy = 'author' | 'year' | 'title';
export type SortBy = 'published' | 'author' | 'title';

/** The user's persisted choices; `descending` reverses the sort within a group only. */
export interface LibraryView {
  groupBy: GroupBy;
  sortBy: SortBy;
  descending: boolean;
}

export type LibraryCard =
  | { kind: 'book'; book: LibraryBook }
  | { kind: 'series'; key: string; name: string; books: LibraryBook[] };

/** `label` is null for the "unknown" group (author or year), which the UI names and localizes. */
export interface LibraryGroup {
  label: string | null;
  cards: LibraryCard[];
}

export const DEFAULT_LIBRARY_VIEW: LibraryView = { groupBy: 'author', sortBy: 'published', descending: false };

const TITLE_RANGES = ['A–C', 'D–F', 'G–I', 'J–L', 'M–O', 'P–R', 'S–U', 'V–Z'];

/** Lower-case, accent-free form used to compare names and titles and pick title letters. */
export function fold(text: string): string {
  return text.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase().trim();
}

function titleRange(titleSort: string): string {
  const letter = fold(titleSort).charAt(0);
  if (letter < 'a' || letter > 'z') return '#';
  return TITLE_RANGES[Math.min(Math.floor((letter.charCodeAt(0) - 97) / 3), 7)];
}

/**
 * The sort name of an author across the whole library. Two books can name the same author and give
 * different sort names, or none (a sort name equal to the name), and are still by one author.
 */
function authorSortNames(books: LibraryBook[]): (author: LibraryBook['authors'][number]) => string {
  const declared = new Map<string, string>();
  for (const { name, sort } of books.flatMap((b) => b.authors)) {
    const key = fold(name);
    const known = declared.get(key);
    if (fold(sort) !== key && (known === undefined || sort < known)) declared.set(key, sort);
  }
  return ({ name, sort }) => declared.get(fold(name)) ?? sort;
}

/**
 * Arranges books into ordered groups of cards.
 *
 * A series with two or more books in the whole library becomes one folder card.
 * The folder sits in the group of its lowest-positioned book and sorts among
 * the other cards by that book's key. Remote-only books count like any other.
 *
 * @param locale Collation locale; the device locale when omitted.
 */
export function arrangeLibrary(books: LibraryBook[], view: LibraryView, locale?: string): LibraryGroup[] {
  const collator = new Intl.Collator(locale, { sensitivity: 'base' });
  const byTitle = (a: LibraryBook, b: LibraryBook) => collator.compare(a.titleSort, b.titleSort);
  const sortName = authorSortNames(books);
  const firstAuthorSort = (b: LibraryBook) => (b.authors[0] ? sortName(b.authors[0]) : '');
  const byAuthor = (a: LibraryBook, b: LibraryBook) => collator.compare(firstAuthorSort(a), firstAuthorSort(b));
  const byPublished = (a: LibraryBook, b: LibraryBook) => (a.published ?? '').localeCompare(b.published ?? '');

  const compareBooks = (a: LibraryBook, b: LibraryBook): number => {
    const sign = view.descending ? -1 : 1;
    // Undated books stay last in both directions, so the order flag never applies to them.
    if (view.sortBy === 'published' && (a.published === null) !== (b.published === null)) return a.published === null ? 1 : -1;
    if (view.sortBy === 'published') return sign * (byPublished(a, b) || byTitle(a, b));
    if (view.sortBy === 'author') return sign * (byAuthor(a, b) || byPublished(a, b) || byTitle(a, b));
    return sign * (byTitle(a, b) || byAuthor(a, b));
  };

  // Series: folded name -> members; folder order is index ascending, unindexed after, then title.
  const bySeries = new Map<string, LibraryBook[]>();
  for (const b of books) {
    if (b.series === null || fold(b.series) === '') continue;
    const key = fold(b.series);
    bySeries.set(key, [...(bySeries.get(key) ?? []), b]);
  }
  const folderOrder = (a: LibraryBook, b: LibraryBook): number => {
    if ((a.seriesIndex === null) !== (b.seriesIndex === null)) return a.seriesIndex === null ? 1 : -1;
    return (a.seriesIndex ?? 0) - (b.seriesIndex ?? 0) || byTitle(a, b);
  };

  // Each entry is a card plus the book whose position it takes.
  const entries: { card: LibraryCard; lead: LibraryBook }[] = [];
  for (const b of books) {
    const members = b.series === null ? undefined : bySeries.get(fold(b.series));
    if (!members || members.length < 2) {
      entries.push({ card: { kind: 'book', book: b }, lead: b });
      continue;
    }
    const ordered = [...members].sort(folderOrder);
    if (ordered[0] !== b) continue; // the folder is emitted once, at its lead book
    entries.push({ card: { kind: 'series', key: fold(b.series ?? ''), name: b.series ?? '', books: ordered }, lead: b });
  }
  entries.sort((x, y) => compareBooks(x.lead, y.lead));

  // Group, preserving the already sorted card order inside each group.
  const groups = new Map<string, { label: string | null; cards: LibraryCard[] }>();
  for (const { card, lead } of entries) {
    let key: string;
    let label: string | null;
    if (view.groupBy === 'author') {
      const first = lead.authors[0];
      key = first ? fold(sortName(first)) : '';
      label = first ? first.name : null;
    } else if (view.groupBy === 'year') {
      key = lead.published ? lead.published.slice(0, 4) : '';
      label = key || null;
    } else {
      key = titleRange(lead.titleSort);
      label = key;
    }
    const group = groups.get(key) ?? { label, cards: [] };
    group.cards.push(card);
    groups.set(key, group);
  }

  const unknown = groups.get('');
  const known = [...groups.entries()].filter(([key]) => key !== '');
  if (view.groupBy === 'author') known.sort(([a], [b]) => collator.compare(a, b));
  else if (view.groupBy === 'year') known.sort(([a], [b]) => b.localeCompare(a));
  else known.sort(([a], [b]) => (a === '#' ? 1 : b === '#' ? -1 : a.localeCompare(b)));
  return [...known.map(([, g]) => g), ...(unknown ? [unknown] : [])];
}
