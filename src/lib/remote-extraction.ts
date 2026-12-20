// SPDX-License-Identifier: MPL-2.0
/**
 * Extracts a remote EPUB's catalog metadata and cover without keeping the file
 * (spec LIB-009, DAV-005, §5.2).
 *
 * One pipeline reads the ZIP index, the package document and the optional
 * navigation document and cover from a byte source. The source is either ranged
 * reads of the provider (the normal path, within an 8 MiB budget) or the bytes of
 * one transient full download held only for this call (when ranges are known not
 * to work, when the server ignores or mangles a range, or when the budget runs
 * out). Everything read is untrusted: the central directory goes through the
 * shared EPUB preflight before any entry is requested, and every request is
 * bounded by the declared sizes before it is made.
 *
 * This module knows nothing of IPC: the caller injects {@link ExtractionPorts},
 * bound to one listed file, and receives a closed {@link ExtractionOutcome}.
 * Expected outcomes (a changed or vanished file, a lost authorization, an
 * unreadable archive) are values; an unexpected rejection of a port propagates.
 */
import { countPageList, parseContainer, parsePackage, type PackageMetadata } from './epub-package';
import { ProtectedPublicationError } from './epub-validation';
import { truncateUtf8 } from './safe-path';
import {
  entryDataRange,
  locateCentralDirectory,
  LOCAL_HEADER_PROBE_BYTES,
  parseCentralDirectory,
  readEntry,
  ZIP_TAIL_BYTES,
  type ZipEntry,
} from './zip-index';

/** Spec §5.2: the largest EPUB that is read at all, ranged or whole. */
export const MAX_EPUB_BYTES = 50 * 1024 * 1024;
/** Spec DAV-005: bytes one file may cost over ranged reads before the full download is used. */
export const RANGE_BUDGET_BYTES = 8 * 1024 * 1024;
/** The thumbnail bound the native side re-checks; a larger cover is omitted, never resized here. */
export const MAX_THUMBNAIL_BYTES = 256 * 1024;

const MAX_CONTAINER_BYTES = 64 * 1024;
/** Spec LIB-009: the package document is read up to 1 MiB. */
const MAX_PACKAGE_BYTES = 1024 * 1024;
/** The cover is read this far when a thumbnail port can shrink it (a native ranged read is at most 5 MiB). */
const MAX_COVER_READ_BYTES = 5 * 1024 * 1024;
const MAX_NAV_BYTES = 1024 * 1024;
/** Native bounds of a catalog value (materialization_store.rs): text bytes, authors, series index. */
const MAX_CATALOG_TEXT_BYTES = 4096;
const MAX_AUTHORS = 32;
const MAX_SUBJECTS = 32;
const MAX_SMALL_TEXT_BYTES = 1024;
const MAX_ENCODED_THUMBNAIL = Math.ceil(MAX_THUMBNAIL_BYTES / 3) * 4;
const MAX_SERIES_INDEX = 1e6;

/** A listed remote file: the identity and size the listing recorded. */
export interface RemoteFileRef {
  path: string;
  revision: string;
  size: number;
}

/** The answer to one ranged read: the exact bytes, or the server ignored the range. */
export type RangeAnswer =
  | { status: 'partial'; bytes: Uint8Array; totalSize: number }
  | { status: 'whole-body' };

/** A port's answer: a value, or the native error code (a closed string set, mapped below). */
export type PortReply<T> = { ok: true; value: T } | { ok: false; code: string };

/** The reads one extraction may make of the one file it was started for. */
export interface ExtractionPorts {
  /** Must answer exactly `length` bytes; a port that cannot (the adapter throws instead) gets `short-read`. */
  readRange(offset: number, length: number): Promise<PortReply<RangeAnswer>>;
  download(maxBytes: number): Promise<PortReply<{ size: number; bytes: Uint8Array }>>;
  /**
   * Optional: shrinks a cover image to a thumbnail (the browser implementation comes with
   * the UI increment; this module has no canvas code). With it the cover is read up to 5 MiB
   * and its result is attached only if native-valid (at most 256 KiB, a recognised image);
   * a `null`, an invalid result or a rejection omits the thumbnail and never fails the book.
   * Without it a cover is attached as it is when it is at most 256 KiB.
   */
  makeThumbnail?(bytes: Uint8Array, mime: string): Promise<{ mime: string; encoded: string } | null>;
}

