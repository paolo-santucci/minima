// SPDX-License-Identifier: MPL-2.0
/**
 * Classifies books by whether their source files are still listed and whether this
 * device holds them: the facts publication, source fallback and the shelf decide on.
 */
import type { LibraryStore } from '../library-repository';
import {
  SHELF_PAGE_SIZE,
  type RemoteFileKey,
  type RemoteLibraryPort,
  type RemoteShelfPort,
  type SourceMatch,
} from './remote-library';
import { syncFailure } from './provider-session';

export interface PublicationPolicy {
  /** Called once per beforePublish and once per fallback; pages by 500; a failed native read yields 'unknown' for all. */
  classify(books: { bookId: string; sources: RemoteFileKey[] }[]): Promise<ReadonlyMap<string, SourceMatch>>;
  /** Book ids whose content is present on this device (from list_library). Rejects on storage failure. */
  held(): Promise<ReadonlySet<string>>;
  /** Records a verified minima copy; rejects with the native code when it was not recorded. */
  confirm(bookId: string): Promise<void>;
}

export interface PublicationPolicyPorts {
  shelf: Pick<RemoteShelfPort, 'matchSources'>;
  remote: Pick<RemoteLibraryPort, 'recordObject'>;
  /** `list` returns only books whose content is present. */
  library: { list(): Promise<readonly Pick<Awaited<ReturnType<LibraryStore['list']>>[number], 'id'>[]> };
}

export function publicationPolicy({ shelf, remote, library }: PublicationPolicyPorts): PublicationPolicy {
  return {
    async classify(books) {
      const matches = new Map<string, SourceMatch>();
      // One failed page makes every answer unknown: a partial classification must not be acted on.
      const unknown = () =>
        new Map<string, SourceMatch>(
          books.map(({ bookId }) => [bookId, { bookId, presence: 'unknown', rows: [], objectConfirmed: false }]),
        );
      for (let start = 0; start < books.length; start += SHELF_PAGE_SIZE) {
        let reply;
        try {
          reply = await shelf.matchSources(books.slice(start, start + SHELF_PAGE_SIZE));
        } catch {
          return unknown();
        }
        if (!reply.ok) return unknown();
        for (const match of reply.value) matches.set(match.bookId, match);
      }
      return matches;
    },
    async held() {
      return new Set((await library.list()).map(({ id }) => id));
    },
    async confirm(bookId) {
      const reply = await remote.recordObject(bookId);
      if (!reply.ok) throw syncFailure(reply.code);
    },
  };
}
