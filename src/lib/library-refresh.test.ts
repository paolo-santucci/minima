/* SPDX-License-Identifier: MPL-2.0 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { BackfillReport } from './catalog-backfill';
import { toLibraryBook } from './library-entry';
import { libraryRefresh, unreadTally, type LibraryRefreshPorts } from './library-refresh';
import type { ShelfEntry } from './shelf';
import type { RemoteShelfPort, ShelfPage } from './sync/remote-library';

interface Held<T> {
  promise: Promise<T>;
  resolve(value: T): void;
  reject(error: unknown): void;
}

function held<T>(): Held<T> {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((settle, fail) => {
    resolve = settle;
    reject = fail;
  });
  return { promise, resolve, reject };
}

/** Lets every already-queued continuation run, without timers. */
async function flush(): Promise<void> {
  for (let turn = 0; turn < 20; turn += 1) await Promise.resolve();
}

const shelf = (key: string): ShelfEntry[] => [{ origin: 'journal', key, bookId: key, book: toLibraryBook({ id: key, title: key, author: '' }), rows: [] }];
const report = (updated: number): BackfillReport => ({ updated, remaining: 0, failed: 0 });

/** Ports whose list and fill replies are resolved by hand, in call order. */
function harness() {
  const lists: Held<ShelfEntry[]>[] = [];
  const fills: Held<BackfillReport | undefined>[] = [];
  const state = { cancelled: false };
  const ports = {
    list: vi.fn(() => {
      const reply = held<ShelfEntry[]>();
      lists.push(reply);
      return reply.promise;
    }),
    fill: vi.fn((_isCancelled: () => boolean) => {
      const reply = held<BackfillReport | undefined>();
      fills.push(reply);
      return reply.promise;
    }),
    publish: vi.fn<LibraryRefreshPorts['publish']>(),
    failed: vi.fn<LibraryRefreshPorts['failed']>(),
    isCancelled: () => state.cancelled,
  };
  return { ports, lists, fills, state, refresh: libraryRefresh(ports) };
}

/** Records when a promise settles, to assert that it is still pending. */
function watch<T>(promise: Promise<T>) {
  const seen = vi.fn();
  void promise.then(seen, seen);
  return seen;
}

afterEach(() => vi.restoreAllMocks());

describe('libraryRefresh reload', () => {
  it('publishes the list of the newest reload', async () => {
    const { ports, lists, refresh } = harness();
    const outcome = refresh.reload();
    lists[0].resolve(shelf('a'));

    await expect(outcome).resolves.toBe('published');
    expect(ports.publish).toHaveBeenCalledExactlyOnceWith(shelf('a'));
  });

  it('drops an older list that resolves after the newer one', async () => {
    const { ports, lists, refresh } = harness();
    const older = refresh.reload();
    const newer = refresh.reload();
    lists[1].resolve(shelf('new'));
    lists[0].resolve(shelf('old'));

    await expect(newer).resolves.toBe('published');
    await expect(older).resolves.toBe('superseded');
    expect(ports.publish).toHaveBeenCalledExactlyOnceWith(shelf('new'));
  });

  it('keeps a superseded reload pending until the newest one has published', async () => {
    const { ports, lists, refresh } = harness();
    const older = refresh.reload();
    const newer = refresh.reload();
    const olderSettled = watch(older);
    lists[0].resolve(shelf('old'));
    await flush();
    expect(olderSettled).not.toHaveBeenCalled();

    const newest = refresh.reload();
    lists[1].resolve(shelf('middle'));
    await flush();
    expect(olderSettled).not.toHaveBeenCalled();

    lists[2].resolve(shelf('newest'));
    await expect(older).resolves.toBe('superseded');
    expect(ports.publish).toHaveBeenCalledExactlyOnceWith(shelf('newest'));
    await expect(newer).resolves.toBe('superseded');
    await expect(newest).resolves.toBe('published');
  });

  it('only logs the error of a superseded reload', async () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    const { ports, lists, refresh } = harness();
    const older = refresh.reload();
    const newer = refresh.reload();
    const olderSettled = watch(older);
    const failure = new Error('old list');
    lists[0].reject(failure);
    await flush();
    expect(olderSettled).not.toHaveBeenCalled();

    lists[1].resolve(shelf('new'));

    await expect(older).resolves.toBe('superseded');
    await expect(newer).resolves.toBe('published');
    expect(log).toHaveBeenCalledWith(expect.any(String), failure);
    expect(ports.failed).not.toHaveBeenCalled();
  });

  it('rejects the newest reload with its list error and releases the superseded one', async () => {
    const { ports, lists, refresh } = harness();
    const older = refresh.reload();
    const newer = refresh.reload();
    const failure = new Error('new list');
    lists[0].resolve(shelf('old'));
    lists[1].reject(failure);

    await expect(newer).rejects.toBe(failure);
    await expect(older).resolves.toBe('superseded');
    expect(ports.publish).not.toHaveBeenCalled();
    expect(ports.failed).not.toHaveBeenCalled();
  });

  it('publishes nothing once the owner is cancelled', async () => {
    const { ports, lists, state, refresh } = harness();
    const outcome = refresh.reload();
    state.cancelled = true;
    lists[0].resolve(shelf('a'));

    await expect(outcome).resolves.toBe('superseded');
    expect(ports.publish).not.toHaveBeenCalled();
  });
});

