/* SPDX-License-Identifier: MPL-2.0 */
import type { BookRecord, ReadingState } from './model';
import { ReadingStateService } from './state-repository';
import { nativeStateRepository } from './native-state';
import { LibraryService } from './library-repository';
import { nativeLibrary } from './native-library';
import { InactiveHighlightMaterializer, ReaderSessionGate } from './sync/inactive-highlights';
import { nativeJournalRepository } from './sync/native-repository';
import { SelectedBookMaterializer } from './sync/selected-book';
import { listCatalogAvailability } from './sync/catalog-availability';
import { LocalBookConflictResolver } from './sync/local-book-conflict';
import { RemoteBookConflictResolver } from './sync/remote-book-conflict';

let connection: Promise<IDBDatabase> | undefined;
function database() {
  if (!connection) connection = new Promise((resolve, reject) => {
    const req = indexedDB.open('minima-poc', 1);
    req.onupgradeneeded = () => {
      req.result.createObjectStore('books', { keyPath: 'id' });
      req.result.createObjectStore('states', { keyPath: 'id' });
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error ?? new Error('IndexedDB open failed'));
    req.onblocked = () => reject(new Error('IndexedDB open blocked'));
  });
  return connection;
}
async function read<T>(store: string, key?: string): Promise<T> {
  const db = await database();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(store, 'readonly');
    const req = key === undefined ? tx.objectStore(store).getAll() : tx.objectStore(store).get(key);
    req.onsuccess = () => resolve(req.result as T);
    req.onerror = () => reject(req.error ?? new Error('IndexedDB read failed: ' + store));
    tx.onabort = () => reject(tx.error ?? new Error('IndexedDB read aborted: ' + store));
  });
}
async function write(store: string, value: BookRecord | ReadingState): Promise<void> {
  const db = await database();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(store, 'readwrite');
    const req = tx.objectStore(store).put(value);
    req.onerror = () => reject(req.error ?? new Error('IndexedDB put failed: ' + store));
    tx.oncomplete = () => resolve();
    tx.onabort = () => reject(tx.error ?? new Error('IndexedDB write aborted: ' + store));
  });
}
async function bookIds(): Promise<string[]> {
  const db = await database();
  return new Promise((resolve, reject) => {
    const tx = db.transaction('books', 'readonly');
    const req = tx.objectStore('books').getAllKeys();
    req.onsuccess = () => resolve(req.result.map(String));
    req.onerror = () => reject(req.error ?? new Error('Library keys unavailable'));
    tx.onabort = () => reject(tx.error ?? new Error('Library listing aborted'));
  });
}
const library = new LibraryService({
  ids: bookIds,
  get: id => read<BookRecord | undefined>('books', id),
  save: book => write('books', book),
}, nativeLibrary());
export const listBooks = () => library.list();
export const saveBook = (book: BookRecord) => library.save(book);
export const readBook = (id: string) => library.read(id);
const states = new ReadingStateService({
  get: id => read<ReadingState | undefined>('states', id),
  save: state => write('states', state),
}, nativeStateRepository());
// The reader and any future native projection must use the same gate and migration service.
export const readerSessionGate = new ReaderSessionGate();
export function nativeInactiveHighlightMaterializer() {
  const journal = nativeJournalRepository();
  return journal ? new InactiveHighlightMaterializer(readerSessionGate, states, journal) : undefined;
}
/** Internal composition boundary; no provider access is initiated here.
 * The caller must supply a scoped, authorized reader before production use. */
export function nativeSelectedBookMaterializer(read: (id: string) => Promise<ArrayBuffer | null>) {
  const journal = nativeJournalRepository();
  return journal ? new SelectedBookMaterializer(readerSessionGate, library, journal, read) : undefined;
}
/** Local-only conflict coordination. Call only after explicit user confirmation. */
export function nativeLocalBookConflictResolver() {
  const journal = nativeJournalRepository();
  const native = nativeLibrary();
  if (!journal || !native) return undefined;
  return new LocalBookConflictResolver(readerSessionGate,native,journal);
}
/** Native-only remote conflict coordination. Call only after explicit confirmation. */
export function nativeRemoteBookConflictResolver() {
  const journal = nativeJournalRepository();
  const native = nativeLibrary();
  if (!journal || !native) return undefined;
  return new RemoteBookConflictResolver(readerSessionGate,native,{ids:bookIds},journal);
}
/** Native-only advisory catalog; does not migrate legacy rows or start sync. */
export function nativeCatalogAvailability() {
  const journal = nativeJournalRepository();
  const native = nativeLibrary();
  if (!journal || !native) return undefined;
  return listCatalogAvailability(journal,native,{ids:bookIds});
}
export const saveState = (state: ReadingState) => states.save(state);
export const getState = (id: string) => states.get(id);
export async function fingerprint(file: Blob): Promise<string> {
  const bytes = await crypto.subtle.digest('SHA-256', await file.arrayBuffer());
  return Array.from(new Uint8Array(bytes), x => x.toString(16).padStart(2, '0')).join('');
}
