/* SPDX-License-Identifier: MPL-2.0 */
/**
 * Ordering of the shelf reloads and of the catalog metadata fill. The module
 * knows nothing of Svelte or storage: the owner injects the ports. It holds no
 * lock or lease; the native reader lease and the backfill's own bounds stay
 * authoritative.
 */

import type { BackfillReport } from './catalog-backfill';
import type { ShelfEntry } from './shelf';
import type { RemoteShelfPort } from './sync/remote-library';

export interface LibraryRefreshPorts {
  list(): Promise<ShelfEntry[]>;
  /** Drains the native backfill; resolves undefined when the store has none (preview). */
  fill(isCancelled: () => boolean): Promise<BackfillReport | undefined>;
  /** The only writer of the shelf. Called synchronously with the newest list. */
  publish(entries: ShelfEntry[]): void;
  /** Reached only from requestFill, to report a failed fill or re-list. */
  failed(stage: 'fill' | 'list', error: unknown): void;
  /** True once the owner has gone away. */
  isCancelled(): boolean;
}

export type ReloadOutcome = 'published' | 'superseded';

export interface LibraryRefresh {
  /**
   * Lists now. The result is published only if no reload started after this one
   * and the owner is not cancelled. Resolves 'published' once its list is
   * published, or rejects with its list error, when it is still the newest. A
   * superseded reload never resolves early: it waits until the newest reload has
   * settled (published or failed), then resolves 'superseded', so its caller
   * never acts on the shelf it started from. Its own list error is only logged;
   * the newest reload's caller reports a failure. A cancelled owner publishes
   * nothing and gets 'superseded'.
   */
  reload(): Promise<ReloadOutcome>;
  /**
   * Fills, then re-lists when the drain updated books or failed. Single flight
   * with a queue bound of one: a call during a drain marks one follow-up drain
   * and returns the running promise, and any number of such calls coalesce into
   * that follow-up. Never rejects: failures go to `ports.failed`. Once
   * `isCancelled()` is true it starts no further drain and publishes nothing; a
   * fill already in flight receives the same predicate and is not interrupted.
   */
  requestFill(): Promise<void>;
}

/**
 * Creates the refresh owner of one shelf.
 *
 * Ordering invariant: the generation advances when a reload starts, and a list
 * is published only if its generation is still current when it resolves, so an
 * older reply can never replace the result of a later change.
 */
export function libraryRefresh(ports: LibraryRefreshPorts): LibraryRefresh {
  let generation = 0;
  /** Settles, never rejecting, when the newest started reload has settled. */
  let newest: Promise<void> = Promise.resolve();
  let drain: Promise<void> | null = null;
  let followUp = false;

  async function reload(): Promise<ReloadOutcome> {
    const mine = ++generation;
    const listing = ports.list().then(entries => {
      if (mine !== generation || ports.isCancelled()) return false;
      ports.publish(entries);
      return true;
    });
    newest = listing.then(() => {}, () => {});
    try {
      if (await listing) return 'published';
    } catch (error) {
      if (mine === generation) throw error;
      console.error('Minima: a superseded library reload failed', error);
    }
    // A reload started while waiting replaces `newest`, so wait for that one too.
    let awaited: Promise<void>;
    do {
      awaited = newest;
      await awaited;
    } while (awaited !== newest);
    return 'superseded';
  }

  async function fillAndReload(): Promise<void> {
    let stale: boolean;
    try {
      const report = await ports.fill(() => ports.isCancelled());
      stale = (report?.updated ?? 0) > 0;
    } catch (error) {
      ports.failed('fill', error);
      // The books filled before the failure keep their metadata.
      stale = true;
    }
    if (!stale || ports.isCancelled()) return;
    try {
      await reload();
    } catch (error) {
      ports.failed('list', error);
    }
  }

  async function drainQueue(): Promise<void> {
    do {
      followUp = false;
      await fillAndReload();
    } while (followUp && !ports.isCancelled());
    // Cleared in the same turn as the last check, so no request can be lost.
    drain = null;
  }

  function requestFill(): Promise<void> {
    if (drain) {
      followUp = true;
      return drain;
    }
    // Checked here so that drainQueue always awaits before it clears `drain`.
    if (ports.isCancelled()) return Promise.resolve();
    drain = drainQueue();
    return drain;
  }

  return { reload, requestFill };
}

type ShelfReads = Pick<RemoteShelfPort, 'shelf' | 'matchSources'>;

/**
 * Keeps the number of files still to catalogue (FR-06), which the shelf reads carry on their
 * first page and the loader's entries do not. `watch` wraps the reads of one load: a refused
 * read keeps the last count, an older load never replaces a newer one, and no provider (no
 * reads) means nothing is left to catalogue.
 */
export function unreadTally(): { count(): number; watch(reads: ShelfReads | undefined): ShelfReads | undefined } {
  let count = 0;
  let newest = 0;
  return {
    count: () => count,
    watch(reads) {
      const mine = ++newest;
      if (!reads) {
        count = 0;
        return undefined;
      }
      return {
        matchSources: books => reads.matchSources(books),
        shelf: async after => {
          const reply = await reads.shelf(after);
          if (!after && reply.ok && mine === newest) count = reply.value.unread;
          return reply;
        },
      };
    },
  };
}
