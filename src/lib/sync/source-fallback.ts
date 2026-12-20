/* SPDX-License-Identifier: MPL-2.0 */
/**
 * Uploads the minima copy of held books whose source files have all disappeared. It only reads the
 * journal and writes create-only objects and their confirmations, never the journal.
 */
import type { CycleControl } from './engine';
import type { Journal } from './journal';
import { liveBookSources, type PublicationTransfer } from './publications';
import type { DiscoveryReport } from './remote-library';
import type { PublicationPolicy } from './source-presence';

export interface FallbackReport {
  uploaded: number;
  /** Upload or confirmation failed; left unconfirmed, so a later cycle retries it. */
  failed: number;
  /** Candidates not attempted: over the synchronization's copy bound, or after cancellation. */
  remaining: number;
  skipped?: 'listing-incomplete' | 'not-reconciled' | 'cancelled';
}

/**
 * Candidates are live books with sources that this device holds, whose presence is `absent` and whose
 * copy is not yet confirmed, taken in id order within what the publication of the same
 * synchronization left of the transfer's copy bound. Nothing runs unless the publish was reconciled and
 * this run's listing is complete. Cancellation is reported, not thrown.
 *
 * @throws when the journal or the held books cannot be read; nothing has been uploaded then.
 */
export async function runSourceFallback(
  ports: { journal(): Promise<Journal>; policy: PublicationPolicy; transfer: Pick<PublicationTransfer, 'ensureRemote' | 'admitCopy'> },
  listing: DiscoveryReport | null,
  control: CycleControl,
  reconciled: boolean,
): Promise<FallbackReport> {
  const report: FallbackReport = { uploaded: 0, failed: 0, remaining: 0 };
  if (!reconciled) return { ...report, skipped: 'not-reconciled' };
  if (listing?.status !== 'complete') return { ...report, skipped: 'listing-incomplete' };
  // Tells the cancellation sentinel apart from a failed transfer, which must not stop the others.
  let cancelled = false;
  const tracked: CycleControl = {
    checkpoint() {
      try {
        control.checkpoint();
      } catch (error) {
        cancelled = true;
        throw error;
      }
    },
  };
  let candidates: string[] = [];
  let attempted = 0;
  try {
    tracked.checkpoint();
    const books = liveBookSources(await ports.journal());
    const held = await ports.policy.held();
    tracked.checkpoint();
    const sourced = Array.from(books, ([bookId, sources]) => ({ bookId, sources }))
      .filter(({ bookId, sources }) => sources.length && held.has(bookId));
    const matches = sourced.length ? await ports.policy.classify(sourced) : undefined;
    candidates = sourced.map(({ bookId }) => bookId)
      .filter(id => matches?.get(id)?.presence === 'absent' && !matches.get(id)?.objectConfirmed)
      .sort();
    for (const id of candidates) {
      tracked.checkpoint();
      if (!ports.transfer.admitCopy(id)) continue;
      try {
        await ports.transfer.ensureRemote(id, tracked);
        await ports.policy.confirm(id);
        report.uploaded += 1;
      } catch (error) {
        if (cancelled) throw error;
        report.failed += 1;
      }
      attempted += 1;
    }
  } catch (error) {
    if (!cancelled) throw error;
    report.skipped = 'cancelled';
  }
  report.remaining = candidates.length - attempted;
  return report;
}