export interface ExtractionOptions {
  /** The folder's probed range support: `false` goes straight to the full download. */
  rangeReads: boolean | undefined;
  signal: AbortSignal;
  /** Per-file ranged-read budget; defaults to {@link RANGE_BUDGET_BYTES}. Lowered only to exercise the fallback. */
  rangeBudgetBytes?: number;
}

/** The exact catalog metadata the native `record_remote_metadata` accepts (fourteen keys). */
export interface RemoteBookMetadata {
  title: string;
  author: string;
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
  pages: number | null;
}

/** A cover image as found in the EPUB, already recognised and within the thumbnail bound. */
export interface CoverImage {
  mime: 'image/jpeg' | 'image/png' | 'image/webp';
  bytes: Uint8Array;
}

export type UnsupportedReason =
  | 'size'
  | 'not-a-zip'
  | 'protected'
  | 'invalid-archive'
  | 'invalid-package'
  | 'entry-too-large'
  | 'out-of-bounds';

export type FailedReason = 'transport' | 'rejected' | 'short-read';

/** Why the whole run must stop, not only this file. */
export type StopReason = 'reauthorization' | 'session-ended' | 'unavailable' | 'aborted';

/** Every outcome but `ready`: nothing is extracted. */
export type Unextracted =
  | { status: 'unsupported'; reason: UnsupportedReason }
  | { status: 'failed'; reason: FailedReason }
  | { status: 'changed' }
  | { status: 'gone' }
  /** The transfer slot was held, or a tapped open pre-empted this read: leave the file for later (FR-20). */
  | { status: 'deferred' }
  | { status: 'stop'; reason: StopReason };

export type ExtractionOutcome =
  | { status: 'ready'; metadata: RemoteBookMetadata; thumbnail?: CoverImage }
  | Unextracted;

/**
 * Internal: a ranged read cannot continue and the transient full download should be used.
 * Only budget exhaustion may be absorbed by an optional member; the other causes mean ranges do
 * not work and the whole extraction restarts from one download.
 */
interface Fallback {
  status: 'fallback';
  cause: 'budget' | 'range-unsupported' | 'whole-body';
}

/** One bounded read of the file's bytes, or the reason the extraction must leave this source. */
type Read = (offset: number, length: number) => Promise<Uint8Array | Unextracted | Fallback>;

const EMPTY = new Uint8Array(0);

const unsupported = (reason: UnsupportedReason): Unextracted => ({ status: 'unsupported', reason });
const failed = (reason: FailedReason): Unextracted => ({ status: 'failed', reason });
const isBytes = (value: unknown): value is Uint8Array => value instanceof Uint8Array;

/** Codes that mean the whole run cannot continue: the device or the local store is unavailable. */
const UNAVAILABLE_CODES: ReadonlySet<string> = new Set([
  'offline', 'timed-out', 'port-unavailable', 'runtime-unavailable', 'storage-error',
  'secure-storage-unavailable', 'secure-storage-denied', 'secure-storage-error',
]);

/** Codes that mean the approved session, folder or credential no longer stands. */
const SESSION_CODES: ReadonlySet<string> = new Set([
  'stale-session', 'unapproved', 'unverified', 'verification-failed', 'inactive', 'destination-mismatch',
  'invalid-destination', 'invalid-credential', 'invalid-app-key', 'credential-absent',
  'caller-authorization-rejected', 'authorization-denied', 'authorization-in-progress', 'webdav-folder-unusable',
]);

/**
 * Maps a native error code to the outcome it ends the file with. Only a refusal that concerns
 * this one file (a provider failure or a rejected request) is a per-file `failed`: a code that
 * says the run cannot go on stops it, so a dead connection never rewrites the listing as failed.
 * A busy or pre-empted transfer slot defers the file, unless this run's own abort caused it.
 */
function refusal(code: string, signal: AbortSignal): Unextracted {
  if (code === 'contention' || code === 'cancelled') {
    return signal.aborted ? { status: 'stop', reason: 'aborted' } : { status: 'deferred' };
  }
  if (UNAVAILABLE_CODES.has(code)) return { status: 'stop', reason: 'unavailable' };
  if (SESSION_CODES.has(code)) return { status: 'stop', reason: 'session-ended' };
  switch (code) {
    case 'revision-changed':
      return { status: 'changed' };
    case 'remote-file-gone':
      return { status: 'gone' };
    case 'reauthorization-required':
      return { status: 'stop', reason: 'reauthorization' };
    case 'invalid-request':
    case 'invalid-remote-path':
      return failed('rejected');
    default:
      return failed('transport');
  }
}

