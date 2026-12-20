// SPDX-License-Identifier: MPL-2.0
/**
 * First open of a discovered remote EPUB (LIB-002, LIB-009, spec 10.8): download the
 * listed file, check it against what native attested, install it through the guarded
 * selected-download path (or, for a book the journal has never seen, create it), link the remote row to the book and build the journal change
 * that records the source.
 *
 * One job: the order and the outcome model of that flow. Every effect is an injected
 * port, so this module knows neither Tauri nor the journal repository, and the caller
 * composes the real ones (`nativeDiscoveredDownload`). Expected outcomes are typed
 * values. Cancellation has two shapes: the application flow going stale (checked after
 * the download and after the review, before anything is installed) is the typed
 * `refused` / `cancelled` value, like the install path's own; a native `cancelled`
 * code or any other failure that is not modelled here rejects with the closed sync
 * error of its code and is never turned into a value.
 *
 * Order and why:
 * 1. `download`: the SHA-256 is computed natively; the book id is unknown before it. The
 *    flow generation is captured before it, so a cancel during a 50 MiB transfer installs
 *    and links nothing.
 * 2. `verifyPublication` over the bytes with that SHA-256 (size, identity, DRM and ZIP
 *    preflight), so nothing unverified reaches the install path. The bytes are copied
 *    once here and verified again by the install path, which re-verifies by design.
 *    A caller that knows which book it wants passes `expected`: other bytes are refused
 *    before anything else. Bytes that are the attested ones but fail the preflight are
 *    recorded `unsupported` on the listed row (`record`), so the shelf says so.
 * 3. `review` of the journal for that id, then `install`. A removed or conflicted book
 *    and uncaptured local edits end here with nothing written. The install port takes the
 *    mutation lease before any canonical read and releases it in its own `finally`; a
 *    busy reader or contention is a deferral, never a retry here.
 *    A book the journal has never seen goes to `create` instead, which authors its
 *    journal entry (source included) and installs it in one native transaction.
 * 4. `link`: native sets the row's fingerprint, and only for the hash it attested. A
 *    failure here comes after a committed install, so it is `installed-unlinked` (the
 *    book is on the device and a retry links it), not a bare rejection.
 * 5. `withLinkedSource` builds the book change. The journal value, not the link status,
 *    decides whether one is produced: a source already recorded yields `change: null`.
 *    Appending it stays with the caller, who must use exactly the returned `parents`
 *    (the head ids `review` read the value from) under the journal CAS, or a concurrent
 *    head would be overwritten. A created book already records the source. A book that
 *    already has the most sources the format allows opens with `change: null`.
 *
 * Nothing here touches an upload path. Whether a linked book needs its own
 * content-addressed copy is decided at publication (exception A in `publications.ts`).
 *
 * Callers must know two things. Re-opening an already linked file downloads it first,
 * so a caller that already knows the row is linked should route it to the local book
 * instead of calling this. Two opens of the same book are not serialised here: run one
 * per book id at a time (single-flight), or let the second re-review, since the first
 * moves the head.
 *
 * What native does when a file vanishes (LIB-002) is not repeated here: a WebDAV 404 on
 * download retires the row, a complete listing retires what it no longer sees, and both
 * delete a never-linked row and keep a linked one as `no-remote-copy`, which a link then
 * refuses as `remote-file-gone`. This module only reports it.
 *
 * `nativeDiscoveredDownload` in `native-coordinator.ts` composes this flow, and
 * `cloud-download.ts` drives it from a tapped card.
 */
import { withLinkedSource, type BookValue, type Change } from './journal';
import type { DeferredReason, RefusedReason } from './materialization-contract';
import { syncFailure, type SyncErrorCode } from './provider-session';
import { MAX_PUBLICATION_BYTES, verifyPublication } from './publications';
import { ProtectedPublicationError } from '../epub-validation';
import type { RemoteFileKey, RemoteLibraryPort } from './remote-library';
import type {
  SelectedBookTransferConfirmation,
  SelectedTransferResult,
  TransferFlowControl,
} from './selected-book';
import type { UnknownBook, UnknownBookResult } from './unknown-book';

/** The one sentence shown when the file cannot be fetched because the device is offline. */
export const OFFLINE_MESSAGE = "This book isn't on this device yet. Connect to download it.";

