// SPDX-License-Identifier: MPL-2.0
/**
 * The bounded driver that extracts the metadata of listed remote files, one at a
 * time (LIB-009, spec §5.2).
 *
 * It walks the listing's `pending` rows, then its `failed` rows (a failure is
 * retried on the next cycle: the row keeps no attempt count, and a cycle is
 * always manual), at most {@link MAX_FILES_PER_CYCLE} files per run. Files are
 * strictly sequential, because native code admits one whole download at a time.
 * Every extraction result is persisted before the next file starts. There is no
 * timer, no retry loop and no auto-start: the caller runs it and awaits it.
 *
 * Outcomes that concern one file (its revision changed, it vanished) skip that
 * file, since the next listing refreshes it. Outcomes that concern the run (a
 * lost authorization, a download already in flight elsewhere, an ended session, an
 * abort) stop it and are reported in the summary. A rejection of a port that is
 * not a modelled outcome stops the run and propagates.
 */
import { extractRemoteBook, type ExtractionOutcome, type ExtractionPorts, type StopReason } from '../remote-extraction';
import { syncFailure } from './provider-session';
import type { RemoteFileRow, RemoteFileStatus, RemoteLibraryPort } from './remote-library';

/** Spec LIB-009: files handled per cycle. */
export const MAX_FILES_PER_CYCLE = 200;

/** The native listing's page ceiling. */
const PAGE_SIZE = 200;

/** The statuses that wait for an extraction, in the order they are served. */
const WAITING: readonly RemoteFileStatus[] = ['pending', 'failed'];

/** The reads, the listing and the recording the queue uses; the rest of the adapter is not its business. */
export type QueueLibrary = Pick<RemoteLibraryPort, 'list' | 'readRange' | 'download' | 'record'>;

export interface QueueOptions {
  /** The folder's probed range support (DAV-005), from the discovery report. */
  rangeReads: boolean | undefined;
  signal: AbortSignal;
  /** Shrinks a cover to a thumbnail (see `ExtractionPorts.makeThumbnail`); without it covers are attached as they are. */
  makeThumbnail?: ExtractionPorts['makeThumbnail'];
}

export type QueueStop =
  | 'aborted'
  | 'reauthorization-required'
  | 'contention'
  | 'session-ended'
  /** The device is offline, timed out or its local store failed: nothing was rewritten as failed. */
  | 'unavailable'
  | 'cycle-limit'
  /** The listing did not advance between pages, so it was abandoned instead of looped over. */
  | 'listing-inconsistent';

export interface QueueSummary {
  /** Files whose result was persisted: `ready + unsupported + failed`. */
  processed: number;
  ready: number;
  unsupported: number;
  failed: number;
  /** Files left for the next cycle: changed, vanished or no longer recordable. */
  skipped: number;
  /** Files native recording refused even as `unsupported`: left pending, counted in `skipped` too. */
  rejectedByNative: number;
  /** Why the run ended before the waiting files were exhausted; absent when it ran to the end. */
  stoppedBy?: QueueStop;
}

const STOP_OF: Record<StopReason, QueueStop> = {
  aborted: 'aborted',
  reauthorization: 'reauthorization-required',
  contention: 'contention',
  'session-ended': 'session-ended',
  unavailable: 'unavailable',
};

/**
 * Runs one extraction cycle over the listing.
 *
 * @returns the summary; `stoppedBy` says why a run ended early
 * @throws the fixed native error of a refused listing or recording that is not
 *   a modelled outcome, and any rejection of a port; files persisted before it keep their result
 */
