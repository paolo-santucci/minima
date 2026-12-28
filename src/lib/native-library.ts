/* SPDX-License-Identifier: MPL-2.0 */
import { invoke, isTauri } from '@tauri-apps/api/core';
import { toBase64 } from './base64';
import type { BookMetadata, BookRecord, CatalogAuthor, LibraryEntry } from './model';
import { metadataOf, type LibraryStore } from './library-repository';
import type { MetadataChanges } from './metadata-edit';
import type { BookDescription } from './sync/journal';
import { nativeMaterializationIpc } from './sync/native-repository';
import { MAX_PUBLICATION_BYTES } from './sync/publications';
import { syncFailure, syncRejection } from './sync/provider-session';
import { decodeThumbnail, encodeThumbnail, type CoverStore } from './cover-thumbnails';
import { NATIVE_IMPORT_CODES, PublicationImportFailure, type NativeImportCode } from './publication-import';
import { decodeBackfillReport, type BackfillReport } from './catalog-backfill';

/** Native library adapter with additive M4 v2 publication reads. */
export interface NativeMaterializationLibrary extends LibraryStore {
  /** Reads bytes through the `read_publication` command. */
  read(id: string): Promise<ArrayBuffer>;
  /** Reads bytes through the typed `read_publication_v2` command. */
  readV2(id: string): Promise<ArrayBuffer>;
  /** One batch of the catalog metadata backfill; see `backfillUntilDone` for the drain. */
  backfillMetadata(limit?: number): Promise<BackfillReport>;
}

const FINGERPRINT = /^[a-f0-9]{64}$/;
const EPUB_FILENAME = /\.epub$/i;
const PUBLISHED = /^\d{4}(-\d{2}(-\d{2})?)?$/;
const LANGUAGE = /^[A-Za-z0-9-]{1,35}$/;
// Mirrors the native column bounds, counted in UTF-16 code units.
const MAX_TITLE_SORT = 4096;
const MAX_NAME = 1024;
const MAX_AUTHORS = 32;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function decodeBookMetadata(value: unknown): BookMetadata | null {
  if (!isRecord(value)) return null;
  const { id, title, author, filename } = value;
  if (typeof id !== 'string' || !FINGERPRINT.test(id)) return null;
  if (typeof title !== 'string' || title.length > 4096) return null;
  if (typeof author !== 'string' || author.length > 4096) return null;
  if (typeof filename !== 'string' || filename.length > 1024 || !EPUB_FILENAME.test(filename)) {
    return null;
  }
  return { id, title, author, filename };
}

function boundedText(value: unknown, max: number): string | null {
  return typeof value === 'string' && value.length <= max && value.trim() !== '' ? value : null;
}

function matching(value: unknown, pattern: RegExp): string | null {
  return typeof value === 'string' && pattern.test(value) ? value : null;
}

function decodeAuthor(value: unknown): CatalogAuthor | null {
  if (!isRecord(value)) return null;
  const name = boundedText(value.name, MAX_NAME);
  const sort = boundedText(value.sort, MAX_NAME);
  return name === null || sort === null ? null : { name, sort };
}

/** All authors or none: a partial list would misfile the book. */
function decodeAuthors(value: unknown): CatalogAuthor[] | null {
  if (!Array.isArray(value) || value.length === 0 || value.length > MAX_AUTHORS) return null;
  const authors: CatalogAuthor[] = [];
  for (const item of value) {
    const author = decodeAuthor(item);
    if (author === null) return null;
    authors.push(author);
  }
  return authors;
}

/** Identity fields are strict; each enriched field is nulled on its own. */
function decodeLibraryEntry(value: unknown): LibraryEntry | null {
  const metadata = decodeBookMetadata(value);
  if (metadata === null || !isRecord(value)) return null;
  const { titleSort, authors, published, series, seriesIndex, language } = value;
  return {
    ...metadata,
    titleSort: boundedText(titleSort, MAX_TITLE_SORT),
    authors: decodeAuthors(authors),
    published: matching(published, PUBLISHED),
    series: boundedText(series, MAX_NAME),
    seriesIndex: typeof seriesIndex === 'number' && Number.isFinite(seriesIndex) ? seriesIndex : null,
    language: matching(language, LANGUAGE),
  };
}

function decodeBytes(value: unknown): ArrayBuffer {
  if (
    !(value instanceof ArrayBuffer) ||
    value.byteLength <= 0 ||
    value.byteLength > MAX_PUBLICATION_BYTES
  ) {
    throw syncFailure('storage-error');
  }
  return value;
}

