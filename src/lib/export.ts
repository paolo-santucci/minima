/* SPDX-License-Identifier: MPL-2.0 */
import type { Highlight } from './model';
const inline = (s: string) => s.replace(/[\r\n]+/g, ' ').replace(/[\\`*_{}\[\]<>#!|]/g, '\\$&');
export function highlightBody(highlights: readonly Highlight[]): string {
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
export function downloadNote(content: string, filename: string) {
  const blob = new Blob([content], { type: 'text/markdown;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url; anchor.download = filename;
  anchor.click();
  setTimeout(() => URL.revokeObjectURL(url), 30000);
}
