/* SPDX-License-Identifier: MPL-2.0 */
import type { BookMetadata, BookRecord } from './model';

export function metadataOf({ id, title, author, filename }: BookMetadata): BookMetadata {
  return { id, title, author, filename };
}

export interface LegacyLibrary {
  ids(): Promise<string[]>;
  get(id: string): Promise<BookRecord | undefined>;
  save(book: BookRecord): Promise<void>;
}
export interface NativeLibrary {
  list(): Promise<BookMetadata[]>;
  read(id: string): Promise<ArrayBuffer>;
  importIfMissing(book: BookRecord): Promise<void>;
}

export class LibraryService {
  constructor(private legacy: LegacyLibrary, private native?: NativeLibrary) {}

  async list(): Promise<BookMetadata[]> {
    if (!this.native) {
      const result: BookMetadata[] = [];
      for (const id of await this.legacy.ids()) {
        const book = await this.legacy.get(id);
        if (book) result.push(metadataOf(book));
      }
      return result;
    }
    const known = await this.native.list();
    const ids = new Set(known.map(book => book.id));
    let imported = false;
    for (const id of await this.legacy.ids()) {
      if (ids.has(id)) continue;
      const book = await this.legacy.get(id);
      if (!book) continue;
      await this.native.importIfMissing(book);
      imported = true;
    }
    return imported ? this.native.list() : known;
  }

  /** Resolve one catalog entry before a selected remote download. Native data
   * wins; a legacy book is migrated before absence can authorize a download.
   * Storage failures propagate, rather than being treated as absence. */
  async getMetadata(id: string): Promise<BookMetadata | undefined> {
    if (!this.native) {
      const book = await this.legacy.get(id);
      return book ? metadataOf(book) : undefined;
    }
    const existing = (await this.native.list()).find(book => book.id === id);
    if (existing) return existing;
    const legacy = await this.legacy.get(id);
    if (!legacy) return undefined;
    await this.native.importIfMissing(legacy);
    // A competing import may have supplied different canonical metadata.
    const migrated = (await this.native.list()).find(book => book.id === id);
    if (!migrated) throw new Error('Migrated publication unavailable');
    return migrated;
  }

  save(book: BookRecord): Promise<void> {
    return this.native ? this.native.importIfMissing(book) : this.legacy.save(book);
  }

  async read(id: string): Promise<ArrayBuffer | Blob> {
    if (this.native) return this.native.read(id);
    const book = await this.legacy.get(id);
    if (!book) throw new Error('Publication not found');
    return book.data;
  }
}
