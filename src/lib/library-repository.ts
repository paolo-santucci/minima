/* SPDX-License-Identifier: MPL-2.0 */
import type { BookMetadata, BookRecord, LibraryEntry } from './model';
import { backfillUntilDone, type BackfillReport } from './catalog-backfill';

export function metadataOf({ id, title, author, filename }: BookMetadata): BookMetadata {
  return { id, title, author, filename };
}

/** Browser-preview storage (IndexedDB). The native app never constructs one. */
export interface BrowserLibrary {
  ids(): Promise<string[]>;
  get(id: string): Promise<BookRecord | undefined>;
  save(book: BookRecord): Promise<void>;
}

/** The single library store behind `LibraryService`, chosen by the composition root. */
export interface LibraryStore {
  list(): Promise<LibraryEntry[]>;
  read(id: string): Promise<ArrayBuffer | Blob>;
  /** Preflighted user import natively; identity check then save in preview.
   * A native refusal rejects with a typed failure. */
  importLocal(book: BookRecord): Promise<'imported' | 'duplicate'>;
  /** Native only: fills the catalog metadata of stored books, one bounded batch per
   * call. The browser-preview store has none. */
  backfillMetadata?(limit?: number): Promise<BackfillReport>;
}

/** Preview store over IndexedDB; the only place the browser list and import rules
 * live. Preview has no preflight: it only checks the identity before saving. */
export function browserLibraryStore(browser: BrowserLibrary): LibraryStore {
  return {
    async list() {
      const result: LibraryEntry[] = [];
      for (const id of await browser.ids()) {
        const book = await browser.get(id);
        // The preview stores no catalog metadata.
        if (book) {
          result.push({
            ...metadataOf(book),
            titleSort: null,
            authors: null,
            published: null,
            series: null,
            seriesIndex: null,
            language: null,
          });
        }
      }
      return result;
    },
    async read(id) {
      const book = await browser.get(id);
      if (!book) throw new Error('Publication not found');
      return book.data;
    },
    async importLocal(book) {
      if ((await browser.ids()).includes(book.id)) return 'duplicate';
      await browser.save(book);
      return 'imported';
    },
  };
}

export class LibraryService {
  constructor(private store: LibraryStore) {}

  list(): Promise<LibraryEntry[]> {
    return this.store.list();
  }

  /** Catalog lookup only, before a selected remote download. Storage failures
   * propagate, rather than being treated as absence. */
  async getMetadata(id: string): Promise<BookMetadata | undefined> {
    const entry = (await this.store.list()).find(book => book.id === id);
    return entry && metadataOf(entry);
  }

  importLocal(book: BookRecord): Promise<'imported' | 'duplicate'> {
    return this.store.importLocal(book);
  }

  read(id: string): Promise<ArrayBuffer | Blob> {
    return this.store.read(id);
  }

  /**
   * Fills the catalog metadata of the books whose bytes are stored, calling the
   * store until nothing remains or a call makes no progress. Resolves with the
   * totals, or `undefined` when the store has no backfill (browser preview).
   * A native failure rejects: it is never swallowed and the rest stays for the
   * next drain.
   */
  async backfillMetadata(isCancelled?: () => boolean): Promise<BackfillReport | undefined> {
    const step = this.store.backfillMetadata?.bind(this.store);
    if (step === undefined) return undefined;
    return backfillUntilDone(() => step(), isCancelled);
  }
}
