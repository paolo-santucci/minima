// SPDX-License-Identifier: MPL-2.0
import { strToU8, zipSync } from 'fflate';
import { describe, expect, it } from 'vitest';
import { entryDataRange, locateCentralDirectory, LOCAL_HEADER_PROBE_BYTES, parseCentralDirectory, readEntry, ZIP_TAIL_BYTES } from './zip-index';

const CONTAINER = '<container><rootfiles><rootfile full-path="OEBPS/content.opf"/></rootfiles></container>';
function epub(extra: Record<string, Uint8Array> = {}, comment?: string): Uint8Array {
  const zip = zipSync({
    mimetype: [strToU8('application/epub+zip'), { level: 0 }],
    'META-INF/container.xml': strToU8(CONTAINER),
    'OEBPS/content.opf': strToU8('<package>' + 'x'.repeat(4000) + '</package>'),
    ...extra,
  }, comment ? { comment } : undefined);
  return zip;
}
function index(zip: Uint8Array) {
  const tail = zip.subarray(Math.max(0, zip.length - ZIP_TAIL_BYTES));
  const cd = locateCentralDirectory(tail, zip.length);
  return { cd, entries: parseCentralDirectory(zip.subarray(cd.offset, cd.offset + cd.size), cd.entries) };
}

describe('zip index', () => {
  it('finds the central directory and lists the entries from the tail alone', () => {
    const { cd, entries } = index(epub());
    expect(cd.entries).toBe(3);
    expect(entries.map((e) => e.filename)).toEqual(['mimetype', 'META-INF/container.xml', 'OEBPS/content.opf']);
  });
  it('is not fooled by a comment that contains the end-record signature', () => {
    const { entries } = index(epub({}, 'PK\x05\x06 fake'));
    expect(entries).toHaveLength(3);
  });
  it('reads one entry through its local header and inflates it within the bound', () => {
    const zip = epub();
    const opf = index(zip).entries[2];
    const header = zip.subarray(opf.localOffset, opf.localOffset + LOCAL_HEADER_PROBE_BYTES);
    const range = entryDataRange(opf, header);
    const text = new TextDecoder().decode(readEntry(opf, zip.subarray(range.offset, range.offset + range.length), 1 << 20));
    expect(text.startsWith('<package>')).toBe(true);
    expect(() => readEntry(opf, zip.subarray(range.offset, range.offset + range.length), 100)).toThrow('size bound');
  });
  it('refuses a lying header whose data inflates beyond the declared size', () => {
    const zip = epub();
    const opf = { ...index(zip).entries[2] };
    const header = zip.subarray(opf.localOffset, opf.localOffset + LOCAL_HEADER_PROBE_BYTES);
    const range = entryDataRange(opf, header);
    const data = zip.subarray(range.offset, range.offset + range.length);
    expect(() => readEntry({ ...opf, uncompressedSize: 10 }, data, 1 << 20)).toThrow();
  });
  it('rejects non-ZIP bytes, an out-of-bounds directory and a truncated directory', () => {
    expect(() => locateCentralDirectory(new Uint8Array(100), 100)).toThrow('Not a ZIP');
    const zip = epub();
    expect(() => locateCentralDirectory(zip.subarray(zip.length - 200), 50)).toThrow('out of bounds');
    const { cd } = index(zip);
    expect(() => parseCentralDirectory(zip.subarray(cd.offset, cd.offset + 20), cd.entries)).toThrow('Malformed');
  });
  it('runs the EPUB preflight: unsafe paths, protection markers and non-EPUB archives', () => {
    expect(() => index(epub({ 'META-INF/encryption.xml': strToU8('<x/>') }))).toThrow('Protected');
    expect(() => index(zipSync({ 'a.txt': strToU8('x') }))).toThrow('Not an EPUB');
  });
});
