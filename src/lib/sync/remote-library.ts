// SPDX-License-Identifier: MPL-2.0
/**
 * Typed native adapter for the remote library commands (LIB-008, LIB-009):
 * discovery, listing, ranged and whole reads with progress and cancel, metadata
 * recording, linking, object confirmation, and the local shelf reads.
 *
 * The adapter is the IPC boundary: it sends the arguments exactly as the native
 * commands declare them (camelCase), decodes and validates every reply, and turns
 * the native `{code, message}` rejection into a value, so an expected outcome
 * (a changed revision, a vanished file, a lost authorization, a download already
 * running) is data for the caller. A rejection that is not that shape, or a reply
 * that does not decode, is a broken boundary and throws the fixed
 * `provider-request-failed` error. No credential is handled here: the commands
 * receive only the approved session object and native code resolves the rest.
 *
 * A ranged answer whose bytes are not exactly the length asked for is a broken boundary,
 * not a modelled outcome: the adapter throws `provider-request-failed`, which ends the
 * caller's run. Extraction keeps its own `short-read` outcome only for ports other than
 * this adapter, which cannot reach it.
 *
 * The shelf port is separate because its commands are local and take no session.
 */
import { Channel, invoke, isTauri } from '@tauri-apps/api/core';
import type { CoverImage, RemoteBookMetadata } from '../remote-extraction';
import { MAX_THUMBNAIL_BYTES, THUMBNAIL_MIMES } from '../cover-thumbnails';
import { decodeBinary, encodeBinary } from './native-http';
import {
  SYNC_ERROR_CODES,
  syncFailure,
  type ProviderKind,
  type ProviderSession,
  type SyncErrorCode,
} from './provider-session';

/** A native answer: the decoded value, or the closed native error code that refused it. */
export type RemoteReply<T> = { ok: true; value: T } | { ok: false; code: SyncErrorCode };

export const REMOTE_FILE_STATUSES = ['pending', 'ready', 'unsupported', 'failed', 'no-remote-copy'] as const;
export type RemoteFileStatus = (typeof REMOTE_FILE_STATUSES)[number];

/** One row of the native listing. `revision` is empty for an unsupported file. */
export interface RemoteFileRow {
  path: string;
  revision: string;
  size: number;
  status: RemoteFileStatus;
  fingerprint?: string;
}

export interface DiscoveryReport {
  status: 'complete' | 'partial' | 'bound-reached';
  added: number;
  changed: number;
  removed: number;
  pendingExtraction: number;
  notice?: SyncErrorCode;
  /** Whether ranged reads of the folder work (DAV-005); absent while unknown. */
  rangeReads?: boolean;
}

export interface ListQuery {
  status?: RemoteFileStatus;
  afterPath?: string;
  /** 1 to 200; native default 50. */
  limit?: number;
}

/** The identity a read or a recording must name: a listed path at the revision that was listed. */
export interface RemoteFileKey {
  path: string;
  revision: string;
}

/** A ranged read: the exact requested bytes, or the server ignored the range and nothing was read. */
export type RangeRead = { status: 'partial'; bytes: Uint8Array; totalSize: number } | { status: 'whole-body' };

export interface DownloadedFile {
  size: number;
  /** Lower-case hex SHA-256 computed natively over exactly `bytes`. */
  sha256: string;
  bytes: Uint8Array;
}

/** The native answer of a link: `linked` and `already-linked` bind the row; the others wrote nothing. */
export const LINK_STATUSES = ['linked', 'already-linked', 'no-catalog-book', 'not-downloaded', 'hash-mismatch'] as const;
export type LinkStatus = (typeof LINK_STATUSES)[number];

/** What an extraction reports for a file. Metadata and thumbnail exist only for `ready`. */
export type Recording =
  | { status: 'ready'; metadata: RemoteBookMetadata; thumbnail?: CoverImage }
  | { status: 'unsupported' | 'failed' };

