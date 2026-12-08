/* SPDX-License-Identifier: MPL-2.0 */
import type { BookRecord, ReadingState } from './model';
import { emptyState } from './model';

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
export const listBooks = () => read<BookRecord[]>('books');
export const saveBook = (book: BookRecord) => write('books', book);
export const saveState = (state: ReadingState) => write('states', state);
export const getState = async (id: string) => await read<ReadingState | undefined>('states', id) ?? emptyState(id);
export async function fingerprint(file: Blob): Promise<string> {
  const bytes = await crypto.subtle.digest('SHA-256', await file.arrayBuffer());
  return Array.from(new Uint8Array(bytes), x => x.toString(16).padStart(2, '0')).join('');
}
