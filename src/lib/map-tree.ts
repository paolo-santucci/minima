// SPDX-License-Identifier: MPL-2.0
/**
 * What a book map holds when it is exported as a canvas (spec OBS-012): the book, every
 * chapter of its contents and the highlights, each with the text of its card. Pure; `map-layout.ts`
 * places the cards and `map-canvas.ts` writes them.
 */
import type { BookMetadata, Highlight, TocItem } from './model';

export type MapNodeKind = 'book' | 'toc' | 'hl';

export interface MapNode {
  readonly kind: MapNodeKind;
  /** Stable across exports: the book's SHA-256, the contents href or the highlight's id. */
  readonly key: string;
  /** Markdown shown on the card. */
  readonly text: string;
  readonly width: number;
  readonly height: number;
  readonly children: readonly MapNode[];
}

export interface MapSource {
  readonly book: BookMetadata;
  readonly author: string;
  readonly highlights: readonly Highlight[];
  readonly toc: readonly TocItem[];
  /** Index of the section each contents href points to; it tells chapters with the same title apart. */
  readonly sections: ReadonlyMap<string, number>;
  /** Vault path of the exported cover, or '' without one. */
  readonly cover: string;
}

const CARD_WIDTH = 400;
const CHAPTER_WIDTH = 260;
const COVER_HEIGHT = 560;
/** Obsidian's default text on a card, in pixels. */
const LINE_HEIGHT = 28;
const PARAGRAPH_GAP = 16;
const CARD_PADDING = 40;
const CHARACTER_WIDTH = 9;

/** One line of plain text: whitespace is collapsed and Markdown and Obsidian syntax is escaped. */
const plain = (text: string): string => text.replace(/\s+/g, ' ').trim().replace(/[\\`*_{}[\]<>#!|$~=%^]/g, '\\$&');

/** An estimate, because only Obsidian knows its fonts. Ideographs and kana take two columns. */
function heightOf(text: string, width: number): number {
  const columns = Math.floor((width - CARD_PADDING) / CHARACTER_WIDTH);
  const paragraphs = text.split(/\n{2,}/);
  const lines = paragraphs.flatMap(paragraph => paragraph.split('\n')).reduce((total, line) => {
    const wide = line.match(/[\u2e80-\uffdc]/g)?.length ?? 0;
    return total + Math.max(1, Math.ceil((line.length + wide) / columns));
  }, 0);
  return lines * LINE_HEIGHT + (paragraphs.length - 1) * PARAGRAPH_GAP + CARD_PADDING;
}

function highlightNode(highlight: Highlight): MapNode {
  const passage = plain(highlight.text);
  // The last line names the origin; there is no address that would open the passage.
  const text = [passage && `*${passage}*`, highlight.note.trim(), 'minima'].filter(part => part !== '').join('\n\n');
  return { kind: 'hl', key: highlight.id, text, width: CARD_WIDTH, height: heightOf(text, CARD_WIDTH), children: [] };
}

function chapterNode(key: string, label: string, children: MapNode[]): MapNode {
  const text = `**${plain(label)}**`;
  return { kind: 'toc', key, text, width: CHAPTER_WIDTH, height: heightOf(text, CHAPTER_WIDTH), children };
}

/** A path with characters that end or anchor a wikilink is embedded with a Markdown link instead. */
function embed(path: string): string {
  return /[[\]#|^]/.test(path) ? `![](<${path.split('/').map(encodeURIComponent).join('/')}>)` : `![[${path}]]`;
}

function bookNode({ book, author, cover }: MapSource, children: MapNode[]): MapNode {
  const words = [`# ${plain(book.title)}`, plain(author)].filter(part => part !== '').join('\n\n');
  const text = cover === '' ? words : `${embed(cover)}\n\n${words}`;
  const height = heightOf(words, CARD_WIDTH) + LINE_HEIGHT + (cover === '' ? 0 : COVER_HEIGHT);
  return { kind: 'book', key: book.id, text, width: CARD_WIDTH, height, children };
}

interface Entry { readonly key: string; readonly label: string; readonly section: number | null; readonly children: Entry[] }

/**
 * The contents with a unique key for each entry. A second entry with the same href, such as a part
 * and its first chapter, is numbered over the whole contents, so highlights never change a key.
 */
function entriesOf(toc: readonly TocItem[], sections: MapSource['sections'], used = new Map<string, number>()): Entry[] {
  return toc.map(item => {
    const name = item.href || 'title ' + item.label;
    const count = (used.get(name) ?? 0) + 1;
    used.set(name, count);
    return {
      key: count === 1 ? name : `${name} (${count})`, label: item.label,
      section: sections.get(item.href) ?? null,
      children: entriesOf(item.subitems ?? [], sections, used),
    };
  });
}

const flatten = (entries: Entry[]): Entry[] => entries.flatMap(entry => [entry, ...flatten(entry.children)]);

/**
 * The entry a highlight belongs to. A highlight records the title of the deepest entry it was made
 * in; of several entries with that title, it is in the last one that starts at or before its section.
 */
function chapterOf(highlight: Highlight, byLabel: ReadonlyMap<string, Entry[]>): Entry | null {
  const candidates = byLabel.get(highlight.chapter) ?? [];
  return candidates.filter(entry => entry.section !== null && entry.section <= highlight.section).at(-1) ?? candidates[0] ?? null;
}

/** Every entry of the contents has a card, with highlights or not; one without a title only when something hangs from it. */
export function mapTree(source: MapSource): MapNode {
  const entries = entriesOf(source.toc, source.sections);
  const byLabel = new Map<string, Entry[]>();
  for (const entry of flatten(entries)) byLabel.set(entry.label, [...(byLabel.get(entry.label) ?? []), entry]);

  const inEntry = new Map<Entry, Highlight[]>();
  /** Highlights whose chapter is not in the contents, by its title, as the book map shows them. */
  const elsewhere = new Map<string, Highlight[]>();
  const inReadingOrder = [...source.highlights].sort((a, b) => a.section - b.section || a.offset - b.offset || (a.id < b.id ? -1 : 1));
  for (const highlight of inReadingOrder) {
    const entry = chapterOf(highlight, byLabel);
    if (entry) inEntry.set(entry, [...(inEntry.get(entry) ?? []), highlight]);
    else elsewhere.set(highlight.chapter, [...(elsewhere.get(highlight.chapter) ?? []), highlight]);
  }

  const chapters = (list: Entry[]): MapNode[] => list.flatMap(entry => {
    const children = [...(inEntry.get(entry) ?? []).map(highlightNode), ...chapters(entry.children)];
    return children.length === 0 && entry.label.trim() === '' ? [] : [chapterNode(entry.key, entry.label, children)];
  });
  const others = [...elsewhere].flatMap(([label, highlights]) => {
    const cards = highlights.map(highlightNode);
    return label.trim() === '' ? cards : [chapterNode('title ' + label, label, cards)];
  });
  return bookNode(source, [...chapters(entries), ...others]);
}
