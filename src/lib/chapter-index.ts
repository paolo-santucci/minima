/* SPDX-License-Identifier: MPL-2.0 */
import type { TocItem } from './model';
import { countNodeWords, countRangeWords, type SectionPosition } from './chapter-time';

export interface ChapterBoundary { section: number; word: number }
export interface ChapterPublication {
  toc?: TocItem[];
  sections: { linear?: string; createDocument?: () => Promise<Document> }[];
  resolveHref?: (href: string) => { index: number; anchor: (doc: Document) => Node | number | null } | null;
}

/** Every contents entry starts a chapter, at any depth, as in the book map: a part's chapters each end on their own. */
function chapterTargets(items: TocItem[]): string[] {
  return items.flatMap(item => [...(item.href ? [item.href] : []), ...chapterTargets(item.subitems ?? [])]);
}
function compare(a: ChapterBoundary, b: ChapterBoundary): number {
  return a.section - b.section || a.word - b.word;
}
export function canonicalBoundaries(boundaries: ChapterBoundary[]): ChapterBoundary[] {
  return boundaries.filter(b => Number.isSafeInteger(b.section) && b.section >= 0 && Number.isSafeInteger(b.word) && b.word >= 0)
    .sort(compare).filter((b, i, all) => i === 0 || compare(b, all[i-1]) !== 0);
}

/** Return a section fallback for absent/partial TOC or non-linear content. */
export async function wordsToChapterEnd(
  position: SectionPosition, boundaries: ChapterBoundary[], sections: number,
  count: (index: number) => Promise<number>, isLinear: (index: number) => boolean = () => true,
): Promise<number> {
  const { section, word, remaining } = position;
  if (!isLinear(section) || !boundaries.some(b => compare(b, position) <= 0)) return remaining;
  const next = boundaries.find(b => compare(b, position) > 0);
  if (next?.section === section) return Math.min(remaining, Math.max(0, next.word - word));
  let total = remaining;
  const limit = next?.section ?? sections;
  for (let i = section + 1; i < limit; i++) {
    if (isLinear(i)) total += await count(i);
  }
  if (next && isLinear(next.section)) total += next.word;
  return total;
}

/** The section each contents href points to; an href that leads nowhere is left out. */
export function tocSections(book: ChapterPublication): Map<string, number> {
  const sections = new Map<string, number>();
  const visit = (items: TocItem[]) => {
    for (const { href, subitems } of items) {
      let target;
      try { target = href ? book.resolveHref?.(href) : null; } catch { target = null; } // a malformed href
      if (target) sections.set(href, target.index);
      visit(subitems ?? []);
    }
  };
  visit(book.toc ?? []);
  return sections;
}

export class ChapterIndex {
  private boundaries?: Promise<ChapterBoundary[]>;
  private counts = new Map<number, number>();
  constructor(private book: ChapterPublication) {}

  private async document(index: number) {
    const doc = await this.book.sections[index]?.createDocument?.();
    if (!doc?.body || doc.querySelector('parsererror')) throw new Error('Chapter text unavailable');
    return doc;
  }

  private async build(): Promise<ChapterBoundary[]> {
    const targets = new Map<number, ((doc: Document) => Node | number | null)[]>();
    for (const href of chapterTargets(this.book.toc ?? [])) {
      let target;
      try { target = this.book.resolveHref?.(href); } catch { continue; }
      if (!target || !this.book.sections[target.index] || this.book.sections[target.index].linear === 'no') continue;
      const anchors = targets.get(target.index) ?? [];
      anchors.push(target.anchor);
      targets.set(target.index, anchors);
    }
    const result: ChapterBoundary[] = [];
    for (const [section, anchors] of targets) {
      // Parsing is detached from the reader and no publication scripts are executed.
      const doc = await this.document(section);
      this.counts.set(section, countNodeWords(doc.body));
      for (const anchor of anchors) {
        const node = anchor(doc);
        if (typeof node === 'number' && node === 0) { result.push({ section, word: 0 }); continue; }
        if (!node || typeof node === 'number' || !doc.body.contains(node)) continue;
        const prefix = doc.createRange();
        prefix.selectNodeContents(doc.body);
        if (node === doc.body) prefix.setEnd(doc.body, 0);
        else prefix.setEndBefore(node);
        result.push({ section, word: countRangeWords(prefix) });
      }
    }
    return canonicalBoundaries(result);
  }

  private async count(index: number): Promise<number> {
    const cached = this.counts.get(index);
    if (cached !== undefined) return cached;
    const value = countNodeWords((await this.document(index)).body);
    this.counts.set(index, value);
    return value;
  }

  async remaining(position: SectionPosition): Promise<number> {
    try {
      this.boundaries ??= this.build();
      return await wordsToChapterEnd(position, await this.boundaries, this.book.sections.length,
        index => this.count(index), index => this.book.sections[index]?.linear !== 'no');
    } catch { return position.remaining; }
  }
}