/**
 * Extracts the catalog metadata and cover of one listed EPUB.
 *
 * Ranged reads are tried first unless `rangeReads` is `false`; a server that
 * ignores or mangles a range, or a file that needs more than
 * {@link RANGE_BUDGET_BYTES} of ranges, falls back once to a transient full
 * download of at most {@link MAX_EPUB_BYTES}. A protected, malformed or hostile
 * archive is `unsupported` and never read past what its index allows. The
 * abort signal is checked before every request; nothing is read after it fires.
 *
 * @returns the outcome; only a rejection of a port (a bug or a broken boundary) throws
 */
export async function extractRemoteBook(
  file: RemoteFileRef,
  ports: ExtractionPorts,
  options: ExtractionOptions,
): Promise<ExtractionOutcome> {
  if (options.signal.aborted) return { status: 'stop', reason: 'aborted' };
  if (!Number.isSafeInteger(file.size) || file.size <= 0 || file.size > MAX_EPUB_BYTES) return unsupported('size');
  if (options.rangeReads !== false) {
    const budget = options.rangeBudgetBytes ?? RANGE_BUDGET_BYTES;
    const ranged = await extractFrom(
      rangedRead(file, ports, options.signal, budget),
      file,
      ports.makeThumbnail?.bind(ports),
    );
    if (ranged.status !== 'fallback') return ranged;
  }
  return extractByDownload(file, ports, options.signal);
}

/** Ranged reads of the provider, charged against the per-file budget before they are sent. */
function rangedRead(file: RemoteFileRef, ports: ExtractionPorts, signal: AbortSignal, budget: number): Read {
  let spent = 0;
  return async (offset, length) => {
    if (signal.aborted) return { status: 'stop', reason: 'aborted' };
    if (spent + length > budget) return { status: 'fallback', cause: 'budget' };
    spent += length;
    const reply = await ports.readRange(offset, length);
    if (!reply.ok) {
      return reply.code === 'range-unsupported' ? { status: 'fallback', cause: 'range-unsupported' } : refusal(reply.code, signal);
    }
    if (reply.value.status === 'whole-body') return { status: 'fallback', cause: 'whole-body' };
    if (reply.value.totalSize !== file.size) return { status: 'changed' };
    if (reply.value.bytes.length !== length) return failed('short-read');
    return reply.value.bytes;
  };
}

/** The transient full download: size must equal the listed size, and the bytes are dropped on return. */
async function extractByDownload(
  file: RemoteFileRef,
  ports: ExtractionPorts,
  signal: AbortSignal,
): Promise<ExtractionOutcome> {
  if (signal.aborted) return { status: 'stop', reason: 'aborted' };
  const reply = await ports.download(MAX_EPUB_BYTES);
  if (!reply.ok) return refusal(reply.code, signal);
  const { size, bytes } = reply.value;
  if (size !== file.size || bytes.length !== file.size) return { status: 'changed' };
  const outcome = await extractFrom(async (offset, length) => bytes.subarray(offset, offset + length), file, ports.makeThumbnail?.bind(ports));
  // A read from memory never asks to fall back; failing closed keeps the type honest.
  return outcome.status === 'fallback' ? failed('transport') : outcome;
}

/**
 * The pipeline over one byte source: tail, central directory, container, package,
 * then the optional navigation document and cover. Every offset and length is
 * checked against the file size before it reaches the source.
 */
