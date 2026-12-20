// SPDX-License-Identifier: MPL-2.0
/**
 * Which books have a source file listed in the sync folder now (FR-22, FR-23), taken from the
 * match reads the shelf loader already makes, so no second read of the listing is needed.
 */
import type { RemoteShelfPort, SourceMatch } from './sync/remote-library';

type ShelfReads = Pick<RemoteShelfPort, 'shelf' | 'matchSources'>;

/**
 * Watches the shelf reads of each load. Only the newest watched load changes the answer; a refused
 * or failed match read restores the previous one, and no provider or another folder empties it.
 */
export function listedSourceTally(): { ids(): ReadonlySet<string>; watch(reads: ShelfReads | undefined): ShelfReads | undefined } {
  let listed: ReadonlySet<string> = new Set();
  let newest = 0;
  return {
    ids: () => listed,
    watch(reads) {
      const mine = ++newest;
      if (!reads) {
        listed = new Set();
        return undefined;
      }
      const previous = listed;
      const seen: SourceMatch[] = [];
      return {
        async shelf(after) {
          const reply = await reads.shelf(after);
          if (mine === newest && reply.ok && reply.value.scope === 'not-current') listed = new Set();
          return reply;
        },
        async matchSources(books) {
          try {
            const reply = await reads.matchSources(books);
            if (mine !== newest) return reply;
            if (!reply.ok) {
              listed = previous;
              return reply;
            }
            seen.push(...reply.value);
            listed = new Set(seen.filter(match => match.presence === 'listed').map(match => match.bookId));
            return reply;
          } catch (error) {
            if (mine === newest) listed = previous;
            throw error;
          }
        },
      };
    },
  };
}
