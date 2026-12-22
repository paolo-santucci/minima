// SPDX-License-Identifier: MPL-2.0
/**
 * The cover pass of one synchronization run (LIB-016): upload the thumbnails this device holds,
 * then fetch the covers of books it does not hold, one book at a time.
 *
 * The pass is best effort and never part of the run's outcome: a refusal, a rejected call or a
 * broken listing is counted and the next book goes on, so a cover problem cannot fail the
 * journal, the publication of a book or the projection. Cancellation of the run is checked
 * before every book, so a cancelled run starts no further cover transfer. No cover bytes cross
 * this module: the native commands read and write the thumbnail store themselves.
 */
import type { SyncErrorCode } from './provider-session';
import type { CoverDownload, CoverUpload, RemoteReply } from './remote-library';

/** Network uploads (an uploaded or present reply) one run may make; the rest wait for the next run. */
export const MAX_COVER_UPLOADS = 200;

/** Network downloads (a stored, missing or invalid cover) one run may make; the rest wait. */
export const MAX_COVER_DOWNLOADS = 200;

/** Failures of single books, in a row across both loops, after which the pass gives up. */
export const MAX_CONSECUTIVE_FAILURES = 5;

/**
 * Refusals that apply to every book (no network, a lost or unapproved session, a rejected
 * credential or destination): the next call would meet the same one, so the pass stops there.
 * Any other code (provider-request-failed, invalid-request, storage-error...) belongs to one book.
 */
const SYSTEMIC_CODES: readonly SyncErrorCode[] = [
  'offline', 'timed-out', 'reauthorization-required', 'stale-session', 'unapproved', 'unverified',
  'inactive', 'verification-failed', 'destination-mismatch', 'invalid-destination',
  'caller-authorization-rejected', 'credential-absent', 'invalid-credential', 'invalid-app-key',
  'secure-storage-unavailable', 'secure-storage-denied', 'secure-storage-error',
  'webdav-folder-unusable', 'runtime-unavailable',
];

/** Upload replies that reached the provider. Native cannot tell a recorded present from a create conflict. */
const NETWORK_UPLOADS: readonly CoverUpload[] = ['uploaded', 'present'];

/** Download replies that reached the provider. The others were answered from local state. */
const NETWORK_DOWNLOADS: readonly CoverDownload[] = ['stored', 'missing', 'invalid'];

export interface CoverPassPorts {
  /** Ids of the books whose content this device holds (the set exception B uses). */
  held(): Promise<readonly string[]>;
  /** Ids of the books the merged journal shows as live and unconflicted, in a stable order. */
  live(): Promise<readonly string[]>;
  upload(bookId: string): Promise<RemoteReply<CoverUpload>>;
  download(bookId: string): Promise<RemoteReply<CoverDownload>>;
}

export interface CoverPassControl {
  cancelled(): boolean;
}

/** Why the pass ended early: a systemic refusal, or too many failures of single books in a row. */
export type CoverPassStop = SyncErrorCode | 'failures';

export interface CoverPassReport {
  /** Covers written to the provider by this run. */
  readonly uploaded: number;
  /** Covers stored on this device by this run; the shelf rereads its covers when above zero. */
  readonly stored: number;
  /** Refused or failed calls and failed listings, counted and otherwise ignored. */
  readonly errors: number;
  /** What ended the pass early, or `null` when it ran to its end (or was cancelled). */
  readonly stopped: CoverPassStop | null;
}

/**
 * Runs the pass. It resolves with the counts and never rejects: every port failure is counted.
 * Uploads go first, then downloads for the live journal books this device does not hold. Each
 * loop is bounded by its own network budget (`MAX_COVER_UPLOADS`, `MAX_COVER_DOWNLOADS`). Both stop
 * at a systemic refusal (see `SYSTEMIC_CODES`) and after `MAX_CONSECUTIVE_FAILURES` failed calls
 * in a row, counted across the two loops and reset by any answer.
 */
export async function runCoverPass(ports: CoverPassPorts, control: CoverPassControl): Promise<CoverPassReport> {
  let uploaded = 0;
  let stored = 0;
  let errors = 0;
  let failuresInARow = 0;
  let stopped: CoverPassStop | null = null;
  let held: readonly string[];
  let live: readonly string[];
  try {
    held = await ports.held();
    live = await ports.live();
  } catch {
    return { uploaded, stored, errors: 1, stopped };
  }
  /** Counts one failed call and decides whether the pass goes on. */
  const failed = (code?: SyncErrorCode): void => {
    errors++;
    failuresInARow++;
    if (code !== undefined && SYSTEMIC_CODES.includes(code)) stopped = code;
    else if (failuresInARow >= MAX_CONSECUTIVE_FAILURES) stopped = 'failures';
  };
  let networkUploads = 0;
  for (const bookId of held) {
    // The bound counts only replies that used the network: a book without a thumbnail costs nothing.
    if (control.cancelled() || stopped !== null || networkUploads >= MAX_COVER_UPLOADS) break;
    try {
      const reply = await ports.upload(bookId);
      if (!reply.ok) {
        failed(reply.code);
        continue;
      }
      failuresInARow = 0;
      if (NETWORK_UPLOADS.includes(reply.value)) networkUploads++;
      if (reply.value === 'uploaded') uploaded++;
    } catch {
      failed();
    }
  }
  const heldIds = new Set(held);
  let networkDownloads = 0;
  for (const bookId of live) {
    if (control.cancelled() || stopped !== null || networkDownloads >= MAX_COVER_DOWNLOADS) break;
    if (heldIds.has(bookId)) continue;
    try {
      const reply = await ports.download(bookId);
      if (!reply.ok) {
        failed(reply.code);
        continue;
      }
      failuresInARow = 0;
      if (NETWORK_DOWNLOADS.includes(reply.value)) networkDownloads++;
      if (reply.value === 'stored') stored++;
    } catch {
      failed();
    }
  }
  return { uploaded, stored, errors, stopped };
}
