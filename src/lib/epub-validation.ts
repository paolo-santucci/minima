/* SPDX-License-Identifier: MPL-2.0 */
import { BlobReader, TextWriter, ZipReader } from '@zip.js/zip.js';
const MAX_FILE = 50 * 1024 * 1024;
const MAX_EXPANDED = 200 * 1024 * 1024;
const MAX_ENTRY = 32 * 1024 * 1024;

/**
 * A protection marker (an encrypted entry, `encryption.xml`, `rights.xml` or
 * `license.lcpl`) was found. A typed signal so a caller can tell a protected
 * book from a malformed one without reading the message. Entries are checked in
 * archive order: an unsafe or duplicate name listed before the marker is reported
 * as that plain error instead. Both refuse the book.
 */
export class ProtectedPublicationError extends Error {
  constructor() {
    super('Protected or obfuscated EPUB: not supported by this PoC');
    this.name = 'ProtectedPublicationError';
  }
}

export function validateEntries(entries: { filename: string; uncompressedSize: number; encrypted?: boolean }[]) {
  if (entries.length > 5000) throw new Error('Too many ZIP entries');
  let total = 0;
  const seen = new Set<string>();
  // Names that differ only in case collide on case-insensitive file systems and in some readers.
  const seenFolded = new Set<string>();
  for (const e of entries) {
    if (e.filename.startsWith('/') || e.filename.includes('\\') || e.filename.split('/').includes('..') || seen.has(e.filename) || seenFolded.has(e.filename.toLowerCase()))
      throw new Error('Unsafe or duplicate ZIP path');
    seen.add(e.filename);
    seenFolded.add(e.filename.toLowerCase());
    if (e.encrypted || /(^|\/)(encryption\.xml|rights\.xml|license\.lcpl)$/i.test(e.filename))
      throw new ProtectedPublicationError();
    if (!Number.isSafeInteger(e.uncompressedSize) || e.uncompressedSize < 0 || e.uncompressedSize > MAX_ENTRY)
      throw new Error('ZIP entry exceeds safety limits');
    total += e.uncompressedSize;
    if (total > MAX_EXPANDED) throw new Error('Expanded EPUB exceeds safety limits');
  }
  if (!seen.has('mimetype') || !seen.has('META-INF/container.xml')) throw new Error('Not an EPUB publication');
}
export async function validateEpub(file: File) {
  if (!/\.epub$/i.test(file.name) || !file.size || file.size > MAX_FILE) throw new Error('Choose an EPUB file smaller than 50 MiB');
  const zip = new ZipReader(new BlobReader(file), { useWebWorkers: false });
  try {
    const entries = await zip.getEntries();
    validateEntries(entries);
    const mime = entries.find(e => e.filename === 'mimetype');
    if (!mime || mime.directory || !mime.getData || mime.uncompressedSize !== 20 || await mime.getData(new TextWriter()) !== 'application/epub+zip')
      throw new Error('Invalid EPUB mimetype');
  } finally { await zip.close(); }
}
