// SPDX-License-Identifier: MPL-2.0
/**
 * Typed native adapter for the object download of a cloud card (LIB-012): the one
 * download slot of minima's own copy of a book, with progress and cancel.
 *
 * The adapter is the IPC boundary: it sends the arguments exactly as the native
 * commands declare them (camelCase), decodes and validates every reply, and turns
 * the native `{code, message}` rejection into a value, so an expected outcome
 * (a lost authorization, a download already running, a cancellation) is data for
 * the caller. A rejection that is not that shape, or a reply that does not decode,
 * is a broken boundary and throws the fixed `provider-request-failed` error. No
 * credential is handled here: the commands receive only the approved session object
 * and native code resolves the rest.
 */
import { Channel, invoke, isTauri } from '@tauri-apps/api/core';
import { decodeBinary } from './native-http';
import {
  SYNC_ERROR_CODES,
  syncFailure,
  type ProviderSession,
  type SyncErrorCode,
} from './provider-session';

/** A native answer: the decoded value, or the closed native error code that refused it. */
export type RemoteReply<T> = { ok: true; value: T } | { ok: false; code: SyncErrorCode };

export interface DownloadedFile {
  size: number;
  /** Lower-case hex SHA-256 computed natively over exactly `bytes`. */
  sha256: string;
  bytes: Uint8Array;
}

/** Names one transfer so that it can be cancelled: 8 to 64 characters of `[A-Za-z0-9-]`. */
export type TransferId = string;

export interface TransferProgress {
  received: number;
  /** `null` when the server does not state a size. */
  total: number | null;
}

/** The minima copy of a book, or `missing` when the provider holds none. */
export type ObjectDownload = { status: 'downloaded'; file: DownloadedFile } | { status: 'missing' };

const CANCEL_STATUSES = ['cancelling', 'not-running'] as const;
type CancelStatus = (typeof CANCEL_STATUSES)[number];

export interface RemoteLibraryPort {
  /**
   * Downloads the minima copy of a book, one at a time natively: a second concurrent call is
   * `contention`. The caller verifies that the hash is the book id.
   */
  downloadObject(
    bookId: string,
    transfer: TransferId,
    onProgress?: (progress: TransferProgress) => void,
  ): Promise<RemoteReply<ObjectDownload>>;
  /** Idempotent: `not-running` when `transfer` is not the active one. */
  cancelDownload(transfer: TransferId): Promise<RemoteReply<CancelStatus>>;
}

export type CoverUpload = 'uploaded' | 'present' | 'no-thumbnail';
export type CoverDownload = 'stored' | 'held' | 'not-projected' | 'not-due' | 'missing' | 'invalid';

/** The cover objects of one approved session (LIB-016); the commands carry no bytes. */
export interface CoverObjectsPort {
  /** Writes the device thumbnail of a held book to the provider, create-only (LIB-016). */
  uploadCover(bookId: string): Promise<RemoteReply<CoverUpload>>;
  /** Fetches and stores the cover of a book this device has no thumbnail for. */
  downloadCover(bookId: string): Promise<RemoteReply<CoverDownload>>;
}

export type CloudDeletion = 'deleted' | 'missing';
const CLOUD_DELETIONS: readonly CloudDeletion[] = ['deleted', 'missing'];

function decodeCloudDeletion(value: unknown): CloudDeletion | undefined {
  return isRecord(value) ? CLOUD_DELETIONS.find((status) => status === value.status) : undefined;
}

/** Deletes the EPUB and the cover of a book from the folder for good (LIB-018); only a confirmed cleanup calls it. */
export type DeleteCloudBook = (bookId: string) => Promise<RemoteReply<CloudDeletion>>;

const SHA256_HEX = /^[0-9a-f]{64}$/;

/** Decodes one reply; `undefined` rejects the shape. */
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

/** Base64 to bytes, or `undefined` when it is not valid base64. */
function decodeBytes(encoded: unknown): Uint8Array | undefined {
  if (typeof encoded !== 'string') return undefined;
  try {
    return new Uint8Array(decodeBinary(encoded));
  } catch {
    return undefined;
  }
}

function decodeDownload(value: unknown): DownloadedFile | undefined {
  if (!isRecord(value)) return undefined;
  const { size, sha256 } = value;
  const bytes = decodeBytes(value.bytes);
  if (bytes === undefined || !isCount(size) || size !== bytes.length) return undefined;
  if (typeof sha256 !== 'string' || !SHA256_HEX.test(sha256)) return undefined;
  return { size, sha256, bytes };
}

function decodeObjectDownload(value: unknown): ObjectDownload | undefined {
  if (!isRecord(value)) return undefined;
  if (value.status === 'missing') return { status: 'missing' };
  const file = value.status === 'downloaded' ? decodeDownload(value) : undefined;
  return file === undefined ? undefined : { status: 'downloaded', file };
}

const COVER_UPLOADS: readonly CoverUpload[] = ['uploaded', 'present', 'no-thumbnail'];
const COVER_DOWNLOADS: readonly CoverDownload[] = ['stored', 'held', 'not-projected', 'not-due', 'missing', 'invalid'];

/** An unknown status is a broken boundary and rejects the shape. */
function decodeCoverUpload(value: unknown): CoverUpload | undefined {
  return isRecord(value) ? COVER_UPLOADS.find((status) => status === value.status) : undefined;
}

function decodeCoverDownload(value: unknown): CoverDownload | undefined {
  return isRecord(value) ? COVER_DOWNLOADS.find((status) => status === value.status) : undefined;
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
 * The cover adapter for one approved provider session, or `undefined` in the browser preview.
 * Both commands take the session triple and the book id; the bytes stay native.
 */
export function nativeCoverObjects(session: ProviderSession): CoverObjectsPort | undefined {
  if (!isTauri()) return undefined;
  const { kind, destination } = session;
  const approved = { kind, session: session.session, destination };
  return {
    uploadCover: (bookId) => call('upload_cover_object', { ...approved, bookId }, decodeCoverUpload),
    downloadCover: (bookId) => call('download_cover_object', { ...approved, bookId }, decodeCoverDownload),
  };
}

/** The deletion for one approved provider session, or `undefined` in the browser preview. */
export function nativeCloudDeletion(session: ProviderSession): DeleteCloudBook | undefined {
  if (!isTauri()) return undefined;
  const { kind, destination } = session;
  return (bookId) => call('delete_cloud_book', { kind, session: session.session, destination, bookId }, decodeCloudDeletion);
}

/**
 * The adapter for one approved provider session, or `undefined` in the browser
 * preview, where there is no native host and nothing to download.
 *
 * The download repeats the session triple the native gates check; the session
 * generation is what makes a reply that outlived its session fail natively.
 */
export function nativeRemoteLibrary(session: ProviderSession): RemoteLibraryPort | undefined {
  if (!isTauri()) return undefined;
  const { kind, destination } = session;
  const approved = { kind, session: session.session, destination };
  return {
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
  };
}
