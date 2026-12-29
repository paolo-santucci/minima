// SPDX-License-Identifier: MPL-2.0
/**
 * Export templates (spec OBS-010): parsing, validation when a template is
 * saved, and rendering with values for one book. Pure and independent of the
 * export destinations; callers supply the values and decide where output goes.
 */
import { exportStrings } from './export-strings';
import { sanitizeFileName } from './safe-path';

export type TemplateKind = 'note' | 'highlight' | 'canvas' | 'quote';
/** A title template names a file and is single-line; a body template is the file content. */
export type TemplateRole = 'title' | 'body';
export type TemplateValue = string | string[];
export type TemplateValues = Partial<Record<string, TemplateValue>>;

const SHARED = ['title', 'subtitle', 'authors', 'author', 'author_sort', 'year', 'published', 'publisher', 'language',
  'pages', 'genres', 'series', 'number', 'isbn', 'isbn13', 'minima_id', 'export_date'];
const ANNOTATION = ['note', 'chapter', 'highlight_id', 'created', 'minima_link'];
const PLACEHOLDERS: Record<TemplateKind, ReadonlySet<string>> = {
  note: new Set([...SHARED, 'cover', 'highlights']),
  // Without the export date, which would change every highlight of a note once a day.
  highlight: new Set(['highlight', ...ANNOTATION, ...SHARED.filter(name => name !== 'export_date')]),
  canvas: new Set([...SHARED, 'cover']),
  quote: new Set([...SHARED, 'quote', ...ANNOTATION]),
};
const LIST_PLACEHOLDERS = new Set(['authors', 'genres']);
const LINKABLE = new Set(['authors', 'genres', 'series', 'publisher', 'cover']);
/** Text of several lines, or an address, cannot be part of a file name. */
const BLOCK_PLACEHOLDERS = new Set(['highlights', 'quote', 'note', 'minima_link']);

/** The placeholder names a template of this kind accepts, for the Settings help list. */
export function placeholdersFor(kind: TemplateKind): string[] {
  return [...PLACEHOLDERS[kind]];
}

type Token = { text: string } | { name: string; link: boolean };
type Parsed = { tokens: Token[] } | { error: string };

function parse(source: string): Parsed {
  const tokens: Token[] = [];
  let text = '';
  let i = 0;
  while (i < source.length) {
    if (source.startsWith('\\{{', i)) { text += '{{'; i += 3; continue; }
    if (!source.startsWith('{{', i)) { text += source[i]; i += 1; continue; }
    const close = source.indexOf('}}', i + 2);
    if (close < 0) return { error: exportStrings.placeholderOpen };
    const [name, ...modifiers] = source.slice(i + 2, close).split('|').map((part) => part.trim());
    if (!/^[a-z0-9_]+$/.test(name)) return { error: exportStrings.placeholderUnknown(name) };
    if (modifiers.some((m) => m !== 'link') || modifiers.length > 1) return { error: exportStrings.modifierUnknown(name) };
    if (text) tokens.push({ text });
    text = '';
    tokens.push({ name, link: modifiers.length === 1 });
    i = close + 2;
  }
  if (text) tokens.push({ text });
  return { tokens };
}

/** Index range [start, end) of the YAML frontmatter lines, or null when there is none. */
function frontmatterLines(lines: string[]): [number, number] | null {
  if (lines[0]?.trimEnd() !== '---') return null;
  const end = lines.findIndex((line, index) => index > 0 && line.trimEnd() === '---');
  return end < 0 ? null : [1, end];
}

/**
 * Checks a template before it is saved.
 * @returns null when valid, otherwise a sentence for the inline error.
 */
