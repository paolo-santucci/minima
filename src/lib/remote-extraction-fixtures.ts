// SPDX-License-Identifier: MPL-2.0
/**
 * Test fixtures for remote extraction: tiny real EPUB archives built with fflate,
 * a way to forge their central directory, and a scripted file server that
 * records every request it is asked for. Not imported by the application.
 */
import { strToU8, zipSync, type Zippable } from 'fflate';
import type { ExtractionPorts, PortReply, RangeAnswer } from './remote-extraction';

export const CONTAINER_XML =
  '<?xml version="1.0"?><container><rootfiles><rootfile full-path="OEBPS/content.opf"/></rootfiles></container>';

/** A PNG signature followed by `extra` filler bytes: recognised by its leading bytes only. */
export function png(extra: number): Uint8Array {
  const out = new Uint8Array(8 + extra).fill(7);
  out.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  return out;
}

export function jpeg(extra: number): Uint8Array {
  const out = new Uint8Array(3 + extra).fill(9);
  out.set([0xff, 0xd8, 0xff]);
  return out;
}

export function webp(extra: number): Uint8Array {
  const out = new Uint8Array(12 + extra).fill(5);
  out.set([0x52, 0x49, 0x46, 0x46, 0, 0, 0, 0, 0x57, 0x45, 0x42, 0x50]);
  return out;
}

export interface EpubOptions {
  title?: string | null;
  authors?: string[];
  /** Declared in the package as `schema:numberOfPages`. */
  declaredPages?: number;
  seriesIndex?: string;
  cover?: Uint8Array | null;
  /** Page-list entries of the navigation document; `null` for no navigation document. */
  navPages?: number | null;
  /** The navigation document's literal text, replacing the generated one. */
  navText?: string;
  /** Extra archive members, e.g. protection markers or hostile names. */
  extra?: Zippable;
  /** Tiny stored members that enlarge the central directory beyond the 64 KiB tail. */
  filler?: number;
}

function packageXml(options: EpubOptions): string {
  const title = options.title === null ? '' : `<dc:title>${options.title ?? 'A Book'}</dc:title>`;
  const authors = (options.authors ?? ['An Author']).map((name) => `<dc:creator>${name}</dc:creator>`).join('');
  const pages = options.declaredPages === undefined ? '' : `<meta property="schema:numberOfPages">${options.declaredPages}</meta>`;
  const series =
    options.seriesIndex === undefined
      ? ''
      : `<meta name="calibre:series" content="Saga"/><meta name="calibre:series_index" content="${options.seriesIndex}"/>`;
  const cover = options.cover ? '<item id="c" href="images/cover.bin" properties="cover-image" media-type="image/png"/>' : '';
  const nav = options.navPages !== undefined && options.navPages !== null ? '<item id="n" href="nav.xhtml" properties="nav" media-type="application/xhtml+xml"/>' : '';
  return (
    '<package xmlns="http://www.idpf.org/2007/opf" version="3.0"><metadata xmlns:dc="http://purl.org/dc/elements/1.1/">' +
    `${title}${authors}<dc:language>en</dc:language>${pages}${series}</metadata><manifest>${cover}${nav}</manifest></package>`
  );
}

function navXml(pages: number): string {
  const items = Array.from({ length: pages }, (_, i) => `<li><a href="p${i}.xhtml">${i + 1}</a></li>`).join('');
  return `<html xmlns:epub="http://www.idpf.org/2007/ops"><body><nav epub:type="page-list"><ol>${items}</ol></nav></body></html>`;
}

/** A small, valid EPUB 3 archive; every member is a real ZIP entry with a real local header. */
export function buildEpub(options: EpubOptions = {}): Uint8Array {
  const members: Zippable = {
    mimetype: [strToU8('application/epub+zip'), { level: 0 }],
    'META-INF/container.xml': strToU8(CONTAINER_XML),
    'OEBPS/content.opf': strToU8(packageXml(options)),
  };
  if (options.navPages !== undefined && options.navPages !== null) {
    members['OEBPS/nav.xhtml'] = strToU8(options.navText ?? navXml(options.navPages));
  }
  if (options.cover) members['OEBPS/images/cover.bin'] = [options.cover, { level: 0 }];
  for (let i = 0; i < (options.filler ?? 0); i++) {
    members[`OEBPS/text/part-${String(i).padStart(5, '0')}-${'x'.repeat(48)}.xhtml`] = [strToU8('x'), { level: 0 }];
  }
  return zipSync({ ...members, ...options.extra });
}