describe('libraryRefresh requestFill', () => {
  it('re-lists once when the drain updated books', async () => {
    const { ports, lists, fills, refresh } = harness();
    const drain = refresh.requestFill();
    fills[0].resolve(report(2));
    await flush();
    lists[0].resolve(shelf('filled'));
    await drain;

    expect(ports.list).toHaveBeenCalledTimes(1);
    expect(ports.publish).toHaveBeenCalledExactlyOnceWith(shelf('filled'));
  });

  it.each([
    ['nothing was updated', report(0)],
    ['the store has no backfill', undefined],
  ])('does not list when %s', async (_case, reply) => {
    const { ports, fills, refresh } = harness();
    const drain = refresh.requestFill();
    fills[0].resolve(reply);
    await drain;

    expect(ports.list).not.toHaveBeenCalled();
    expect(ports.failed).not.toHaveBeenCalled();
  });

  it('reports a rejected fill and still re-lists', async () => {
    const { ports, lists, fills, refresh } = harness();
    const drain = refresh.requestFill();
    const failure = new Error('fill');
    fills[0].reject(failure);
    await flush();
    lists[0].resolve(shelf('partial'));
    await drain;

    expect(ports.failed).toHaveBeenCalledExactlyOnceWith('fill', failure);
    expect(ports.publish).toHaveBeenCalledExactlyOnceWith(shelf('partial'));
  });

  it('reports a failing re-list without rejecting', async () => {
    const { ports, lists, fills, refresh } = harness();
    const drain = refresh.requestFill();
    const failure = new Error('list');
    fills[0].resolve(report(1));
    await flush();
    lists[0].reject(failure);

    await expect(drain).resolves.toBeUndefined();
    expect(ports.failed).toHaveBeenCalledExactlyOnceWith('list', failure);
  });

  it.each([
    ['succeeds', (first: Held<BackfillReport | undefined>) => first.resolve(report(0))],
    ['rejects', (first: Held<BackfillReport | undefined>) => first.reject(new Error('fill'))],
  ])('coalesces calls during a held drain into one follow-up when it %s', async (_case, settle) => {
    const { ports, lists, fills, refresh } = harness();
    const drain = refresh.requestFill();
    expect(refresh.requestFill()).toBe(drain);
    expect(refresh.requestFill()).toBe(drain);
    expect(refresh.requestFill()).toBe(drain);
    expect(ports.fill).toHaveBeenCalledTimes(1);
    const drained = watch(drain);

    settle(fills[0]);
    await flush();
    lists[0]?.resolve(shelf('after-failure'));
    await flush();
    expect(ports.fill).toHaveBeenCalledTimes(2);
    expect(drained).not.toHaveBeenCalled();

    fills[1].resolve(report(0));
    await drain;
    expect(ports.fill).toHaveBeenCalledTimes(2);
  });

  it('starts a new drain for a call after completion', async () => {
    const { ports, fills, refresh } = harness();
    const first = refresh.requestFill();
    fills[0].resolve(report(0));
    await first;

    const second = refresh.requestFill();
    expect(second).not.toBe(first);
    expect(ports.fill).toHaveBeenCalledTimes(2);
    fills[1].resolve(report(0));
    await second;
  });

  it('stops before the publish and the follow-up once cancelled', async () => {
    const { ports, fills, state, refresh } = harness();
    const drain = refresh.requestFill();
    void refresh.requestFill();
    const isCancelled = ports.fill.mock.calls[0][0];
    expect(isCancelled()).toBe(false);

    state.cancelled = true;
    expect(isCancelled()).toBe(true);
    fills[0].resolve(report(3));
    await drain;

    expect(ports.fill).toHaveBeenCalledTimes(1);
    expect(ports.list).not.toHaveBeenCalled();
    expect(ports.publish).not.toHaveBeenCalled();
  });

  it('does not start a drain for a cancelled owner', async () => {
    const { ports, state, refresh } = harness();
    state.cancelled = true;

    await refresh.requestFill();

    expect(ports.fill).not.toHaveBeenCalled();
  });
});

describe('unreadTally', () => {
  const page = (unread: number) => ({ ok: true as const, value: { scope: 'current', rows: [], unread, listingComplete: true } as ShelfPage });
  function reads(shelfReply: RemoteShelfPort['shelf']) {
    return { shelf: shelfReply, matchSources: vi.fn<RemoteShelfPort['matchSources']>() };
  }

  it('counts the unread files of the first page only', async () => {
    const tally = unreadTally();
    const port = tally.watch(reads(async after => page(after ? 0 : 3)))!;
    await port.shelf();
    await port.shelf({ path: 'a.epub', revision: 'r' });

    expect(tally.count()).toBe(3);
  });

  it('keeps the count when the read is refused and drops it with the provider', async () => {
    const tally = unreadTally();
    await tally.watch(reads(async () => page(2)))!.shelf();
    await tally.watch(reads(async () => ({ ok: false, code: 'storage-error' })))!.shelf();
    expect(tally.count()).toBe(2);

    expect(tally.watch(undefined)).toBeUndefined();
    expect(tally.count()).toBe(0);
  });

  it('ignores an older read that answers after a newer one', async () => {
    const tally = unreadTally();
    const slow = held<ReturnType<typeof page>>();
    const older = tally.watch(reads(() => slow.promise))!.shelf();
    await tally.watch(reads(async () => page(1)))!.shelf();
    slow.resolve(page(9));
    await older;

    expect(tally.count()).toBe(1);
  });
});
