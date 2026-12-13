/* SPDX-License-Identifier: MPL-2.0 */
import { invoke, isTauri } from '@tauri-apps/api/core';
import { encodeBinary } from './native-http';
import { PersistentJournalRepository, type PendingSnapshot, type StorageSnapshot } from './persistent';
import { syncFailure, syncRejection } from './provider-session';

/** Runtime decoder for one journal-store reply; `null` rejects the shape. */
type Decoder<T> = (value: unknown) => T | null;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function decodeBoolean(value: unknown): boolean | null {
  return typeof value === 'boolean' ? value : null;
}

function decodePending(value: unknown): PendingSnapshot | null {
  if (!isRecord(value)) return null;
  const { sequence, kind, bookId, payload, capturedAt } = value;
  if (typeof sequence !== 'number' || !Number.isSafeInteger(sequence) || sequence <= 0) {
    return null;
  }
  if (kind !== 'book' && kind !== 'state') return null;
  if (typeof bookId !== 'string' || typeof payload !== 'string' || typeof capturedAt !== 'string') {
    return null;
  }
  return { sequence, kind, bookId, payload, capturedAt };
}

function decodeSnapshot(value: unknown): StorageSnapshot | null {
  if (!isRecord(value)) return null;
  const { revision, document, pending } = value;
  if (typeof revision !== 'number' || !Number.isSafeInteger(revision) || revision < 0) {
    return null;
  }
  if (document !== null && typeof document !== 'string') return null;
  const snapshot = pending === null ? null : decodePending(pending);
  if (snapshot === null && pending !== null) return null;
  return { revision, document, pending: snapshot };
}

/**
 * Invokes one journal-store command and validates both directions of the
 * boundary. A native `{code, message}` rejection is preserved as a typed error;
 * any other rejection or an undecodable success shape becomes the fixed
 * `storage-error`, so a raw database string, path or provider text never
 * reaches a caller.
 */
async function storeCommand<T>(
  command: string,
  args: Record<string, unknown>,
  decode: Decoder<T>,
): Promise<T> {
  let value: unknown;
  try {
    value = await invoke<unknown>(command, args);
  } catch (error) {
    throw syncRejection(error, 'storage-error');
  }
  const decoded = decode(value);
  if (decoded === null) throw syncFailure('storage-error');
  return decoded;
}

/** Native-only; browser preview remains local and does not stage cloud changes. */
export function nativeJournalRepository(): PersistentJournalRepository | undefined {
  if (!isTauri()) return undefined;
  return new PersistentJournalRepository({
    insertBook: (revision,document,next,bytes) => storeCommand('insert_sync_book',{
      revision,document,next,encoded:encodeBinary(bytes),
    },decodeBoolean),
    resolveBookConflict: (revision,document,expected,next,selectedId) => storeCommand('resolve_sync_book_conflict',{
      revision,document,expected,next,selectedId,
    },decodeBoolean),
    resolveRemoteBookConflict: (revision,document,bookId,candidateId,selectedId,choice) => storeCommand('resolve_sync_remote_book_conflict',{
      revision,document,bookId,candidateId,selectedId,choice,
    },decodeBoolean),
    applyBookMetadata: (revision,document,expected,next) => storeCommand('apply_sync_book_metadata',{
      revision,document,expected,next,
    },decodeBoolean),
    applyHighlights: (revision,document,expected,next) => storeCommand('apply_sync_highlights',{
      revision,document,expected,next,
    },decodeBoolean),
    read: includePending => storeCommand('read_sync_snapshot',{includePending},decodeSnapshot),
    commit: (revision,document,acknowledge) => storeCommand('commit_sync_snapshot',{
      revision,document,acknowledge:acknowledge ?? null,
    },decodeBoolean),
  });
}
