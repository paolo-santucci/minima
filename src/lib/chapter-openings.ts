// SPDX-License-Identifier: MPL-2.0
/**
 * The first words of each chapter, which the book map shows under its title (bible §6.3).
 * It reads detached section documents, as `chapter-index.ts` does, so no publication script
 * runs and the open page is not touched.
 */
import type { ChapterPublication } from './chapter-index';
import type { TocItem } from './model';

/** Longest opening, in characters before the ellipsis: about one line of a phone. */
const OPENING_LENGTH = 40;
const BLOCKS = 'p, div, li, dd, dt, blockquote, section, article, body, td, pre';
/** Text that names or decorates a chapter rather than beginning it. */
const NOT_PROSE = 'h1, h2, h3, h4, h5, h6, hgroup, header, nav, aside, figure, table, script, style, title, [hidden]';

const flatten = (items: TocItem[]): TocItem[] => items.flatMap(item => [item, ...flatten(item.subitems ?? [])]);
const collapse = (text: string): string => text.replace(/\s+/g, ' ').trim();

/** Cuts at a word; a text that fits is kept whole. */
export function shorten(text: string): string {
  if (text.length <= OPENING_LENGTH) return text;
  const cut = text.lastIndexOf(' ', OPENING_LENGTH);
  return text.slice(0, cut > 0 ? cut : OPENING_LENGTH).replace(/[\s,;:.–—-]+$/, '') + '…';
}

/** The first block of prose at or after `from`, unless `until`, the next chapter, comes first. */
function openingAfter(doc: Document, from: Node, until: Node | null, label: string): string | null {
  const walker = doc.createTreeWalker(doc.body, 4 /* NodeFilter.SHOW_TEXT */);
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    const position = from.compareDocumentPosition(node);
    const reached = from === node || (position & (4 /* FOLLOWING */ | 16 /* CONTAINED_BY */)) !== 0;
    if (!reached) continue;
    if (until && (until.compareDocumentPosition(node) & (4 | 16)) !== 0) return null;
    if (!/[\p{L}\p{N}]/u.test(node.nodeValue ?? '') || node.parentElement?.closest(NOT_PROSE)) continue;
    const text = collapse(node.parentElement?.closest(BLOCKS)?.textContent ?? '');
    // Many books set the chapter's title or number in a plain paragraph.
    if (text === '' || collapse(label).toLowerCase().includes(text.toLowerCase())) continue;
    return shorten(text);
  }
  return null;
}

/**
 * Openings by contents href. A chapter whose text cannot be found or read has no entry:
 * its row then shows the title alone.
 */
export async function chapterOpenings(book: ChapterPublication): Promise<Map<string, string>> {
  type Target = { item: TocItem; anchor: (doc: Document) => Node | number | null };
  const sections = new Map<number, Target[]>();
  for (const item of flatten(book.toc ?? [])) {
    if (!item.href) continue;
    let target;
    try { target = book.resolveHref?.(item.href); } catch { continue; }
    if (target) sections.set(target.index, [...(sections.get(target.index) ?? []), { item, anchor: target.anchor }]);
  }
  const openings = new Map<string, string>();
  for (const [index, targets] of sections) {
    const doc = await book.sections[index]?.createDocument?.().catch(() => null);
    if (!doc?.body || doc.querySelector('parsererror')) continue;
    const starts = targets.flatMap(({ item, anchor }) => {
      let node;
      try { node = anchor(doc); } catch { return []; } // a malformed fragment
      return node === null ? [] : [{ item, node: typeof node === 'number' ? doc.body : node }];
    });
    starts.forEach(({ item, node }, position) => {
      const until = starts.slice(position + 1).find(next => next.node !== node)?.node ?? null;
      const opening = openingAfter(doc, node, until, item.label);
      if (opening !== null) openings.set(item.href, opening);
    });
  }
  return openings;
}
