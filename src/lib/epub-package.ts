// SPDX-License-Identifier: MPL-2.0
/**
 * Catalog metadata from an EPUB's package document (spec LIB-003, LIB-009).
 *
 * The XML is untrusted. The reader below is deliberately small: it refuses any
 * "<!" declaration other than comments and CDATA, so there is no DTD, no
 * entity definition and no external reference to resolve; only the five
 * predefined entities and numeric references are decoded. Depth and node
 * counts are bounded. All extracted values are plain text.
 */
import { pickIsbns } from './isbn';
import { truncateUtf8 } from './safe-path';

const MAX_DEPTH = 64;
const MAX_NODES = 20000;
const MAX_FIELD_BYTES = 1024;
const MAX_SUBJECTS = 32;
/** The native catalog holds at most this many authors (materialization_store.rs MAX_V2_AUTHORS). */
const MAX_AUTHORS = 32;
/** A start tag longer than this is refused: no real package element needs it. */
const MAX_TAG_LENGTH = 8 * 1024;

interface XmlNode {
  name: string;
  attrs: Record<string, string>;
  children: XmlNode[];
  text: string;
}

function decodeEntities(text: string): string {
  return text.replace(/&(#x[0-9a-fA-F]+|#\d+|lt|gt|amp|quot|apos);/g, (whole, body: string) => {
    if (body === 'lt') return '<';
    if (body === 'gt') return '>';
    if (body === 'amp') return '&';
    if (body === 'quot') return '"';
    if (body === 'apos') return "'";
    const code = body[1] === 'x' ? parseInt(body.slice(2), 16) : parseInt(body.slice(1), 10);
    return code > 0 && code <= 0x10ffff && !(code >= 0xd800 && code <= 0xdfff) ? String.fromCodePoint(code) : whole;
  });
}

/**
 * The `name="value"` / `name='value'` pairs of a start tag's attribute text, in one
 * left-to-right pass. A name is a run of characters other than whitespace, "=",
 * "/" and ">"; it counts only when "=" and a quoted value follow, and anything
 * else is skipped, so the scan never backtracks.
 */
function parseAttributes(source: string): Record<string, string> {
  const attrs: Record<string, string> = {};
  const isSeparator = (c: string) => c === '=' || c === '/' || c === '>' || /\s/.test(c);
  let i = 0;
  while (i < source.length) {
    if (isSeparator(source[i])) { i++; continue; }
    let end = i;
    while (end < source.length && !isSeparator(source[end])) end++;
    let at = end;
    while (at < source.length && /\s/.test(source[at])) at++;
    if (source[at] !== '=') { i = end; continue; }
    at++;
    while (at < source.length && /\s/.test(source[at])) at++;
    const quote = source[at];
    const close = quote === '"' || quote === "'" ? source.indexOf(quote, at + 1) : -1;
    if (close < 0) { i = end; continue; }
    attrs[source.slice(i, end)] = decodeEntities(source.slice(at + 1, close));
    i = close + 1;
  }
  return attrs;
}

function parseXml(xml: string): XmlNode {
  const root: XmlNode = { name: '#root', attrs: {}, children: [], text: '' };
  const stack = [root];
  let nodes = 0;
  let i = 0;
  while (i < xml.length) {
    const lt = xml.indexOf('<', i);
    const current = stack[stack.length - 1];
    current.text += decodeEntities(xml.slice(i, lt < 0 ? xml.length : lt));
    if (lt < 0) break;
    if (xml.startsWith('<!--', lt)) {
      const end = xml.indexOf('-->', lt + 4);
      if (end < 0) throw new Error('Malformed XML');
      i = end + 3;
    } else if (xml.startsWith('<![CDATA[', lt)) {
      const end = xml.indexOf(']]>', lt + 9);
      if (end < 0) throw new Error('Malformed XML');
      current.text += xml.slice(lt + 9, end);
      i = end + 3;
    } else if (xml.startsWith('<?', lt)) {
      const end = xml.indexOf('?>', lt + 2);
      if (end < 0) throw new Error('Malformed XML');
      i = end + 2;
    } else if (xml.startsWith('<!', lt)) {
      throw new Error('XML declarations are not allowed');
    } else if (xml.startsWith('</', lt)) {
      const end = xml.indexOf('>', lt);
      if (end < 0 || stack.length < 2 || xml.slice(lt + 2, end).trim() !== current.name) throw new Error('Malformed XML');
      stack.pop();
      i = end + 1;
    } else {
      let end = lt + 1;
      let quote = '';
      for (; end < xml.length; end++) {
        if (end - lt > MAX_TAG_LENGTH) throw new Error('Malformed XML');
        const c = xml[end];
        if (quote) { if (c === quote) quote = ''; } else if (c === '"' || c === "'") quote = c; else if (c === '>') break;
      }
      if (end >= xml.length) throw new Error('Malformed XML');
      const selfClosing = xml[end - 1] === '/';
      const inner = xml.slice(lt + 1, selfClosing ? end - 1 : end);
      const name = /^[^\s/>]+/.exec(inner)?.[0];
      if (!name) throw new Error('Malformed XML');
      const attrs = parseAttributes(inner.slice(name.length));
      const node: XmlNode = { name, attrs, children: [], text: '' };
      if (++nodes > MAX_NODES) throw new Error('XML has too many elements');
      current.children.push(node);
      if (!selfClosing) {
        stack.push(node);
        if (stack.length > MAX_DEPTH) throw new Error('XML is nested too deeply');
      }
      i = end + 1;
    }
  }
  if (stack.length !== 1) throw new Error('Malformed XML');
  return root;
}