/** Names one transfer so that it can be cancelled: 8 to 64 characters of `[A-Za-z0-9-]`. */
export type TransferId = string;

export interface TransferProgress {
  received: number;
  /** `null` when neither the server nor the listing states a size. */
  total: number | null;
}

/**
 * `open` is a tapped book and pre-empts an `extraction`. Native requires `transfer`
 * whenever progress is asked for.
 */
export interface DownloadOptions {
  purpose: 'open' | 'extraction';
  transfer?: TransferId;
  onProgress?: (progress: TransferProgress) => void;
}

/** The minima copy of a book, or `missing` when the provider holds none. */
export type ObjectDownload = { status: 'downloaded'; file: DownloadedFile } | { status: 'missing' };

const CANCEL_STATUSES = ['cancelling', 'not-running'] as const;
type CancelStatus = (typeof CANCEL_STATUSES)[number];

const SHELF_ROW_STATUSES = ['ready', 'unsupported', 'pending', 'failed'] as const;

export interface ShelfRow {
  path: string;
  revision: string;
  size: number;
  status: (typeof SHELF_ROW_STATUSES)[number];
  /** Present on linked rows. */
  fingerprint?: string;
  /** The hash of this revision's download, linked or not. */
  downloaded?: string;
  /** Present once extraction recorded it. */
  metadata?: RemoteBookMetadata;
  thumbnail: boolean;
}

export interface ShelfPage {
  /** `not-current`: the listing belongs to another provider, folder or grant and is withheld. */
  scope: 'current' | 'not-current';
  rows: ShelfRow[];
  /** Files still to catalogue; counted on the first page only. */
  unread: number;
  listingComplete: boolean;
  /** Cursor of the following page, when more rows may follow. */
  next?: RemoteFileKey;
}

export type SourcePresence = 'listed' | 'absent' | 'unknown';

export interface SourceMatch {
  bookId: string;
  presence: SourcePresence;
  /** The listed rows that carry the book; empty unless `listed`. */
  rows: RemoteFileKey[];
  /** Whether the minima copy was already confirmed for the current folder. */
  objectConfirmed: boolean;
}

/** Native page cap of `list_remote_shelf` and book cap of `match_listed_sources`. */
export const SHELF_PAGE_SIZE = 500;

/** Local, sessionless reads; usable offline and in the library before any sync. */
export interface RemoteShelfPort {
  shelf(after?: RemoteFileKey): Promise<RemoteReply<ShelfPage>>;
  thumbnail(file: RemoteFileKey): Promise<RemoteReply<CoverImage | null>>;
  /** At most `SHELF_PAGE_SIZE` distinct books; matches come back in input order. */
  matchSources(books: { bookId: string; sources: RemoteFileKey[] }[]): Promise<RemoteReply<SourceMatch[]>>;
}

export interface RemoteLibraryPort {
  discover(): Promise<RemoteReply<DiscoveryReport>>;
  list(query: ListQuery): Promise<RemoteReply<RemoteFileRow[]>>;
  readRange(file: RemoteFileKey, offset: number, length: number): Promise<RemoteReply<RangeRead>>;
  /**
   * One whole download at a time natively: a second concurrent call is `contention`,
   * unless an `open` pre-empts an `extraction`, which then ends `cancelled`.
   * Without options the purpose is `extraction`.
   */
  download(file: RemoteFileKey, maxBytes: number, options?: DownloadOptions): Promise<RemoteReply<DownloadedFile>>;
  /** Downloads the minima copy of a book; the caller verifies that the hash is the book id. */
  downloadObject(
    bookId: string,
    transfer: TransferId,
    onProgress?: (progress: TransferProgress) => void,
  ): Promise<RemoteReply<ObjectDownload>>;
  /** Idempotent: `not-running` when `transfer` is not the active one. */
  cancelDownload(transfer: TransferId): Promise<RemoteReply<CancelStatus>>;
  cancelDiscovery(): Promise<RemoteReply<CancelStatus>>;
  /** Records that the minima copy of this book is verified present in the current folder. */
  recordObject(bookId: string): Promise<RemoteReply<null>>;
  record(file: RemoteFileKey, recording: Recording): Promise<RemoteReply<null>>;
  /**
   * Binds a downloaded file's row to the catalog book with this SHA-256. Native accepts only
   * the hash it computed itself for that revision's download (`not-downloaded` and
   * `hash-mismatch` otherwise), and it is idempotent (`already-linked`).
   */
  link(file: RemoteFileKey, sha256: string): Promise<RemoteReply<LinkStatus>>;
}

