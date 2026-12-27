// SPDX-License-Identifier: MPL-2.0
/** Reads a stored EPUB as the copy that highlights are placed into. */
import { fromRange, joinIndir } from '@foliate/epubcfi.js';
import { openPublication, sanitizeMarkup, type Publication } from './engine';
import { relocateHighlights, type PassageBook } from './highlight-relocation';
import type { Highlight } from './model';

/** Locators count elements, so the document must have lost the same ones as the page being read. */
function asRead(doc: Document): Document {
  const type = doc.contentType === 'text/html' ? 'text/html' : 'application/xhtml+xml';
  const source = type === 'text/html' ? doc.documentElement.outerHTML : new XMLSerializer().serializeToString(doc);
  return new DOMParser().parseFromString(sanitizeMarkup(source, type), type);
}

function passageBook(publication: Publication): PassageBook {
  const { sections } = publication;
  return {
    sectionCount: sections.length,
    async document(section) {
      // A damaged chapter holds no passage; the others are still searched.
      try {
        const doc = await sections[section]?.createDocument?.();
        return doc ? asRead(doc) : null;
      } catch { return null; }
    },
    resolve(cfi) {
      let target: ReturnType<NonNullable<Publication['resolveCFI']>> | undefined;
      try { target = publication.resolveCFI?.(cfi); } catch { return null; }
      if (!target || !sections[target.index]) return null;
      const { index, anchor } = target;
      return {
        section: index,
        range(doc) {
          try {
            const range = anchor(doc);
            return range instanceof Range ? range : null;
          } catch { return null; }
        },
      };
    },
    locator(section, range) {
      const base = sections[section].cfi;
      if (!base) throw new Error('The section has no locator');
      return joinIndir(base, fromRange(range));
    },
  };
}

/** `relocateHighlights` into the EPUB of these bytes. Rejects when they cannot be opened. */
export async function placeHighlights(bytes: ArrayBuffer, highlights: readonly Highlight[]): Promise<(Highlight | null)[]> {
  const publication = await openPublication(new File([bytes], 'copy.epub', { type: 'application/epub+zip' }));
  try {
    return await relocateHighlights(highlights, passageBook(publication));
  } finally {
    publication.destroy?.();
  }
}
