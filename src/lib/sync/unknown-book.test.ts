/* SPDX-License-Identifier: MPL-2.0 */
import { describe, expect, it, vi } from 'vitest';
import { strToU8, zipSync } from 'fflate';
import { ReaderSessionGate } from './inactive-highlights';
import type { BookValue } from './journal';
import { createUnknownBook, type UnknownBook } from './unknown-book';

const bookId = 'a'.repeat(64);
const LEASE = '11111111-1111-4111-8111-111111111111';

function epub(title: string): ArrayBuffer {
  return new Uint8Array(zipSync({
    mimetype: [strToU8('application/epub+zip'), { level: 0 }],
    'META-INF/container.xml': strToU8('<?xml version="1.0"?><container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container"><rootfiles><rootfile full-path="book.opf" media-type="application/oebps-package+xml"/></rootfiles></container>'),
    'book.opf': strToU8(`<?xml version="1.0"?><package xmlns="http://www.idpf.org/2007/opf" version="3.0"><metadata xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:title>${title}</dc:title><dc:creator>Umberto Eco</dc:creator></metadata><manifest/><spine/></package>`),
  })).slice().buffer;
}

function fixture(options: { created?: boolean; releaseFails?: boolean; current?: boolean; bytes?: ArrayBuffer } = {}) {
  const bytes = options.bytes ?? epub('Il nome della rosa');
  const createBook = vi.fn(async (_id: string, _value: BookValue, _bytes: ArrayBuffer) => options.created ?? true);
  const releaseBookLease = vi.fn(async () => {
    if (options.releaseFails) throw new Error('release failed');
    return { released: true };
  });
  const ports = {
    gate: new ReaderSessionGate(),
    leases: { acquireBookLease: async () => ({ kind: 'acquired' as const, leaseId: LEASE }), releaseBookLease },
    journal: { createBook },
  };
  const book: UnknownBook = {
    bookId, bytes,
    source: { path: 'Eco/rose.epub', revision: 'r1', size: bytes.byteLength },
    isCurrent: () => options.current ?? true,
  };
  return { ports, book, createBook, releaseBookLease };
}

describe('unknown book', () => {
  it('journals the metadata and source read from the bytes, under the lease', async () => {
    const f = fixture();
    expect(await createUnknownBook(f.ports, f.book)).toEqual({ kind: 'created' });
    expect(f.createBook).toHaveBeenCalledWith(bookId, expect.objectContaining({
      title: 'Il nome della rosa', author: 'Umberto Eco', filename: 'rose.epub',
      sources: [{ path: 'Eco/rose.epub', revision: 'r1', size: f.book.bytes.byteLength }],
    }), f.book.bytes, f.book.isCurrent);
    expect(f.releaseBookLease).toHaveBeenCalledTimes(1);
  });

  it('falls back to the file name when the package cannot be read', async () => {
    const bytes = new Uint8Array(zipSync({ mimetype: [strToU8('application/epub+zip'), { level: 0 }] })).slice().buffer;
    const f = fixture({ bytes });
    await createUnknownBook(f.ports, f.book);
    expect(f.createBook).toHaveBeenCalledWith(bookId,
      expect.objectContaining({ title: 'rose', author: '', filename: 'rose.epub' }), bytes, f.book.isCurrent);
  });

  it('defers when nothing was written', async () => {
    const f = fixture({ created: false });
    expect(await createUnknownBook(f.ports, f.book)).toEqual({ kind: 'deferred', reason: 'contention' });
    expect(f.releaseBookLease).toHaveBeenCalledTimes(1);
  });

  it('writes nothing once the flow was dismissed', async () => {
    const f = fixture({ current: false });
    expect(await createUnknownBook(f.ports, f.book)).toEqual({ kind: 'refused', reason: 'cancelled' });
    expect(f.createBook).not.toHaveBeenCalled();
  });

  it('keeps a committed book when the lease release fails', async () => {
    const f = fixture({ releaseFails: true });
    expect(await createUnknownBook(f.ports, f.book)).toEqual({ kind: 'created', leaseReleaseFailed: true });
  });
});
