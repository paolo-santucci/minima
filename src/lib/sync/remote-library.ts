// SPDX-License-Identifier: MPL-2.0
/**
 * Typed native adapter for the remote library commands (LIB-008, LIB-009):
 * `discover_remote_files`, `list_remote_files`, `read_remote_range`,
 * `download_remote_file`, `record_remote_metadata` and `link_remote_file`.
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
 * Nothing constructs this adapter yet: the sync cycle and the UI do not use it.
 */
import { invoke, isTauri } from '@tauri-apps/api/core';
import type { CoverImage, RemoteBookMetadata } from '../remote-extraction';
import { decodeBinary, encodeBinary } from './native-http';
import { SYNC_ERROR_CODES, syncFailure, type ProviderSession, type SyncErrorCode } from './provider-session';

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

export interface RemoteLibraryPort {
  discover(): Promise<RemoteReply<DiscoveryReport>>;
  list(query: ListQuery): Promise<RemoteReply<RemoteFileRow[]>>;
  readRange(file: RemoteFileKey, offset: number, length: number): Promise<RemoteReply<RangeRead>>;
  /** One whole download at a time natively: a second concurrent call is `contention`. */
  download(file: RemoteFileKey, maxBytes: number): Promise<RemoteReply<DownloadedFile>>;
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
    download: (file, maxBytes) =>
      call(
        'download_remote_file',
        { ...approved, path: file.path, revision: file.revision, maxBytes },
        decodeDownload,
      ),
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