/** Native cap of one ranged read (remote_read.rs MAX_RANGE_READ). */
export const MAX_RANGE_READ_BYTES = 5 * 1024 * 1024;
const SHA256_HEX = /^[0-9a-f]{64}$/;

/** Decodes one reply; `undefined` rejects the shape (`null` is a valid reply of `record`). */
type Decoder<T> = (value: unknown) => T | undefined;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isCount(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
}

/** The native code of a `{code, message}` rejection, or `undefined` for any other thrown value. */
function nativeCode(error: unknown): SyncErrorCode | undefined {
  return isRecord(error) ? SYNC_ERROR_CODES.find((code) => code === error.code) : undefined;
}

/** Base64 to bytes, or `undefined` when it is not valid base64 within the publication bound. */
function decodeBytes(encoded: unknown): Uint8Array | undefined {
  if (typeof encoded !== 'string') return undefined;
  try {
    return new Uint8Array(decodeBinary(encoded));
  } catch {
    return undefined;
  }
}

function decodeRow(value: unknown): RemoteFileRow | undefined {
  if (!isRecord(value)) return undefined;
  const { path, revision, size, status, fingerprint } = value;
  const known = REMOTE_FILE_STATUSES.find((candidate) => candidate === status);
  if (typeof path !== 'string' || path === '' || typeof revision !== 'string' || !isCount(size) || known === undefined) {
    return undefined;
  }
  if (fingerprint !== undefined && typeof fingerprint !== 'string') return undefined;
  return { path, revision, size, status: known, ...(fingerprint === undefined ? {} : { fingerprint }) };
}

function decodeRows(value: unknown): RemoteFileRow[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const rows: RemoteFileRow[] = [];
  for (const item of value) {
    const row = decodeRow(item);
    if (row === undefined) return undefined;
    rows.push(row);
  }
  return rows;
}

function decodeReport(value: unknown): DiscoveryReport | undefined {
  if (!isRecord(value)) return undefined;
  const { status, added, changed, removed, pendingExtraction, notice, rangeReads } = value;
  if (status !== 'complete' && status !== 'partial' && status !== 'bound-reached') return undefined;
  if (!isCount(added) || !isCount(changed) || !isCount(removed) || !isCount(pendingExtraction)) return undefined;
  const known = SYNC_ERROR_CODES.find((code) => code === notice);
  if (notice !== undefined && known === undefined) return undefined;
  if (rangeReads !== undefined && typeof rangeReads !== 'boolean') return undefined;
  return {
    status,
    added,
    changed,
    removed,
    pendingExtraction,
    ...(known === undefined ? {} : { notice: known }),
    ...(rangeReads === undefined ? {} : { rangeReads }),
  };
}

/** A reply to a read of exactly `length` bytes: the bytes must be that long and the size a real size. */
function rangeDecoder(length: number): Decoder<RangeRead> {
  return (value) => {
    if (!isRecord(value)) return undefined;
    if (value.status === 'whole-body') return { status: 'whole-body' };
    const bytes = decodeBytes(value.bytes);
    if (value.status !== 'partial' || bytes === undefined || bytes.length !== length) return undefined;
    if (!isCount(value.totalSize) || value.totalSize === 0) return undefined;
    return { status: 'partial', bytes, totalSize: value.totalSize };
  };
}

