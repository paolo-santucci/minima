// SPDX-License-Identifier: MPL-2.0
import { describe, expect, it } from 'vitest';
import { listedSourceTally } from './listed-sources';
import type { RemoteShelfPort, SourceMatch } from './sync/remote-library';

const match = (bookId: string, presence: SourceMatch['presence']): SourceMatch =>
  ({ bookId, presence, rows: [], objectConfirmed: false });

function reads(matches: SourceMatch[] | null, scope: 'current' | 'not-current' = 'current'): RemoteShelfPort {
  return {
    shelf: async () => ({ ok: true, value: { scope, rows: [], unread: 0, listingComplete: true } }),
    matchSources: async () => (matches ? { ok: true, value: matches } : { ok: false, code: 'storage-error' }),
    thumbnail: async () => ({ ok: true, value: null }),
  };
}

/** One shelf load as the loader makes it: the first page, then the matches. */
async function load(tally: ReturnType<typeof listedSourceTally>, port: RemoteShelfPort | undefined) {
  const watched = tally.watch(port);
  await watched?.shelf();
  await watched?.matchSources([]);
}

describe('listedSourceTally', () => {
  it('names the books whose source is listed now', async () => {
    const tally = listedSourceTally();
    await load(tally, reads([match('a', 'listed'), match('b', 'absent'), match('c', 'unknown')]));
    expect([...tally.ids()]).toEqual(['a']);
  });

  it('drops a book whose source is gone and forgets everything without a listing', async () => {
    const tally = listedSourceTally();
    await load(tally, reads([match('a', 'listed')]));
    await load(tally, reads([match('a', 'absent')]));
    expect(tally.ids().size).toBe(0);
    await load(tally, reads([match('a', 'listed')]));
    await load(tally, undefined);
    expect(tally.ids().size).toBe(0);
    await load(tally, reads([match('a', 'listed')]));
    await tally.watch(reads([], 'not-current'))?.shelf();
    expect(tally.ids().size).toBe(0);
  });

  it('keeps the last good answer when a match read is refused', async () => {
    const tally = listedSourceTally();
    await load(tally, reads([match('a', 'listed')]));
    await load(tally, reads(null));
    expect([...tally.ids()]).toEqual(['a']);
  });
});