/** What the journal says about the downloaded SHA-256. */
export type DiscoveredBookReview =
  /** No journal entry has this id: the book is created from the downloaded bytes. */
  | { kind: 'unknown' }
  | {
      kind: 'known';
      /** The current head's value, which the source is added to. */
      value: BookValue;
      /** The operation ids of the head(s) `value` was read from: the parents of a resulting change. */
      heads: string[];
      /** The reviewed transfer, or `null` when the bytes are already on this device. */
      install: SelectedBookTransferConfirmation | null;
    }
  /** The book was removed here or in the journal. */
  | { kind: 'removed' }
  /** The journal holds concurrent versions that the user has not resolved. */
  | { kind: 'conflicted' }
  /** Local edits are not captured yet, so the journal cannot answer. */
  | { kind: 'capture-pending' };

export interface DiscoveredDownloadPorts {
  remote: Pick<RemoteLibraryPort, 'download' | 'link' | 'record'>;
  /** The application flow: a stale generation means the user dismissed this open. */
  flow: TransferFlowControl;
  review(sha256: string): Promise<DiscoveredBookReview>;
  /** The guarded install; it owns the book lease from acquisition to its `finally`. */
  install(bytes: ArrayBuffer, confirmation: SelectedBookTransferConfirmation): Promise<SelectedTransferResult>;
  /** Journals and installs a never-seen book; it owns the book lease like `install`. */
  create(book: UnknownBook): Promise<UnknownBookResult>;
}

/** A refusal by native of one specific link; the book is installed but the row stays unlinked. */
export type LinkRefusal = 'no-catalog-book' | 'not-downloaded' | 'hash-mismatch';

/** Native codes of a link that failed after the install, which a retry can resolve. */
export type UnlinkedReason = 'invalid-request' | 'invalid-remote-path' | 'storage-error';

export type DiscoveredDownloadResult =
  /**
   * `change` is the book operation to append, or `null` when the source was already
   * recorded. Append it with exactly `parents`. `leaseReleaseFailed` means the install
   * committed but its lease release failed: not plain success.
   */
  | { kind: 'opened'; bookId: string; change: Change | null; parents: string[]; leaseReleaseFailed?: true }
  | { kind: 'offline'; message: typeof OFFLINE_MESSAGE }
  /** The path is now listed under another revision; the old linked book is kept. */
  | { kind: 'revision-changed' }
  /** The provider no longer has the file; native marked or removed the row (LIB-002). */
  | { kind: 'remote-file-gone' }
  | { kind: 'deferred'; reason: DeferredReason | 'download-busy' | 'capture-pending' }
  | { kind: 'refused'; reason: RefusedReason | 'conflicted' }
  | { kind: 'verification-failed' }
  | { kind: 'link-refused'; reason: LinkRefusal }
  /** The book is installed on this device but the link failed; opening again retries it. */
  | { kind: 'installed-unlinked'; bookId: string; reason: UnlinkedReason }
  | { kind: 'source-refused'; reason: 'sources-full' | 'invalid-link' };

/** The outcomes shared by the download, the recording and the link: a modelled native code, or `undefined`. */
function modelledRefusal(code: SyncErrorCode): DiscoveredDownloadResult | undefined {
  if (code === 'offline') return { kind: 'offline', message: OFFLINE_MESSAGE };
  if (code === 'revision-changed') return { kind: 'revision-changed' };
  if (code === 'remote-file-gone') return { kind: 'remote-file-gone' };
  return undefined;
}

/** The unlinked codes a retry can resolve, or `undefined`: any other code rejects. */
function unlinkedReason(code: SyncErrorCode): UnlinkedReason | undefined {
  if (code === 'invalid-request' || code === 'invalid-remote-path' || code === 'storage-error') return code;
  return undefined;
}

/**
 * The errors `verifyPublication` raises for bytes it refuses: a plain `Error` (size,
 * identity, ZIP safety) or a protected publication. A `TypeError`, `DOMException` or any
 * other class is a defect and must reject, not read as a bad file.
 */
function isVerificationRefusal(error: unknown): boolean {
  return error instanceof ProtectedPublicationError ||
    (error instanceof Error && error.constructor === Error);
}

/**
 * Whether these are the bytes `id` names. Separates a file that fails the preflight,
 * which is a fact about the listed file, from bytes that do not match their attestation.
 */
async function isAttestedContent(id: string, bytes: ArrayBuffer): Promise<boolean> {
  const digest = await crypto.subtle.digest('SHA-256', bytes);
  return Array.from(new Uint8Array(digest), b => b.toString(16).padStart(2, '0')).join('') === id;
}

const CANCELLED: DiscoveredDownloadResult = { kind: 'refused', reason: 'cancelled' };

