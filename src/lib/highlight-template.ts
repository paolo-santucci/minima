// SPDX-License-Identifier: MPL-2.0
/**
 * The template of one highlight inside a book note (spec OBS-016). Two rules go beyond the other
 * templates: a line that starts with a quote prefix repeats it on every line of its values, so a
 * callout holds a passage of any length; and a section, `{{#note}}` to `{{/note}}`, is left out when
 * its value is empty.
 */
import { exportStrings } from './export-strings';
import { placeholdersFor, renderText, validateTemplate, type TemplateValues } from './export-template';

const SECTION = /^\s*\{\{\s*([#/])\s*([a-z0-9_]+)\s*\}\}\s*$/;
const INLINE_SECTION = /\{\{\s*([#/]\s*[^}\s]*)/;
const QUOTE_PREFIX = /^\s*(?:>\s*)+/;

interface TemplateLine { readonly text: string; /** The sections the line is in. */ readonly sections: readonly string[] }

/** The lines of a template without those that open or close a section, or what is wrong with its sections. */
function linesOf(template: string): TemplateLine[] | { error: string } {
  const lines: TemplateLine[] = [];
  const open: string[] = [];
  for (const text of template.split(/\r?\n/)) {
    const section = SECTION.exec(text);
    if (!section) {
      const inline = INLINE_SECTION.exec(text.replaceAll('\\{{', ''));
      if (inline) return { error: exportStrings.sectionAlone(inline[1]) };
      lines.push({ text, sections: [...open] });
      continue;
    }
    const [, mark, name] = section;
    if (!placeholdersFor('highlight').includes(name)) return { error: exportStrings.placeholderUnknown(name) };
    if (mark === '#') open.push(name);
    else if (open.at(-1) === name) open.pop();
    else return { error: open.includes(name) ? exportStrings.sectionNotClosed(open.at(-1)!) : exportStrings.sectionNotOpen(name) };
  }
  return open.length > 0 ? { error: exportStrings.sectionNotClosed(open.at(-1)!) } : lines;
}

/**
 * Checks the template before it is saved.
 * @returns null when valid, otherwise a sentence for the inline error.
 */
export function validateHighlightTemplate(template: string): string | null {
  const lines = linesOf(template);
  if ('error' in lines) return lines.error;
  const text = lines.map(line => line.text).join('\n');
  const refused = validateTemplate(text, 'highlight', 'body');
  if (refused) return refused;
  return /\{\{\s*highlight\s*\}\}/.test(text.replaceAll('\\{{', '')) ? null : exportStrings.highlightNeeded;
}

/**
 * The lines of one highlight, for a template that passed {@link validateHighlightTemplate}. Nothing
 * in them reads as a marker of the managed section (OBS-006). The caller separates highlights, so
 * empty lines at the end of the template are dropped.
 *
 * @throws Error when the template does not parse; callers validate first.
 */
export function renderHighlight(template: string, values: TemplateValues): string[] {
  const lines = linesOf(template);
  if ('error' in lines) throw new Error(lines.error);
  const shown = lines.filter(line => line.sections.every(name => values[name] !== undefined && values[name].length > 0));
  while (shown.at(-1)?.text.trim() === '') shown.pop();
  return shown.flatMap(({ text }) => {
    const prefix = QUOTE_PREFIX.exec(text)?.[0] ?? '';
    const [first, ...others] = renderText(text, values).replace(/<!--\s*minima-/gi, '&lt;!-- minima-').split(/\r?\n/);
    return [first, ...others.map(line => prefix + line)];
  });
}
