/* SPDX-License-Identifier: MPL-2.0 */
/**
 * Catalog metadata backfill (LIB-003): the reply of the native
 * `backfill_catalog_metadata` command and the loop that drains it.
 *
 * Each native call checks a bounded batch of stored books, so a library is
 * drained by calling it repeatedly. The loop lives here, away from the IPC
 * adapter and the UI, because its stop rules are the contract: it ends when
 * nothing is left, when a call made no progress (every remaining book is owned
 * by a reader or was unreadable), or at a hard bound on calls.
 */

/** Books handled by one call: `updated` were filled, `failed` were unreadable and
 * are marked so they are never retried. `remaining` counts every stored book still
 * unchecked after the call, including those skipped this round for a live lease. */
export interface BackfillReport {
  updated: number;
  remaining: number;
  failed: number;
}

/** Fixed notice when a drain fails: no native text, and not the sync or settings sentence. */
export const BACKFILL_FAILED_MESSAGE = 'Book details could not be read; the library still works.';

/** Upper bound on calls per drain: with the native default batch of 8 books this
 * covers over a thousand books, and the rest continues on the next launch. */
export const MAX_BACKFILL_CALLS = 128;

function isCount(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
}

/** Validates the native reply at the IPC boundary; `null` when it is malformed. */
export function decodeBackfillReport(value: unknown): BackfillReport | null {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return null;
  const { updated, remaining, failed } = value as Record<string, unknown>;
  if (!isCount(updated) || !isCount(remaining) || !isCount(failed)) return null;
  return { updated, remaining, failed };
}

/**
 * Calls `step` until it reports nothing remaining or makes no progress, awaiting
 * each call before the next, and returns the totals of `updated` and `failed`
 * with the last `remaining`. `isCancelled`, when given, is read before each call and again after
 * it, so an owner that went away (an unmounted view) stops the drain at the next
 * boundary; a call already in flight is not interrupted and its books keep their
 * outcome natively. A rejection of `step` propagates: books handled
 * before it keep their outcome natively, and a later drain continues from there.
 */
export async function backfillUntilDone(
  step: () => Promise<BackfillReport>,
  isCancelled: () => boolean = () => false,
): Promise<BackfillReport> {
  const total: BackfillReport = { updated: 0, remaining: 0, failed: 0 };
  for (let call = 0; call < MAX_BACKFILL_CALLS; call += 1) {
    if (isCancelled()) break;
    const report = await step();
    total.updated += report.updated;
    total.failed += report.failed;
    total.remaining = report.remaining;
    if (isCancelled() || report.remaining === 0 || report.updated + report.failed === 0) break;
  }
  return total;
}
