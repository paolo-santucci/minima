/* SPDX-License-Identifier: MPL-2.0 */
import { remainingMinutes } from './reading-time';
import type { Location } from './model';
export const wordCount = (text: string) => text.trim() ? text.trim().split(/\s+/u).length : 0;

export function sectionPosition(location: Location): { section: number; word: number; remaining: number } | null {
  const range = location.range;
  const doc = range?.startContainer.ownerDocument;
  const section = location.section?.current;
  if (section === undefined || !range || !doc?.body || !doc.body.contains(range.startContainer)) return null;
  const prefix = doc.createRange();
  prefix.selectNodeContents(doc.body);
  prefix.setEnd(range.startContainer, range.startOffset);
  const remainder = doc.createRange();
  remainder.selectNodeContents(doc.body);
  remainder.setStart(range.startContainer, range.startOffset);
  return { section, word: wordCount(prefix.toString()), remaining: wordCount(remainder.toString()) };
}

export function sectionMinutes(location: Location, speed: number): number | null {
  const position = sectionPosition(location);
  return position ? remainingMinutes(position.remaining, speed) : null;
}
