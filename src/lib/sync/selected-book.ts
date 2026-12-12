/* SPDX-License-Identifier: MPL-2.0 */
import type { BookMetadata } from '../model';
import type { ReaderSessionGate } from './inactive-highlights';
import type { BookProjection } from './book-materialization';
import type { CatalogDownloadSelection } from './catalog-availability';

interface Catalog {
  getMetadata(id: string): Promise<BookMetadata | undefined>;
}
interface SelectedBookRepository {
  downloadBook(id: string, read: (id: string) => Promise<ArrayBuffer | null>, selection?: CatalogDownloadSelection): Promise<BookProjection | null>;
}

export type SelectedBookResult =
  | {status:'already-local'; book:BookMetadata}
  | {status:'deferred'; reason:'book-busy' | 'storage-contention'}
  | {status:'projected'; projection:BookProjection};

/** Explicit per-book selection only. Resolve local and legacy catalog entries
 * before invoking the guarded remote download. The shared in-process lease
 * prevents overlapping selection/reader work; native CAS protects against
 * concurrent imports and journal edits across processes. */
export class SelectedBookMaterializer {
  constructor(private gate: ReaderSessionGate, private catalog: Catalog,
    private journal: SelectedBookRepository,
    private read: (id: string) => Promise<ArrayBuffer | null>) {}

  async download(id: string, selection?: CatalogDownloadSelection): Promise<SelectedBookResult> {
    if (!/^[a-f0-9]{64}$/.test(id)) throw new Error('Invalid publication identity');
    const release = this.gate.tryAcquire(id);
    if (!release) return {status:'deferred',reason:'book-busy'};
    try {
      const local = await this.catalog.getMetadata(id);
      if (local) return {status:'already-local',book:local};
      const projection = await (selection
        ? this.journal.downloadBook(id,this.read,selection)
        : this.journal.downloadBook(id,this.read));
      return projection === null
        ? {status:'deferred',reason:'storage-contention'}
        : {status:'projected',projection};
    } finally {
      release();
    }
  }
}
