/* SPDX-License-Identifier: MPL-2.0 */
import type { BookMetadata, BookRecord } from '../model';
import { validateEpub } from '../epub-validation';
import { heads, type Journal } from './journal';

export const MAX_PUBLICATION_BYTES = 50 * 1024 * 1024;

export function publicationObjectName(id: string): string {
  if (!/^[a-f0-9]{64}$/.test(id)) throw new Error('Invalid publication fingerprint');
  return 'minima-book-v1-' + id + '.epub';
}

export interface LocalPublicationSource {
  read(id: string): Promise<ArrayBuffer | Blob>;
}
export interface PublicationObjects {
  read(id: string): Promise<ArrayBuffer | null>;
  /** Must be create-only; false means an object already exists at this identity. */
  create(id: string, bytes: ArrayBuffer): Promise<boolean>;
}

export async function verifyPublication(id: string, bytes: ArrayBuffer): Promise<void> {
  const name = publicationObjectName(id);
  if (!bytes.byteLength || bytes.byteLength > MAX_PUBLICATION_BYTES) throw new Error('Invalid publication size');
  const digest = await crypto.subtle.digest('SHA-256', bytes);
  const actual = Array.from(new Uint8Array(digest), b => b.toString(16).padStart(2, '0')).join('');
  if (actual !== id) throw new Error('Publication fingerprint mismatch');
  // Same conservative DRM and ZIP preflight as the local reader.
  await validateEpub(new File([bytes], name, {type:'application/epub+zip'}));
}

function liveBooks(journal: Journal): Set<string> {
  const ids = new Set<string>();
  for (const versions of heads(journal).values()) {
    for (const operation of versions) {
      if (operation.kind === 'book' && operation.value !== null) ids.add(operation.bookId);
    }
  }
  return ids;
}

/** Immutable content transfer. Does not write to the reader database or resolve metadata conflicts. */
export class PublicationTransfer {
  constructor(private local: LocalPublicationSource, private remote: PublicationObjects) {}

  async ensureRemote(id: string): Promise<void> {
    publicationObjectName(id);
    const data = await this.local.read(id);
    const bytes = data instanceof Blob ? await data.arrayBuffer() : data;
    await verifyPublication(id, bytes);
    if (await this.remote.create(id, bytes)) return;
    // A competing upload or earlier interrupted attempt may have created the object.
    // Never overwrite, even if its content is corrupt.
    const existing = await this.remote.read(id);
    if (existing === null) throw new Error('Publication disappeared after creation conflict');
    await verifyPublication(id, existing);
  }

  /** Only newly live book identities need preparation before publishing a journal.
   * Existing remote references are assumed to obey the protocol invariant; a later
   * download still verifies their bytes. Tombstones never delete remote objects. */
  async beforePublish(remote: Journal, merged: Journal): Promise<void> {
    const known = liveBooks(remote);
    for (const id of liveBooks(merged)) {
      if (!known.has(id)) await this.ensureRemote(id);
    }
  }

  async download(book: BookMetadata): Promise<BookRecord> {
    publicationObjectName(book.id);
    const bytes = await this.remote.read(book.id);
    if (bytes === null) throw new Error('Remote publication missing');
    await verifyPublication(book.id, bytes);
    // Materialization is a separate transaction; don't call the normal local import
    // path here, since it would generate a new local operation for a remote book.
    return {...book, data:bytes};
  }
}