/**
 * Opens one listed remote file. Resolves a typed outcome for every expected result and
 * rejects for a native cancellation or any failure that is not modelled. `expected` is
 * the SHA-256 of the book the caller wants; other bytes are `verification-failed`.
 */
export async function downloadDiscovered(
  ports: DiscoveredDownloadPorts,
  file: RemoteFileKey,
  expected?: string,
): Promise<DiscoveredDownloadResult> {
  const generation = ports.flow.generation();
  const download = await ports.remote.download(file, MAX_PUBLICATION_BYTES);
  if (!ports.flow.isCurrent(generation)) return CANCELLED;
  if (!download.ok) {
    // One download at a time natively: a second one waits for the first.
    if (download.code === 'contention') return { kind: 'deferred', reason: 'download-busy' };
    const modelled = modelledRefusal(download.code);
    if (modelled) return modelled;
    throw syncFailure(download.code);
  }
  const { sha256, size, bytes } = download.value;
  const buffer = bytes.slice().buffer;
  if (buffer.byteLength !== size) return { kind: 'verification-failed' };
  if (expected !== undefined && sha256 !== expected) return { kind: 'verification-failed' };
  try {
    await verifyPublication(sha256, buffer);
  } catch (error) {
    if (!isVerificationRefusal(error)) throw error;
    if (await isAttestedContent(sha256, buffer)) {
      const recorded = await ports.remote.record(file, { status: 'unsupported' });
      if (!recorded.ok) {
        const modelled = modelledRefusal(recorded.code);
        if (modelled) return modelled;
        throw syncFailure(recorded.code);
      }
    }
    return { kind: 'verification-failed' };
  }

  const review = await ports.review(sha256);
  if (!ports.flow.isCurrent(generation)) return CANCELLED;
  if (review.kind === 'removed' || review.kind === 'conflicted') return { kind: 'refused', reason: review.kind };
  if (review.kind === 'capture-pending') return { kind: 'deferred', reason: review.kind };
  let leaseReleaseFailed = false;
  if (review.kind === 'unknown') {
    const created = await ports.create({
      bookId: sha256,
      bytes: buffer,
      source: { path: file.path, revision: file.revision, size },
      isCurrent: () => ports.flow.isCurrent(generation),
    });
    if (created.kind !== 'created') return created;
    leaseReleaseFailed = created.leaseReleaseFailed === true;
  } else if (review.install !== null) {
    if (review.install.selection.bookId !== sha256) return { kind: 'refused', reason: 'invalid-selection' };
    const installed = await ports.install(buffer, review.install);
    if (installed.status === 'outcome') {
      const { outcome } = installed;
      leaseReleaseFailed = installed.leaseReleaseFailed === true;
      switch (outcome.kind) {
        case 'deferred':
          return { kind: 'deferred', reason: outcome.reason };
        case 'refused':
          return { kind: 'refused', reason: outcome.reason };
        case 'applied':
        case 'unchanged':
          break;
        default: {
          const unhandled: never = outcome;
          throw new Error('Unhandled install outcome ' + JSON.stringify(unhandled));
        }
      }
    }
    // `already-local` means the bytes are installed: continue to the link.
  }

  const link = await ports.remote.link(file, sha256);
  if (!link.ok) {
    const modelled = modelledRefusal(link.code);
    if (modelled) return modelled;
    const reason = unlinkedReason(link.code);
    if (reason === undefined) throw syncFailure(link.code);
    return { kind: 'installed-unlinked', bookId: sha256, reason };
  }
  if (link.value !== 'linked' && link.value !== 'already-linked') {
    return { kind: 'link-refused', reason: link.value };
  }

  const opened = {
    kind: 'opened' as const,
    bookId: sha256,
    ...(leaseReleaseFailed ? { leaseReleaseFailed: true as const } : {}),
  };
  // A created book was journalled with its source: nothing is left to append.
  if (review.kind === 'unknown') return { ...opened, change: null, parents: [] };

  const recorded = withLinkedSource(review.value, { path: file.path, revision: file.revision, size });
  if (recorded.kind === 'invalid-link') return { kind: 'source-refused', reason: recorded.kind };
  // The journal value decides: an already recorded source returns the very same value,
  // and a full source list records nothing more without blocking the open.
  const change: Change | null = recorded.kind === 'sources-full' || recorded.value === review.value
    ? null
    : { kind: 'book', bookId: sha256, value: recorded.value };
  return { ...opened, change, parents: [...review.heads] };
}
