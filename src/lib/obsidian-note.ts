/* SPDX-License-Identifier: MPL-2.0 */
import type { BookMetadata, Highlight } from './model';
import { highlightBody, noteHeader, exportFilename } from './export';

export type MergeConflictCode = 'managed-region-edited' | 'foreign-publication' | 'invalid-markers';

/** A conflict carries a stable `code` for callers and a human-readable `reason`. */
export type MergeResult = { kind: 'created' | 'updated' | 'unchanged'; content: string } |
  { kind: 'conflict'; code: MergeConflictCode; reason: string };

const marker = /^<!-- minima-(?:begin|end):[^\r\n]* -->\r?$/gm;
const begin = /^<!-- minima-begin:v1:([a-f0-9]{64}):([a-f0-9]{64}) -->\r?$/;
const end = '<!-- minima-end:v1 -->';
const lf = (value: string) => value.replace(/\r\n/g, '\n');

async function checksum(text: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(lf(text)));
  return Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, '0')).join('');
}
export function noteFilename(book: BookMetadata): string {
  if (!/^[a-f0-9]{64}$/.test(book.id)) throw new Error('Invalid book identity');
  const encoder = new TextEncoder();
  const raw = exportFilename(book.title, book.author).slice(0, -3);
  let title = '';
  for (const character of raw) {
    if (encoder.encode(title + character).length > 120) break;
    title += character;
  }
  return (title || 'book') + '_' + book.id + '.md';
}
async function managedBlock(book: BookMetadata, highlights: Highlight[]): Promise<string> {
  if (!/^[a-f0-9]{64}$/.test(book.id)) throw new Error('Invalid book identity');
  const body = lf(highlightBody(highlights));
  return '<!-- minima-begin:v1:' + book.id + ':' + await checksum(body) + ' -->\n' + body + end;
}

export async function mergeNote(book: BookMetadata, highlights: Highlight[], existing: string | null): Promise<MergeResult> {
  const block = await managedBlock(book, highlights);
  if (existing === null) return { kind: 'created', content: noteHeader(book) + block + '\n' };
  const markers = [...existing.matchAll(marker)];
  if (markers.length !== 2) return { kind: 'conflict', code: 'invalid-markers', reason: 'Missing, duplicate or invalid Minima markers. Existing note was not changed.' };
  const [start, finish] = markers;
  const identity = begin.exec(start[0]);
  if (!identity || finish[0].trimEnd() !== end) {
    return { kind: 'conflict', code: 'invalid-markers', reason: 'Note belongs to another book or has invalid Minima markers.' };
  }
  if (identity[1] !== book.id) {
    return { kind: 'conflict', code: 'foreign-publication', reason: 'Note belongs to another book or has invalid Minima markers.' };
  }
  const startIndex = start.index!;
  const endIndex = finish.index!;
  const bodyStart = startIndex + start[0].length + 1;
  if (existing[startIndex + start[0].length] !== '\n' || bodyStart > endIndex) {
    return { kind: 'conflict', code: 'invalid-markers', reason: 'Invalid managed section.' };
  }
  if (await checksum(existing.slice(bodyStart, endIndex)) !== identity[2]) {
    return { kind: 'conflict', code: 'managed-region-edited', reason: 'The managed highlights were edited. Move manual changes outside the Minima markers before updating.' };
  }
  const eol = start[0].endsWith('\r') ? '\r\n' : '\n';
  const suffix = existing.slice(endIndex + finish[0].length - (finish[0].endsWith('\r') ? 1 : 0));
  const content = existing.slice(0, startIndex) + block.replace(/\n/g, eol) + suffix;
  return { kind: content === existing ? 'unchanged' : 'updated', content };
}
