// SPDX-License-Identifier: MPL-2.0
/**
 * Places the highlights made in one copy of a book into another copy. The two files may differ
 * only in their metadata, and then every locator still names its passage; or in their markup, and
 * then the passage is searched for by its text. It reads detached documents and renders nothing.
 */
import type { Highlight } from './model';
import { findPassage, squeeze } from './passage-search';

/** The copy the highlights go to. */
export interface PassageBook {
  readonly sectionCount: number;
  /** The section as the reader shows it, or null when it cannot be read. */
  document(section: number): Promise<Document | null>;
  /** Where a locator points; null when it names nothing in this copy. */
  resolve(cfi: string): { section: number; range(doc: Document): Range | null } | null;
  locator(section: number, range: Range): string;
}

function textNodes(doc: Document): Text[] {
  const walker = doc.createTreeWalker(doc.body, 4 /* NodeFilter.SHOW_TEXT */);
  const nodes: Text[] = [];
  for (let node = walker.nextNode(); node; node = walker.nextNode()) nodes.push(node as Text);
  return nodes;
}

function relocateIn(doc: Document, section: number, highlight: Highlight, book: PassageBook): Highlight | null {
  const nodes = textNodes(doc);
  const found = findPassage(nodes.map(node => node.data), highlight.text, highlight.offset);
  if (!found) return null;
  const range = doc.createRange();
  range.setStart(nodes[found.first.node], found.first.offset);
  range.setEnd(nodes[found.last.node], found.last.offset + 1);
  return { ...highlight, cfi: book.locator(section, range), section, offset: found.at };
}

/**
 * The highlights as they are written in `book`, in the given order; null for one whose passage
 * is not in it. A highlight whose locator still names its text is returned as it is.
 */
export async function relocateHighlights(highlights: readonly Highlight[], book: PassageBook): Promise<(Highlight | null)[]> {
  const documents = new Map<number, Document | null>();
  const read = async (section: number): Promise<Document | null> => {
    if (!documents.has(section)) documents.set(section, await book.document(section));
    return documents.get(section) ?? null;
  };

  const place = async (highlight: Highlight): Promise<Highlight | null> => {
    const target = book.resolve(highlight.cfi);
    const named = target && await read(target.section);
    const range = target && named && target.range(named);
    if (target && range && squeeze(range.toString()) === squeeze(highlight.text)) return { ...highlight, section: target.section };

    // The section it was made in first: a repeated sentence is most likely the one there.
    const home = target?.section ?? highlight.section;
    const others = Array.from({ length: book.sectionCount }, (_, section) => section).filter(section => section !== home);
    for (const section of [home, ...others]) {
      const doc = await read(section);
      const placed = doc && relocateIn(doc, section, highlight, book);
      if (placed) return placed;
    }
    return null;
  };

  const placed: (Highlight | null)[] = [];
  for (const highlight of highlights) placed.push(await place(highlight));
  return placed;
}