export function validateTemplate(source: string, kind: TemplateKind, role: TemplateRole): string | null {
  if (role === 'title' && /[\r\n]/.test(source)) return exportStrings.titleOneLine;
  const lines = source.split('\n');
  const frontmatter = frontmatterLines(lines);
  let highlightLines = 0;
  for (const [index, line] of lines.entries()) {
    const parsed = parse(line);
    if ('error' in parsed) return parsed.error;
    for (const token of parsed.tokens) {
      if (!('name' in token)) continue;
      if (!PLACEHOLDERS[kind].has(token.name)) return exportStrings.placeholderUnknown(token.name);
      if (token.link && !LINKABLE.has(token.name)) return exportStrings.linkRefused(token.name);
      if (role === 'title' && BLOCK_PLACEHOLDERS.has(token.name)) return exportStrings.notInFileName(token.name);
      if (token.name !== 'highlights') continue;
      const inFrontmatter = frontmatter !== null && index >= frontmatter[0] && index < frontmatter[1];
      if (inFrontmatter || line.trim() !== '{{highlights}}') return exportStrings.highlightsAlone;
      highlightLines += 1;
    }
  }
  if (role === 'body' && kind === 'note' && highlightLines !== 1) return exportStrings.highlightsOnce;
  return null;
}

function yamlQuoted(value: string): string {
  return value.replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace(/[\x00-\x1f\x7f]+/g, ' ');
}

/** Item text for a wikilink: the characters that break a link or its anchor are removed. */
function linkText(item: string, placeholder: string): string {
  const name = placeholder === 'cover' ? item.slice(item.lastIndexOf('/') + 1) : item;
  return name.replace(/[[\]|#^\r\n]/g, '').trim();
}

function items(token: { name: string; link: boolean }, values: TemplateValues): string[] {
  const raw = values[token.name];
  const list = (Array.isArray(raw) ? raw : raw === undefined || raw === '' ? [] : [raw]).filter((item) => item !== '');
  if (!token.link) return list;
  return list.map((item) => linkText(item, token.name)).filter((item) => item !== '').map((item) => '[[' + item + ']]');
}

/** Text with its placeholders filled in and nothing escaped. @throws Error when it does not parse. */
export function renderText(source: string, values: TemplateValues): string {
  const parsed = parse(source);
  if ('error' in parsed) throw new Error(parsed.error);
  return parsed.tokens.map(token => 'text' in token ? token.text : items(token, values).join(', ')).join('');
}

/** Whole-value list placeholder in frontmatter, e.g. "authors: {{authors|link}}". */
const LIST_LINE = /^(\s*[A-Za-z0-9_-]+:\s*)\{\{\s*(authors|genres)\s*(\|\s*link\s*)?\}\}\s*$/;

/**
 * Renders a template that already passed {@link validateTemplate}.
 *
 * Context decides escaping: a frontmatter value is escaped for a YAML
 * double-quoted string, a body value neutralizes Minima markers (OBS-006), and
 * a title becomes a file-name stem (OBS-001), empty when nothing usable remains.
 * A list placeholder that is a whole frontmatter value becomes a YAML block
 * sequence ("[]" when empty); anywhere else its items are joined with ", ".
 *
 * @throws Error when the template does not parse; callers validate first.
 */
export function renderTemplate(source: string, role: TemplateRole, values: TemplateValues): string {
  const lines = source.split('\n');
  const frontmatter = frontmatterLines(lines);
  const out: string[] = [];
  for (const [index, line] of lines.entries()) {
    const inFrontmatter = frontmatter !== null && index >= frontmatter[0] && index < frontmatter[1];
    const listLine = inFrontmatter ? LIST_LINE.exec(line) : null;
    if (listLine) {
      const list = items({ name: listLine[2], link: listLine[3] !== undefined }, values);
      out.push(list.length === 0 ? listLine[1].trimEnd() + ' []' : listLine[1].trimEnd(), ...(list.length === 0 ? [] : list.map((item) => '  - "' + yamlQuoted(item) + '"')));
      continue;
    }
    // The managed block starts at the line's first column, whatever the indentation around its placeholder.
    if (line.trim() === '{{highlights}}') { out.push(String(values.highlights ?? '')); continue; }
    const parsed = parse(line);
    if ('error' in parsed) throw new Error(parsed.error);
    out.push(parsed.tokens.map((token) => {
      if ('text' in token) return token.text;
      const joined = items(token, values).join(', ');
      if (inFrontmatter) return yamlQuoted(joined);
      if (role === 'body') return joined.replace(/<!--\s*minima-/gi, '&lt;!-- minima-');
      return joined;
    }).join(''));
  }
  const rendered = out.join('\n');
  return role === 'title' ? sanitizeFileName(rendered) : rendered;
}

