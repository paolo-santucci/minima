/* SPDX-License-Identifier: MPL-2.0 */
import { remainingMinutes } from './reading-time';
import type { Location } from './model';
export const wordCount = (text: string) => text.trim() ? text.trim().split(/\s+/u).length : 0;
// Use the visible range's start and the end of its section, not a byte estimate.
export function sectionMinutes(location: Location, speed: number): number | null {
  const range = location.range;
  const doc = range?.startContainer.ownerDocument;
  if (!range || !doc?.body || !doc.body.contains(range.startContainer)) return null;
  const remainder = doc.createRange();
  remainder.selectNodeContents(doc.body);
  remainder.setStart(range.startContainer, range.startOffset);
  return remainingMinutes(wordCount(remainder.toString()), speed);
}