export async function runExtractionQueue(library: QueueLibrary, options: QueueOptions): Promise<QueueSummary> {
  const summary: QueueSummary = { processed: 0, ready: 0, unsupported: 0, failed: 0, skipped: 0, rejectedByNative: 0 };
  const waiting = await collectWaiting(library, options.signal);
  if (waiting === 'aborted' || waiting === 'listing-inconsistent') return { ...summary, stoppedBy: waiting };

  for (const row of waiting.slice(0, MAX_FILES_PER_CYCLE)) {
    if (options.signal.aborted) return { ...summary, stoppedBy: 'aborted' };
    const file = { path: row.path, revision: row.revision, size: row.size };
    const outcome = await extractRemoteBook(
      file,
      {
        readRange: (offset, length) => library.readRange(file, offset, length),
        download: (maxBytes) => library.download(file, maxBytes),
        makeThumbnail: options.makeThumbnail,
      },
      options,
    );
    if (outcome.status === 'stop') return { ...summary, stoppedBy: STOP_OF[outcome.reason] };
    if (outcome.status === 'changed' || outcome.status === 'gone') {
      summary.skipped += 1;
      continue;
    }
    let stored = outcome.status;
    let recorded = await library.record(file, recordingOf(outcome));
    if (!recorded.ok && recorded.code === 'invalid-request' && outcome.status === 'ready') {
      // Native refused what extraction produced. The book cannot be catalogued from this file, so
      // say so once (a state that stops it being retried) instead of leaving it pending forever.
      recorded = await library.record(file, { status: 'unsupported' });
      stored = 'unsupported';
      if (!recorded.ok && recorded.code === 'invalid-request') summary.rejectedByNative += 1;
    }
    if (!recorded.ok && recorded.code === 'stale-session') return { ...summary, stoppedBy: 'session-ended' };
    if (!recorded.ok && isRowGone(recorded.code)) {
      summary.skipped += 1;
      continue;
    }
    if (!recorded.ok) throw syncFailure(recorded.code);
    summary.processed += 1;
    summary[stored] += 1;
  }
  return waiting.length > MAX_FILES_PER_CYCLE ? { ...summary, stoppedBy: 'cycle-limit' } : summary;
}

/** The row changed, left the listing or cannot be recorded any more: leave it for the next cycle. */
function isRowGone(code: string): boolean {
  return code === 'revision-changed' || code === 'invalid-request' || code === 'invalid-remote-path';
}

/** What is persisted for an extraction that ended with a result (the others never reach here). */
function recordingOf(outcome: Exclude<ExtractionOutcome, { status: 'changed' | 'gone' | 'stop' }>) {
  return outcome.status === 'ready'
    ? { status: 'ready' as const, metadata: outcome.metadata, thumbnail: outcome.thumbnail }
    : { status: outcome.status };
}

/**
 * The files to handle this cycle: `pending` rows by path, then `failed` rows,
 * collected up front and stopping once one more than the cycle limit is known, so
 * the summary can tell a cycle that ended at its limit from one that finished.
 * Rows without a revision cannot be read and are left out.
 */
async function collectWaiting(
  library: QueueLibrary,
  signal: AbortSignal,
): Promise<RemoteFileRow[] | 'aborted' | 'listing-inconsistent'> {
  const found: RemoteFileRow[] = [];
  for (const status of WAITING) {
    let afterPath: string | undefined;
    while (found.length <= MAX_FILES_PER_CYCLE) {
      if (signal.aborted) return 'aborted';
      const page = await library.list({ status, afterPath, limit: PAGE_SIZE });
      if (!page.ok) throw syncFailure(page.code);
      found.push(...page.value.filter((row) => row.revision !== ''));
      if (page.value.length < PAGE_SIZE) break;
      const last = page.value[page.value.length - 1].path;
      // The cursor must move forward, or a misbehaving listing would be paged over forever.
      if (afterPath !== undefined && !pathAfter(last, afterPath)) return 'listing-inconsistent';
      afterPath = last;
    }
  }
  return found;
}

/** Whether `a` sorts after `b` by code point, which is the native listing's UTF-8 byte order. */
function pathAfter(a: string, b: string): boolean {
  for (let i = 0, j = 0; i < a.length && j < b.length; ) {
    const x = a.codePointAt(i) ?? 0;
    const y = b.codePointAt(j) ?? 0;
    if (x !== y) return x > y;
    i += x > 0xffff ? 2 : 1;
    j += y > 0xffff ? 2 : 1;
  }
  return a.length > b.length;
}