export interface EntryFields {
  compressedSize: number;
  uncompressedSize: number;
  localOffset: number;
}

/**
 * Forges the central directory record of one member (the archive must have no
 * comment): the local header and data are untouched, so a reader that trusts the
 * directory is the one that is lied to.
 */
export function forgeEntry(zip: Uint8Array, filename: string, fields: Partial<EntryFields>): Uint8Array {
  const out = zip.slice();
  const view = new DataView(out.buffer);
  const eocd = out.length - 22;
  let at = view.getUint32(eocd + 16, true);
  for (let n = view.getUint16(eocd + 10, true); n > 0; n--) {
    const name = new TextDecoder().decode(out.subarray(at + 46, at + 46 + view.getUint16(at + 28, true)));
    if (name === filename) {
      if (fields.compressedSize !== undefined) view.setUint32(at + 20, fields.compressedSize, true);
      if (fields.uncompressedSize !== undefined) view.setUint32(at + 24, fields.uncompressedSize, true);
      if (fields.localOffset !== undefined) view.setUint32(at + 42, fields.localOffset, true);
      return out;
    }
    at += 46 + view.getUint16(at + 28, true) + view.getUint16(at + 30, true) + view.getUint16(at + 32, true);
  }
  throw new Error(`no central directory record for ${filename}`);
}

/** Where a member's local header and data lie, read straight from the archive's own records. */
export function locate(zip: Uint8Array, filename: string): { header: number; data: number; length: number } {
  const view = new DataView(zip.buffer, zip.byteOffset, zip.byteLength);
  const eocd = zip.length - 22;
  let at = view.getUint32(eocd + 16, true);
  for (let n = view.getUint16(eocd + 10, true); n > 0; n--) {
    const nameLength = view.getUint16(at + 28, true);
    const name = new TextDecoder().decode(zip.subarray(at + 46, at + 46 + nameLength));
    if (name === filename) {
      const header = view.getUint32(at + 42, true);
      return {
        header,
        data: header + 30 + view.getUint16(header + 26, true) + view.getUint16(header + 28, true),
        length: view.getUint32(at + 20, true),
      };
    }
    at += 46 + nameLength + view.getUint16(at + 30, true) + view.getUint16(at + 32, true);
  }
  throw new Error(`no member ${filename}`);
}

export type Call =
  | { kind: 'range'; offset: number; length: number }
  | { kind: 'download'; maxBytes: number };

export interface ServerScript {
  /** The size the listing recorded; defaults to the real size. */
  listedSize?: number;
  /** Overrides the n-th (0-based) ranged answer. */
  range?: (index: number, offset: number, length: number) => PortReply<RangeAnswer> | undefined;
  download?: () => PortReply<{ size: number; bytes: Uint8Array }> | undefined;
}

export interface ScriptedServer extends ExtractionPorts {
  calls: Call[];
  ranges(): Extract<Call, { kind: 'range' }>[];
}

/** A provider serving `bytes`, answering exactly the slice asked for, and logging every request. */
export function serve(bytes: Uint8Array, script: ServerScript = {}): ScriptedServer {
  const calls: Call[] = [];
  const listed = script.listedSize ?? bytes.length;
  return {
    calls,
    ranges: () => calls.filter((call): call is Extract<Call, { kind: 'range' }> => call.kind === 'range'),
    async readRange(offset, length) {
      const index = calls.filter((call) => call.kind === 'range').length;
      calls.push({ kind: 'range', offset, length });
      return (
        script.range?.(index, offset, length) ?? {
          ok: true,
          value: { status: 'partial', bytes: bytes.slice(offset, offset + length), totalSize: listed },
        }
      );
    },
    async download(maxBytes) {
      calls.push({ kind: 'download', maxBytes });
      return script.download?.() ?? { ok: true, value: { size: bytes.length, bytes: bytes.slice() } };
    },
  };
}