function decodeDownload(value: unknown): DownloadedFile | undefined {
  if (!isRecord(value)) return undefined;
  const { size, sha256 } = value;
  const bytes = decodeBytes(value.bytes);
  if (bytes === undefined || !isCount(size) || size !== bytes.length) return undefined;
  if (typeof sha256 !== 'string' || !SHA256_HEX.test(sha256)) return undefined;
  return { size, sha256, bytes };
}

function decodeLink(value: unknown): LinkStatus | undefined {
  if (!isRecord(value)) return undefined;
  return LINK_STATUSES.find((status) => status === value.status);
}

function decodeObjectDownload(value: unknown): ObjectDownload | undefined {
  if (!isRecord(value)) return undefined;
  if (value.status === 'missing') return { status: 'missing' };
  const file = value.status === 'downloaded' ? decodeDownload(value) : undefined;
  return file === undefined ? undefined : { status: 'downloaded', file };
}

function decodeCancel(value: unknown): CancelStatus | undefined {
  if (!isRecord(value)) return undefined;
  return CANCEL_STATUSES.find((status) => status === value.status);
}

/** A channel that forwards only well-formed messages: progress is advisory and never fails a transfer. */
function progressChannel(onProgress: (progress: TransferProgress) => void): Channel<unknown> {
  return new Channel<unknown>((message) => {
    if (!isRecord(message)) return;
    const { received, total } = message;
    if (isCount(received) && (total === null || isCount(total))) onProgress({ received, total });
  });
}

/** Every item decoded, or `undefined` when this is not an array of at most `max` valid items. */
function decodeList<T>(value: unknown, decode: Decoder<T>, max: number): T[] | undefined {
  if (!Array.isArray(value) || value.length > max) return undefined;
  const items: T[] = [];
  for (const item of value) {
    const decoded = decode(item);
    if (decoded === undefined) return undefined;
    items.push(decoded);
  }
  return items;
}

function decodeKey(value: unknown): RemoteFileKey | undefined {
  if (!isRecord(value)) return undefined;
  const { path, revision } = value;
  if (typeof path !== 'string' || path === '' || typeof revision !== 'string') return undefined;
  return { path, revision };
}

const isText = (value: unknown): value is string => typeof value === 'string';
const isOptionalText = (value: unknown): value is string | null => value === null || isText(value);
const isOptionalNumber = (value: unknown): value is number | null =>
  value === null || (typeof value === 'number' && Number.isFinite(value));

function decodeAuthor(value: unknown): RemoteBookMetadata['authors'][number] | undefined {
  if (!isRecord(value) || !isText(value.name) || !isText(value.sort)) return undefined;
  return { name: value.name, sort: value.sort };
}

/** The recorded metadata as native validated it on write; a row that no longer decodes is a defect. */
function decodeMetadata(value: unknown): RemoteBookMetadata | undefined {
  if (!isRecord(value)) return undefined;
  const { title, author, subtitle, titleSort, published, series, seriesIndex, publisher, language } = value;
  const { isbn10, isbn13, pages } = value;
  const authors = decodeList(value.authors, decodeAuthor, Number.MAX_SAFE_INTEGER);
  const subjects = decodeList(value.subjects, (item) => (isText(item) ? item : undefined), Number.MAX_SAFE_INTEGER);
  if (!isText(title) || !isText(author) || !isText(titleSort) || authors === undefined || subjects === undefined) {
    return undefined;
  }
  if (!isOptionalText(subtitle) || !isOptionalText(published) || !isOptionalText(series)) return undefined;
  if (!isOptionalText(publisher) || !isOptionalText(language)) return undefined;
  if (!isOptionalText(isbn10) || !isOptionalText(isbn13)) return undefined;
  if (!isOptionalNumber(seriesIndex) || !isOptionalNumber(pages)) return undefined;
  return {
    title, author, subtitle, titleSort, authors, published, series, seriesIndex, publisher, language,
    isbn10, isbn13, subjects, pages,
  };
}