async function extractFrom(
  source: Read,
  file: RemoteFileRef,
  makeThumbnail: ExtractionPorts['makeThumbnail'],
): Promise<ExtractionOutcome | Fallback> {
  const read: Read = (offset, length) =>
    offset < 0 || length < 1 || offset + length > file.size
      ? Promise.resolve(unsupported('out-of-bounds'))
      : source(offset, length);

  const tailLength = Math.min(ZIP_TAIL_BYTES, file.size);
  const tailStart = file.size - tailLength;
  const tail = await read(tailStart, tailLength);
  if (!isBytes(tail)) return tail;

  let location: ReturnType<typeof locateCentralDirectory>;
  try {
    location = locateCentralDirectory(tail, file.size);
  } catch {
    return unsupported('not-a-zip');
  }
  // The directory usually lies inside the tail already: no second request then.
  const directory =
    location.offset >= tailStart
      ? tail.subarray(location.offset - tailStart, location.offset - tailStart + location.size)
      : await read(location.offset, location.size);
  if (!isBytes(directory)) return directory;

  let entries: ZipEntry[];
  try {
    entries = parseCentralDirectory(directory, location.entries);
  } catch (error) {
    // Either way nothing is read from the archive; the typed error only picks the label.
    return unsupported(error instanceof ProtectedPublicationError ? 'protected' : 'invalid-archive');
  }
  const byName = new Map(entries.map((entry) => [entry.filename, entry]));

  const container = await readText(read, byName.get('META-INF/container.xml'), MAX_CONTAINER_BYTES);
  if (typeof container !== 'string') return container;
  let packagePath: string;
  try {
    packagePath = parseContainer(container);
  } catch {
    return unsupported('invalid-package');
  }
  const packageXml = await readText(read, byName.get(packagePath), MAX_PACKAGE_BYTES);
  if (typeof packageXml !== 'string') return packageXml;
  let metadata: PackageMetadata;
  try {
    metadata = parsePackage(packageXml, packagePath);
  } catch {
    return unsupported('invalid-package');
  }

  const nav =
    metadata.pages === null && metadata.navPath !== null
      ? await readOptional(read, byName.get(metadata.navPath), MAX_NAV_BYTES)
      : null;
  if (nav !== null && !isBytes(nav)) return nav;
  const cover =
    metadata.coverPath === null
      ? null
      : await readOptional(read, byName.get(metadata.coverPath), makeThumbnail ? MAX_COVER_READ_BYTES : MAX_THUMBNAIL_BYTES);
  if (cover !== null && !isBytes(cover)) return cover;

  const image = cover === null ? undefined : await thumbnailOf(cover, makeThumbnail);
  return {
    status: 'ready',
    metadata: catalogMetadata(metadata, metadata.pages ?? (nav === null ? null : pageListSize(nav)), file.path),
    ...(image === undefined ? {} : { thumbnail: image }),
  };
}

/** One entry's content: the local header probe, then exactly the compressed bytes the header locates. */
async function readEntryData(
  read: Read,
  entry: ZipEntry | undefined,
  maxBytes: number,
): Promise<Uint8Array | Unextracted | Fallback> {
  if (entry === undefined) return unsupported('invalid-package');
  // Both sizes are declared by the file: refuse before any request when either exceeds the bound.
  if (entry.uncompressedSize > maxBytes || entry.compressedSize > maxBytes) return unsupported('entry-too-large');
  const header = await read(entry.localOffset, LOCAL_HEADER_PROBE_BYTES);
  if (!isBytes(header)) return header;
  let range: { offset: number; length: number };
  try {
    range = entryDataRange(entry, header);
  } catch {
    return unsupported('invalid-archive');
  }
  let data = EMPTY;
  if (range.length > 0) {
    const fetched = await read(range.offset, range.length);
    if (!isBytes(fetched)) return fetched;
    data = fetched;
  }
  try {
    return readEntry(entry, data, maxBytes);
  } catch {
    return unsupported('invalid-archive');
  }
}

async function readText(
  read: Read,
  entry: ZipEntry | undefined,
  maxBytes: number,
): Promise<string | Unextracted | Fallback> {
  const bytes = await readEntryData(read, entry, maxBytes);
  return isBytes(bytes) ? new TextDecoder().decode(bytes) : bytes;
}

/**
 * An optional entry (navigation document, cover): `null` when it is missing,
 * over its bound, unreadable or over the range budget, because the book is
 * still catalogued without it. A lost file, a lost authorization or a transient
 * failure still end the extraction, so the book is retried whole later.
 */
async function readOptional(
  read: Read,
  entry: ZipEntry | undefined,
  maxBytes: number,
): Promise<Uint8Array | Unextracted | Fallback | null> {
  if (entry === undefined) return null;
  const bytes = await readEntryData(read, entry, maxBytes);
  if (isBytes(bytes)) return bytes;
  // Only a budget that ran out is absorbed here: a server that ignores or mangles ranges must
  // restart the whole extraction from one download, so that fallback propagates.
  if (bytes.status === 'fallback') return bytes.cause === 'budget' ? null : bytes;
  return bytes.status === 'unsupported' ? null : bytes;
}

