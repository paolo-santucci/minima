/* SPDX-License-Identifier: MPL-2.0 */
/**
 * Creates a book the journal has never seen from a discovered file's verified bytes
 * (LIB-002: a new SHA-256 becomes a book entry with that identity).
 *
 * One job: describe the book from those bytes and have the journal author and install
 * it under the mutation lease. The journal operation and the bytes commit together
 * (`PersistentJournalRepository.createBook`): a journalled book without local bytes
 * would block publication of the whole journal.
 */
import { extractRemoteBook, type RemoteFileRef } from '../remote-extraction';
import type { NativeBookLeasePort, ReaderSessionGate } from './inactive-highlights';
import { withLinkedSource, type BookValue } from './journal';
import type { DeferredReason } from './materialization-contract';

export interface UnknownBookPorts {
  gate: ReaderSessionGate;
  leases: NativeBookLeasePort;
  journal: {
    createBook(id: string, value: BookValue, bytes: ArrayBuffer, isCurrent: () => boolean): Promise<boolean>;
  };
}

export interface UnknownBook {
  bookId: string;
  /** Already verified against `bookId`, rights and format. */
  bytes: ArrayBuffer;
  /** The listed remote copy the bytes came from. */
  source: RemoteFileRef;
  /** False once the application flow was dismissed. */
  isCurrent(): boolean;
}

export type UnknownBookResult =
  /** `leaseReleaseFailed`: the book is committed but its lease release failed. */
  | { kind: 'created'; leaseReleaseFailed?: true }
  /** Busy book, unsaved local edits or a concurrent change: nothing was written. */
  | { kind: 'deferred'; reason: DeferredReason }
  | { kind: 'refused'; reason: 'cancelled' }
  | { kind: 'source-refused'; reason: 'sources-full' | 'invalid-link' };

/** Catalog value read from the bytes; an unreadable package falls back to the file name. */
async function describe(bytes: ArrayBuffer, source: RemoteFileRef): Promise<BookValue> {
  const view = new Uint8Array(bytes);
  const filename = source.path.slice(source.path.lastIndexOf('/') + 1);
  const extracted = await extractRemoteBook(source, {
    readRange: async () => ({ ok: false, code: 'range-unsupported' }),
    download: async () => ({ ok: true, value: { size: view.length, bytes: view } }),
  }, { rangeReads: false, signal: new AbortController().signal });
  if (extracted.status !== 'ready') {
    return { title: filename.replace(/\.epub$/i, ''), author: '', filename };
  }
  return { ...extracted.metadata, filename };
}

export async function createUnknownBook(ports: UnknownBookPorts, book: UnknownBook): Promise<UnknownBookResult> {
  const { bookId, bytes, source } = book;
  const recorded = withLinkedSource(await describe(bytes, source),
    { path: source.path, revision: source.revision, size: source.size });
  if (recorded.kind !== 'linked') return { kind: 'source-refused', reason: recorded.kind };

  const access = await ports.gate.acquire(bookId, 'mutation', ports.leases);
  if (access.kind === 'deferred') return { kind: 'deferred', reason: access.reason };
  let result: UnknownBookResult | undefined;
  try {
    if (!book.isCurrent()) return { kind: 'refused', reason: 'cancelled' };
    if (await ports.journal.createBook(bookId, recorded.value, bytes, book.isCurrent)) {
      result = { kind: 'created' };
    } else {
      result = book.isCurrent() ? { kind: 'deferred', reason: 'contention' } : { kind: 'refused', reason: 'cancelled' };
    }
    return result;
  } finally {
    try {
      await access.lease.release();
    } catch (error) {
      // A failed release cannot revoke a committed book; report both.
      if (result?.kind !== 'created') throw error;
      result.leaseReleaseFailed = true;
    }
  }
}
