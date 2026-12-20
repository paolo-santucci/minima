// SPDX-License-Identifier: MPL-2.0
import { describe, expect, it, vi } from 'vitest';
import { syncFailure } from './provider-session';
import type { RemoteReply, SourceMatch } from './remote-library';
import { publicationPolicy, type PublicationPolicyPorts } from './source-presence';

type Books = Parameters<PublicationPolicyPorts['shelf']['matchSources']>[0];

const id = (n: number) => n.toString(16).padStart(64, '0');
const many = (count: number): Books =>
  Array.from({ length: count }, (_, n) => ({ bookId: id(n), sources: [{ path: `${n}.epub`, revision: 'r' }] }));
const listed = (books: Books): RemoteReply<SourceMatch[]> => ({
  ok: true,
  value: books.map(({ bookId, sources }) => ({ bookId, presence: 'listed', rows: sources, objectConfirmed: true })),
});
const unknown = (bookId: string): SourceMatch => ({ bookId, presence: 'unknown', rows: [], objectConfirmed: false });

function ports(overrides: Partial<PublicationPolicyPorts> = {}) {
  return {
    shelf: { matchSources: vi.fn(async (books: Books) => listed(books)) },
    remote: { recordObject: vi.fn(async (): Promise<RemoteReply<null>> => ({ ok: true, value: null })) },
    library: { list: vi.fn(async () => [{ id: id(1) }, { id: id(2) }]) },
    ...overrides,
  };
}

describe('publication policy: classify', () => {
  it('asks for 501 books in two calls of 500 and 1 and keeps their order', async () => {
    const matchSources = vi.fn(async (page: Books) => listed(page));
    const books = many(501);
    const matches = await publicationPolicy(ports({ shelf: { matchSources } })).classify(books);
    expect(matchSources.mock.calls.map(([page]) => page.length)).toEqual([500, 1]);
    expect([...matches.keys()]).toEqual(books.map(({ bookId }) => bookId));
    expect(matches.get(id(500))?.presence).toBe('listed');
  });

  it('makes no native call for no books', async () => {
    const native = ports();
    expect((await publicationPolicy(native).classify([])).size).toBe(0);
    expect(native.shelf.matchSources).not.toHaveBeenCalled();
  });

  it.each([
    ['refused', async (): Promise<RemoteReply<SourceMatch[]>> => ({ ok: false, code: 'storage-error' })],
    ['malformed', async (): Promise<RemoteReply<SourceMatch[]>> => { throw syncFailure('provider-request-failed'); }],
  ])('marks every book unknown when a later page is %s', async (_name, failure) => {
    const matchSources = vi.fn(async (books: Books) => listed(books))
      .mockImplementationOnce(async (books) => listed(books))
      .mockImplementationOnce(failure);
    const books = many(501);
    const matches = await publicationPolicy(ports({ shelf: { matchSources } })).classify(books);
    expect([...matches.values()]).toEqual(books.map(({ bookId }) => unknown(bookId)));
  });
});

describe('publication policy: held and confirm', () => {
  it('holds exactly the books list_library returns, which are those with present content', async () => {
    expect(await publicationPolicy(ports()).held()).toEqual(new Set([id(1), id(2)]));
  });

  it('rejects when the library cannot be read', async () => {
    const list = vi.fn(async () => { throw syncFailure('storage-error'); });
    await expect(publicationPolicy(ports({ library: { list } })).held()).rejects.toMatchObject({ code: 'storage-error' });
  });

  it('confirms by recording the object', async () => {
    const native = ports();
    await publicationPolicy(native).confirm(id(1));
    expect(native.remote.recordObject).toHaveBeenCalledWith(id(1));
  });

  it('rejects with the native code when the confirmation is not recorded', async () => {
    const recordObject = vi.fn(async (): Promise<RemoteReply<null>> => ({ ok: false, code: 'stale-session' }));
    await expect(publicationPolicy(ports({ remote: { recordObject } })).confirm(id(1)))
      .rejects.toMatchObject({ code: 'stale-session' });
  });
});
