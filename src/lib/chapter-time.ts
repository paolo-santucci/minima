/* SPDX-License-Identifier: MPL-2.0 */
import { remainingMinutes } from './reading-time';
import type { Location } from './model';
export const wordCount = (text: string) => text.trim() ? text.trim().split(/\s+/u).length : 0;
const ignored = new Set(['script', 'style', 'noscript', 'template']);
const blocks = new Set(['address','article','aside','blockquote','br','dd','div','dl','dt','figcaption','figure','footer','h1','h2','h3','h4','h5','h6','header','hr','li','main','nav','ol','p','pre','section','table','td','th','tr','ul']);

function readableText(node: Node): string {
  if (node.nodeType === 3 || node.nodeType === 4) return node.nodeValue ?? '';
  const tag = node.nodeType === 1 ? (node as Element).localName.toLowerCase() : '';
  if (ignored.has(tag)) return '';
  const text = Array.from(node.childNodes, readableText).join('');
  return blocks.has(tag) ? ' ' + text + ' ' : text;
}
export function countNodeWords(node: Node): number { return wordCount(readableText(node)); }
export function countRangeWords(range: Range): number { return countNodeWords(range.cloneContents()); }

export interface SectionPosition { section: number; word: number; remaining: number }

export function sectionPosition(location: Location): SectionPosition | null {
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
  return { section, word: countRangeWords(prefix), remaining: countRangeWords(remainder) };
}

export function sectionMinutes(location: Location, speed: number): number | null {
  const position = sectionPosition(location);
  return position ? remainingMinutes(position.remaining, speed) : null;
}
