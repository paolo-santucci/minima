/* SPDX-License-Identifier: MPL-2.0 */
import type { BookMetadata, BookRecord } from './model';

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
  list(): Promise<BookMetadata[]>;
  read(id: string): Promise<ArrayBuffer | Blob>;
  /** Preflighted user import natively; identity check then save in preview.
   * A native refusal rejects with a typed failure. */
  importLocal(book: BookRecord): Promise<'imported' | 'duplicate'>;
}

/** Preview store over IndexedDB; the only place the browser list and import rules
 * live. Preview has no preflight: it only checks the identity before saving. */
export function browserLibraryStore(browser: BrowserLibrary): LibraryStore {
  return {
    async list() {
      const result: BookMetadata[] = [];
      for (const id of await browser.ids()) {
        const book = await browser.get(id);
        if (book) result.push(metadataOf(book));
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

  list(): Promise<BookMetadata[]> {
    return this.store.list();
  }

  /** Catalog lookup only, before a selected remote download. Storage failures
   * propagate, rather than being treated as absence. */
  async getMetadata(id: string): Promise<BookMetadata | undefined> {
    return (await this.store.list()).find(book => book.id === id);
  }

  importLocal(book: BookRecord): Promise<'imported' | 'duplicate'> {
    return this.store.importLocal(book);
  }

  read(id: string): Promise<ArrayBuffer | Blob> {
    return this.store.read(id);
  }
}