function decodeShelfRow(value: unknown): ShelfRow | undefined {
  const key = decodeKey(value);
  if (key === undefined || !isRecord(value)) return undefined;
  const { size, fingerprint, downloaded, thumbnail } = value;
  const status = SHELF_ROW_STATUSES.find((candidate) => candidate === value.status);
  if (!isCount(size) || status === undefined || typeof thumbnail !== 'boolean') return undefined;
  if (fingerprint !== undefined && !(isText(fingerprint) && SHA256_HEX.test(fingerprint))) return undefined;
  if (downloaded !== undefined && !(isText(downloaded) && SHA256_HEX.test(downloaded))) return undefined;
  const metadata = value.metadata === undefined ? undefined : decodeMetadata(value.metadata);
  if (value.metadata !== undefined && metadata === undefined) return undefined;
  return {
    ...key,
    ...(downloaded === undefined ? {} : { downloaded }),
    size,
    status,
    thumbnail,
    ...(fingerprint === undefined ? {} : { fingerprint }),
    ...(metadata === undefined ? {} : { metadata }),
  };
}

function decodeShelfPage(value: unknown): ShelfPage | undefined {
  if (!isRecord(value)) return undefined;
  const { scope, unread, listingComplete } = value;
  const rows = decodeList(value.rows, decodeShelfRow, SHELF_PAGE_SIZE);
  if (scope !== 'current' && scope !== 'not-current') return undefined;
  if (rows === undefined || !isCount(unread) || typeof listingComplete !== 'boolean') return undefined;
  const next = value.next === undefined ? undefined : decodeKey(value.next);
  if (value.next !== undefined && next === undefined) return undefined;
  return { scope, rows, unread, listingComplete, ...(next === undefined ? {} : { next }) };
}

function decodeThumbnailReply(value: unknown): CoverImage | null | undefined {
  if (value === null) return null;
  if (!isRecord(value)) return undefined;
  const { encoded } = value;
  const mime = THUMBNAIL_MIMES.find((candidate) => candidate === value.mime);
  if (mime === undefined || !isText(encoded) || encoded.length > Math.ceil(MAX_THUMBNAIL_BYTES / 3) * 4) {
    return undefined;
  }
  const bytes = decodeBytes(encoded);
  if (bytes === undefined || bytes.length === 0 || bytes.length > MAX_THUMBNAIL_BYTES) return undefined;
  return { mime, bytes };
}

/** One match per asked book, in the asked order: anything else would attribute a presence to the wrong book. */
function matchesDecoder(books: readonly { bookId: string }[]): Decoder<SourceMatch[]> {
  return (value) => {
    if (!Array.isArray(value) || value.length !== books.length) return undefined;
    const matches: SourceMatch[] = [];
    for (const [index, item] of value.entries()) {
      if (!isRecord(item) || item.bookId !== books[index].bookId) return undefined;
      const { objectConfirmed } = item;
      const presence = (['listed', 'absent', 'unknown'] as const).find((candidate) => candidate === item.presence);
      const rows = decodeList(item.rows, decodeKey, Number.MAX_SAFE_INTEGER);
      if (presence === undefined || rows === undefined || typeof objectConfirmed !== 'boolean') return undefined;
      matches.push({ bookId: books[index].bookId, presence, rows, objectConfirmed });
    }
    return matches;
  };
}

const decodeUnit: Decoder<null> = (value) => (value === null ? null : undefined);

/**
 * Invokes one command. A native rejection becomes `{ok: false, code}`; any other
 * rejection or an undecodable reply throws the fixed `provider-request-failed`
 * error, so provider or database text never reaches a caller.
 */