const local = (name: string) => name.slice(name.indexOf(':') + 1);
/** An attribute by its local name, so "opf:file-as" and "file-as" both match. */
const attr = (node: XmlNode, name: string): string | undefined => {
  for (const key in node.attrs) if (local(key) === name) return node.attrs[key];
  return undefined;
};
function all(node: XmlNode, name: string): XmlNode[] {
  return node.children.flatMap((child) => [...(local(child.name) === name ? [child] : []), ...all(child, name)]);
}
const clean = (text: string) => truncateUtf8(text.replace(/[\x00-\x1f\x7f]+/g, ' ').replace(/\s+/g, ' ').trim(), MAX_FIELD_BYTES);

export interface PackageMetadata {
  title: string;
  subtitle: string | null;
  titleSort: string;
  authors: { name: string; sort: string }[];
  published: string | null;
  series: string | null;
  seriesIndex: number | null;
  publisher: string | null;
  language: string | null;
  isbn10: string | null;
  isbn13: string | null;
  subjects: string[];
  /** The page count the EPUB declares, or null; see {@link countPageList}. */
  pages: number | null;
  /** Cover image path inside the ZIP, relative to its root, or null. */
  coverPath: string | null;
  /** Navigation document path inside the ZIP, for {@link countPageList}, or null. */
  navPath: string | null;
}

/** "Umberto Eco" becomes "Eco, Umberto": the last whitespace-separated token leads. */
function deriveSortName(name: string): string {
  const parts = name.split(/\s+/);
  return parts.length < 2 ? name : parts[parts.length - 1] + ', ' + parts.slice(0, -1).join(' ');
}

/** Resolves a manifest href against the package document, refusing paths that leave the ZIP root. */
function resolveInZip(opfPath: string, href: string): string | null {
  let decoded: string;
  try { decoded = decodeURIComponent(href.split('#')[0]); } catch { return null; }
  if (decoded === '' || decoded.startsWith('/') || decoded.includes('\\') || /^[a-z][a-z0-9+.-]*:/i.test(decoded)) return null;
  const stack = opfPath.split('/').slice(0, -1);
  for (const part of decoded.split('/')) {
    if (part === '..') { if (stack.pop() === undefined) return null; } else if (part !== '.' && part !== '') stack.push(part);
  }
  return stack.join('/');
}

/**
 * Finds the package document path in META-INF/container.xml.
 * @throws Error when the XML is malformed or names no usable rootfile
 */
export function parseContainer(xml: string): string {
  const rootfile = all(parseXml(xml), 'rootfile').find((node) => attr(node, 'full-path'));
  const path = rootfile ? resolveInZip('x', attr(rootfile, 'full-path') ?? '') : null;
  if (!path) throw new Error('The EPUB names no package document');
  return path;
}

/** Normalizes a declared date to YYYY, YYYY-MM or YYYY-MM-DD, or null. */
function normalizeDate(raw: string | undefined): string | null {
  const m = /^\s*(\d{4})(?:-(\d{2})(?:-(\d{2}))?)?/.exec(raw ?? '');
  if (!m) return null;
  const [, year, month, day] = m;
  if (month === undefined) return year;
  if (Number(month) < 1 || Number(month) > 12) return null;
  if (day === undefined) return `${year}-${month}`;
  // A date the calendar does not have would be refused by the journal.
  const last = new Date(Date.UTC(Number(year), Number(month), 0)).getUTCDate();
  return Number(day) >= 1 && Number(day) <= last ? `${year}-${month}-${day}` : null;
}

/**
 * Extracts catalog metadata from a package document (OPF), for EPUB 2, EPUB 3
 * and Calibre-written files.
 *
 * @param opfPath the document's own path in the ZIP, to resolve the cover and navigation hrefs
 * @throws Error when the XML is malformed or is not a package document
 */
