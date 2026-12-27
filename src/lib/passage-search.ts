// SPDX-License-Identifier: MPL-2.0
/**
 * Finds a passage in a chapter given as the texts of its nodes. Spaces and case are ignored: a
 * selection reports line breaks between blocks and applied capitals that the nodes do not hold.
 * Pure: it knows nothing of the DOM.
 */

/** A character of the chapter: the node's position in the given texts and the offset in it. */
export interface TextPoint { node: number; offset: number }
/** `last` is the passage's last character, not the one after it. `at` counts the characters before it. */
export interface FoundPassage { first: TextPoint; last: TextPoint; at: number }

const IGNORED = /[\s\u00AD\u200B]/u;

/** One lower-case unit for each unit kept, so positions stay aligned. */
function comparable(character: string): string {
  const lower = character.toLowerCase();
  return lower.length === 1 ? lower : character;
}

/** The form in which two passages are compared. */
export function squeeze(text: string): string {
  let result = '';
  for (let at = 0; at < text.length; at++) if (!IGNORED.test(text[at])) result += comparable(text[at]);
  return result;
}

/** The occurrence of `passage` that starts nearest to `near` characters into the chapter, or null. */
export function findPassage(texts: readonly string[], passage: string, near: number): FoundPassage | null {
  const needle = squeeze(passage);
  if (needle === '') return null;
  const points: (TextPoint & { at: number })[] = [];
  let before = 0;
  texts.forEach((text, node) => {
    for (let offset = 0; offset < text.length; offset++) {
      if (!IGNORED.test(text[offset])) points.push({ node, offset, at: before + offset });
    }
    before += text.length;
  });
  const haystack = squeeze(texts.join(''));
  let best: number | null = null;
  for (let found = haystack.indexOf(needle); found !== -1; found = haystack.indexOf(needle, found + 1)) {
    if (best === null || Math.abs(points[found].at - near) < Math.abs(points[best].at - near)) best = found;
  }
  if (best === null) return null;
  const point = ({ node, offset }: TextPoint): TextPoint => ({ node, offset });
  return { first: point(points[best]), last: point(points[best + needle.length - 1]), at: points[best].at };
}
