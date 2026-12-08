/* SPDX-License-Identifier: MPL-2.0 */
import type { BookMetadata, Highlight } from './model';
const inline = (s: string) => s.replace(/[\r\n]+/g, ' ').replace(/[\\`*_{}\[\]<>#!|]/g, '\\$&');
export function highlightBody(highlights: Highlight[]): string {
  const sorted = [...highlights].sort((a,b) => a.section-b.section || a.offset-b.offset || a.id.localeCompare(b.id));
  const lines: string[] = [];
  let section = -1;
  for (const h of sorted) {
    if (section !== h.section) {
      section = h.section;
      lines.push('## ' + inline(h.chapter), '');
    }
    lines.push('<!-- minima:' + h.id + ' -->', ...h.text.split(/\r?\n/).map(x => '> ' + x), '');
    if (h.note) lines.push(h.note.replace(/<!--\s*minima-/gi, '&lt;!-- minima-'), '');
  }
  return lines.join('\n') + '\n';
}
export function noteHeader(book: Pick<BookMetadata, 'id'|'title'|'author'>): string {
  return ['---', 'title: ' + JSON.stringify(book.title), 'author: ' + JSON.stringify(book.author), 'minima_id: ' + JSON.stringify(book.id), 'type: book', '---', '', '# ' + inline(book.title), '', ''].join('\n');
}
export function markdown(book: Pick<BookMetadata, 'id'|'title'|'author'>, highlights: Highlight[]) {
  return noteHeader(book) + highlightBody(highlights);
}
export function exportFilename(title: string, author: string) {
  return ((title + (author ? ' - ' + author : '')).replace(/[<>:"/\\|?*\u0000-\u001f]/g, '_').replace(/\s+/g, '_').replace(/[. ]+$/g, '').slice(0, 120) || 'book') + '.md';
}
export function downloadNote(content: string, filename: string) {
  const blob = new Blob([content], { type: 'text/markdown;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url; anchor.download = filename;
  anchor.click();
  setTimeout(() => URL.revokeObjectURL(url), 30000);
}