export function parsePackage(xml: string, opfPath: string): PackageMetadata {
  const pkg = all(parseXml(xml), 'package')[0];
  if (!pkg) throw new Error('Not a package document');
  const metas = all(pkg, 'meta');
  const text = (node: XmlNode) => clean(node.text);
  // Refinements indexed once by target and property, so each lookup below is O(1) however many exist.
  const refined = new Map<string, string[]>();
  for (const m of metas) {
    const target = attr(m, 'refines');
    const property = attr(m, 'property');
    const value = text(m);
    if (target === undefined || property === undefined || value === '') continue;
    const key = target + '\n' + property;
    const list = refined.get(key);
    if (list) list.push(value); else refined.set(key, [value]);
  }
  const refinements = (id: string | undefined, property: string): string[] =>
    id === undefined ? [] : refined.get('#' + id + '\n' + property) ?? [];
  const calibre = (name: string) => clean(metas.find((m) => attr(m, 'name') === name)?.attrs.content ?? '');
  const elements = (name: string) => all(pkg, name).filter((n) => text(n) !== '');

  const titles = elements('title');
  const isSubtitle = (n: XmlNode) => refinements(attr(n, 'id'), 'title-type').includes('subtitle');
  const main = titles.find((n) => !isSubtitle(n)) ?? titles[0];
  const title = main ? text(main) : '';
  const subtitleNode = titles.find((n) => n !== main && isSubtitle(n));
  const titleSort = calibre('calibre:title_sort') || (main ? refinements(attr(main, 'id'), 'file-as')[0] ?? clean(attr(main, 'file-as') ?? '') : '') || title;

  const authors = elements('creator').slice(0, MAX_AUTHORS).map((n) => {
    const name = text(n);
    return { name, sort: refinements(attr(n, 'id'), 'file-as')[0] ?? (clean(attr(n, 'file-as') ?? '') || deriveSortName(name)) };
  });

  const dates = elements('date');
  const published = normalizeDate(text((dates.find((n) => attr(n, 'event') === 'publication') ?? dates[0]) ?? { text: '' } as XmlNode));

  const collection = metas.find((m) => attr(m, 'property') === 'belongs-to-collection' && refinements(attr(m, 'id'), 'collection-type').includes('series'));
  const series = (collection ? text(collection) : calibre('calibre:series')) || null;
  const indexText = collection ? refinements(attr(collection, 'id'), 'group-position')[0] ?? '' : calibre('calibre:series_index');
  const seriesIndex = indexText !== '' && Number.isFinite(Number(indexText)) ? Number(indexText) : null;

  const { isbn10, isbn13 } = pickIsbns(elements('identifier').map(text));
  const subjects = [...new Set(elements('subject').map(text))].slice(0, MAX_SUBJECTS);
  const declaredPages = metas.find((m) => attr(m, 'property') === 'schema:numberOfPages');
  const pages = declaredPages && /^\d{1,7}$/.test(text(declaredPages)) ? Number(text(declaredPages)) : null;

  const manifest = all(pkg, 'item');
  const coverId = metas.find((m) => attr(m, 'name') === 'cover')?.attrs.content;
  const cover = manifest.find((i) => (attr(i, 'properties') ?? '').split(/\s+/).includes('cover-image')) ?? manifest.find((i) => coverId !== undefined && attr(i, 'id') === coverId);
  const nav = manifest.find((i) => (attr(i, 'properties') ?? '').split(/\s+/).includes('nav')) ?? manifest.find((i) => attr(i, 'media-type') === 'application/x-dtbncx+xml');
  const href = (item: XmlNode | undefined) => (item && attr(item, 'href') ? resolveInZip(opfPath, attr(item, 'href') ?? '') : null);

  return {
    title, subtitle: subtitleNode ? text(subtitleNode) : null, titleSort, authors, published, series, seriesIndex,
    publisher: elements('publisher').map(text)[0] ?? null, language: elements('language').map(text)[0] ?? null,
    isbn10, isbn13, subjects, pages, coverPath: href(cover), navPath: href(nav),
  };
}

/**
 * Counts the entries of the navigation document's page list (EPUB 3 "page-list" nav or
 * EPUB 2 NCX pageList), the fallback for LIB-003 "pages". Returns null when it has none.
 */
export function countPageList(navXml: string): number | null {
  const root = parseXml(navXml);
  const nav = all(root, 'nav').find((n) => (attr(n, 'type') ?? '').split(/\s+/).includes('page-list'));
  const count = nav ? all(nav, 'a').length : all(all(root, 'pageList')[0] ?? { name: '', attrs: {}, children: [], text: '' }, 'pageTarget').length;
  return count > 0 ? count : null;
}