async function call<T>(
  command: string,
  args: Record<string, unknown>,
  decode: Decoder<T>,
): Promise<RemoteReply<T>> {
  let value: unknown;
  try {
    value = await invoke<unknown>(command, args);
  } catch (error) {
    const code = nativeCode(error);
    if (code === undefined) throw syncFailure('provider-request-failed');
    return { ok: false, code };
  }
  const decoded = decode(value);
  if (decoded === undefined) throw syncFailure('provider-request-failed');
  return { ok: true, value: decoded };
}

/**
 * The adapter for one approved provider session, or `undefined` in the browser
 * preview, where there is no native host and nothing to discover or read.
 *
 * Every command repeats the session triple the native gates check; the session
 * generation is what makes a reply that outlived its session fail natively.
 */
export function nativeRemoteLibrary(session: ProviderSession): RemoteLibraryPort | undefined {
  if (!isTauri()) return undefined;
  const { kind, destination } = session;
  const approved = { kind, session: session.session, destination };
  return {
    discover: () => call('discover_remote_files', approved, decodeReport),
    list: (query) =>
      call(
        'list_remote_files',
        { provider: kind, status: query.status ?? null, afterPath: query.afterPath ?? null, limit: query.limit ?? null },
        decodeRows,
      ),
    readRange: (file, offset, length) =>
      call(
        'read_remote_range',
        { ...approved, path: file.path, revision: file.revision, offset, length },
        rangeDecoder(length),
      ),
    download: (file, maxBytes, options) =>
      call(
        'download_remote_file',
        {
          ...approved,
          path: file.path,
          revision: file.revision,
          maxBytes,
          purpose: options?.purpose ?? 'extraction',
          ...(options?.transfer === undefined ? {} : { transfer: options.transfer }),
          ...(options?.onProgress === undefined ? {} : { progress: progressChannel(options.onProgress) }),
        },
        decodeDownload,
      ),
    downloadObject: (bookId, transfer, onProgress) =>
      call(
        'download_remote_object',
        {
          ...approved,
          bookId,
          transfer,
          ...(onProgress === undefined ? {} : { progress: progressChannel(onProgress) }),
        },
        decodeObjectDownload,
      ),
    cancelDownload: (transfer) => call('cancel_remote_download', { transfer }, decodeCancel),
    cancelDiscovery: () => call('cancel_remote_discovery', {}, decodeCancel),
    recordObject: (bookId) => call('record_remote_object', { ...approved, bookId }, decodeUnit),
    record: (file, recording) =>
      call(
        'record_remote_metadata',
        {
          ...approved,
          path: file.path,
          revision: file.revision,
          status: recording.status,
          metadata: recording.status === 'ready' ? recording.metadata : null,
          thumbnail:
            recording.status === 'ready' && recording.thumbnail !== undefined
              ? { mime: recording.thumbnail.mime, encoded: encodeBinary(recording.thumbnail.bytes.slice().buffer) }
              : null,
        },
        decodeUnit,
      ),
    link: (file, sha256) =>
      call('link_remote_file', { ...approved, path: file.path, revision: file.revision, sha256 }, decodeLink),
  };
}

/** The local shelf reads of one provider, or `undefined` in the browser preview. */
export function nativeRemoteShelf(provider: ProviderKind): RemoteShelfPort | undefined {
  if (!isTauri()) return undefined;
  return {
    shelf: (after) =>
      call(
        'list_remote_shelf',
        { provider, after: after === undefined ? null : { path: after.path, revision: after.revision } },
        decodeShelfPage,
      ),
    thumbnail: (file) =>
      call('read_remote_thumbnail', { provider, path: file.path, revision: file.revision }, decodeThumbnailReply),
    matchSources: (books) =>
      call(
        'match_listed_sources',
        {
          provider,
          // Only the two declared keys: journal sources also carry a size.
          books: books.map(({ bookId, sources }) => ({
            bookId,
            sources: sources.map(({ path, revision }) => ({ path, revision })),
          })),
        },
        matchesDecoder(books),
      ),
  };
}