/** A malformed navigation document only costs the page count. */
function pageListSize(navBytes: Uint8Array): number | null {
  try {
    return countPageList(new TextDecoder().decode(navBytes));
  } catch {
    return null;
  }
}

/** The image format by its leading bytes, the same rule the native thumbnail check applies. */
function imageMime(bytes: Uint8Array): CoverImage['mime'] | undefined {
  const starts = (magic: number[], at = 0) => magic.every((byte, i) => bytes[at + i] === byte);
  if (starts([0xff, 0xd8, 0xff])) return 'image/jpeg';
  if (starts([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) return 'image/png';
  return starts([0x52, 0x49, 0x46, 0x46]) && starts([0x57, 0x45, 0x42, 0x50], 8) ? 'image/webp' : undefined;
}

/**
 * The thumbnail for a cover the EPUB holds: the cover as it is when it is a recognised image
 * within the bound, or, when a thumbnail port exists, what that port makes of it, checked by the
 * rule native recording will apply. Every failure omits the thumbnail; none fails the book.
 */
async function thumbnailOf(
  cover: Uint8Array,
  makeThumbnail: ExtractionPorts['makeThumbnail'],
): Promise<CoverImage | undefined> {
  const mime = imageMime(cover);
  if (mime === undefined) return undefined;
  if (makeThumbnail === undefined) {
    // slice copies: a stored entry is a view of a possibly 50 MiB download that must not stay referenced.
    return cover.length > MAX_THUMBNAIL_BYTES ? undefined : { mime, bytes: cover.slice() };
  }
  let made: { mime: string; encoded: string } | null;
  try {
    made = await makeThumbnail(cover, mime);
  } catch {
    return undefined;
  }
  if (made === null || made.encoded.length > MAX_ENCODED_THUMBNAIL) return undefined;
  let bytes: Uint8Array;
  try {
    bytes = Uint8Array.from(atob(made.encoded), (char) => char.charCodeAt(0));
  } catch {
    return undefined;
  }
  const madeMime = imageMime(bytes);
  return madeMime === made.mime && bytes.length <= MAX_THUMBNAIL_BYTES ? { mime: madeMime, bytes } : undefined;
}

/**
 * The package's metadata in the shape native recording accepts, clipped to its bounds instead
 * of failing the book (remote_metadata.rs through materialization_store.rs): title and author at
 * 4,096 bytes, every other long text at 4,096 bytes (the native rule counts UTF-16 units, which
 * a byte bound implies), series, publisher, language and subjects at 1,024 bytes, at most 32
 * authors, an out-of-range series index dropped, and the file name standing in for a missing title.
 */
function catalogMetadata(source: PackageMetadata, pages: number | null, path: string): RemoteBookMetadata {
  const long = (text: string) => truncateUtf8(text, MAX_CATALOG_TEXT_BYTES);
  const small = (text: string | null) => (text === null ? null : truncateUtf8(text, MAX_SMALL_TEXT_BYTES));
  const authors = source.authors.slice(0, MAX_AUTHORS).map((author) => ({ name: long(author.name), sort: long(author.sort) }));
  const title = long(source.title !== '' ? source.title : path.slice(path.lastIndexOf('/') + 1).replace(/\.epub$/i, ''));
  const inRange = source.seriesIndex !== null && source.seriesIndex >= 0 && source.seriesIndex <= MAX_SERIES_INDEX;
  return {
    title,
    author: long(authors.map((author) => author.name).join(', ')),
    subtitle: source.subtitle === null ? null : long(source.subtitle),
    titleSort: source.titleSort !== '' ? long(source.titleSort) : title,
    authors,
    published: source.published,
    series: small(source.series),
    seriesIndex: inRange ? source.seriesIndex : null,
    publisher: small(source.publisher),
    language: small(source.language),
    isbn10: source.isbn10,
    isbn13: source.isbn13,
    subjects: source.subjects.slice(0, MAX_SUBJECTS).map((subject) => truncateUtf8(subject, MAX_SMALL_TEXT_BYTES)),
    pages,
  };
}