async function encode(data: Blob | ArrayBuffer): Promise<string> {
  const bytes = new Uint8Array(data instanceof Blob ? await data.arrayBuffer() : data);
  if (bytes.length === 0 || bytes.length > MAX_PUBLICATION_BYTES) {
    throw syncFailure('invalid-request');
  }
  return toBase64(bytes);
}

async function listLibrary(): Promise<LibraryEntry[]> {
  let value: unknown;
  try {
    value = await invoke<unknown>('list_library');
  } catch (error) {
    throw syncRejection(error, 'storage-error');
  }
  if (!Array.isArray(value)) throw syncFailure('storage-error');
  const books: LibraryEntry[] = [];
  for (const item of value) {
    const entry = decodeLibraryEntry(item);
    if (entry === null) throw syncFailure('storage-error');
    books.push(entry);
  }
  return books;
}

async function readPublication(id: string): Promise<ArrayBuffer> {
  let value: unknown;
  try {
    value = await invoke<unknown>('read_publication', { id });
  } catch (error) {
    throw syncRejection(error, 'storage-error');
  }
  return decodeBytes(value);
}

function importCodeOf(error: unknown): NativeImportCode | undefined {
  if (!isRecord(error)) return undefined;
  return NATIVE_IMPORT_CODES.find(code => code === error.code);
}

async function importLocalBook(book: BookRecord): Promise<'imported' | 'duplicate'> {
  const metadata = decodeBookMetadata(metadataOf(book));
  if (metadata === null) throw syncFailure('invalid-request');
  const encoded = await encode(book.data);
  let value: unknown;
  try {
    value = await invoke<unknown>('import_local_publication', { book: metadata, encoded });
  } catch (error) {
    const code = importCodeOf(error);
    if (code !== undefined) throw new PublicationImportFailure(code);
    throw syncRejection(error, 'storage-error');
  }
  if (isRecord(value) && (value.status === 'imported' || value.status === 'duplicate')) {
    return value.status;
  }
  throw syncFailure('storage-error');
}

/** What the EPUB of a stored book declares, reading it first if the backfill has not. The journal
 * checks every field on its own before it takes one. */
export async function readBookDescription(bookId: string): Promise<BookDescription> {
  let value: unknown;
  try {
    value = await invoke<unknown>('read_book_details', { bookId });
  } catch (error) {
    throw syncRejection(error, 'storage-error');
  }
  if (!isRecord(value)) throw syncFailure('storage-error');
  return value as unknown as BookDescription;
}

/** Writes the reader's edit of a book under its mutation lease (LIB-021). */
export async function editBookMetadata(
  bookId: string, changes: MetadataChanges, leaseId: string | undefined,
): Promise<'applied' | 'unchanged'> {
  if (leaseId === undefined) throw syncFailure('invalid-request');
  let value: unknown;
  try {
    value = await invoke<unknown>('edit_book_metadata', { input: { leaseId, bookId, changes } });
  } catch (error) {
    throw syncRejection(error, 'storage-error');
  }
  if (isRecord(value) && (value.outcome === 'applied' || value.outcome === 'unchanged')) return value.outcome;
  throw syncFailure('storage-error');
}

async function backfillMetadata(limit?: number): Promise<BackfillReport> {
  let value: unknown;
  try {
    value = await invoke<unknown>('backfill_catalog_metadata', limit === undefined ? {} : { limit });
  } catch (error) {
    throw syncRejection(error, 'storage-error');
  }
  const report = decodeBackfillReport(value);
  if (report === null) throw syncFailure('storage-error');
  return report;
}

export function nativeLibrary(): NativeMaterializationLibrary | undefined {
  if (!isTauri()) return undefined;
  const materialization = nativeMaterializationIpc();
  if (!materialization) return undefined;
  return {
    list: listLibrary,
    read: readPublication,
    readV2: id => materialization.readPublicationV2({ bookId: id }),
    importLocal: importLocalBook,
    backfillMetadata,
  };
}

/** Device-local thumbnails through the native cover commands (LIB-003). */
export function nativeCoverStore(): CoverStore | undefined {
  if (!isTauri()) return undefined;
  return {
    async read(id) {
      if (!FINGERPRINT.test(id)) return undefined;
      const value = await invoke<unknown>('read_cover_thumbnail', { bookId: id });
      return decodeThumbnail(value) ?? undefined;
    },
    async write(id, image) {
      if (!FINGERPRINT.test(id)) throw syncFailure('invalid-request');
      await invoke('write_cover_thumbnail', { bookId: id, thumbnail: await encodeThumbnail(image) });
    },
  };
}
