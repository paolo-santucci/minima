/* SPDX-License-Identifier: MPL-2.0 */
import { expect, test, type Page } from '@playwright/test';

const BOOK = 'a'.repeat(64);
const state = { id: BOOK, cfi: 'epubcfi(/6/4)', highlights: [], wordsPerMinute: 240, fraction: 0.4 };

/** The database as the previous release left it, created before the app runs. */
async function seedVersion2(page: Page) {
  await page.route('**/seed', route => route.fulfill({ contentType: 'text/html', body: '<!doctype html>' }));
  await page.goto('/seed');
  await page.evaluate(({ id, state }) => new Promise<void>((resolve, reject) => {
    const open = indexedDB.open('minima-poc', 2);
    open.onupgradeneeded = () => {
      for (const store of ['books', 'states', 'covers']) open.result.createObjectStore(store, { keyPath: 'id' });
    };
    open.onerror = () => reject(open.error);
    open.onsuccess = () => {
      const tx = open.result.transaction(['books', 'states'], 'readwrite');
      tx.objectStore('books').put({
        id, title: 'Seeded Book', author: 'Seeded Author', filename: 'seeded.epub',
        data: new Uint8Array([1, 2, 3]).buffer,
      });
      tx.objectStore('states').put(state);
      tx.oncomplete = () => { open.result.close(); resolve(); };
      tx.onabort = () => reject(tx.error);
    };
  }), { id: BOOK, state });
}

function inspect(page: Page) {
  return page.evaluate(id => new Promise((resolve, reject) => {
    const open = indexedDB.open('minima-poc');
    open.onerror = () => reject(open.error);
    open.onsuccess = () => {
      const db = open.result;
      const stores = [...db.objectStoreNames];
      const tx = db.transaction(['books', 'states'], 'readonly');
      const book = tx.objectStore('books').get(id);
      const state = tx.objectStore('states').get(id);
      tx.oncomplete = () => {
        const { data, ...metadata } = book.result;
        db.close();
        resolve({ version: db.version, stores, book: metadata, bytes: [...new Uint8Array(data)], state: state.result });
      };
      tx.onabort = () => reject(tx.error);
    };
  }), BOOK);
}

test('a version 2 preview database opens as 3 with books and states unchanged', async ({ page }) => {
  await seedVersion2(page);
  await page.goto('/');
  await expect(page.getByText('Seeded Book').first()).toBeVisible();
  expect(await inspect(page)).toEqual({
    version: 3,
    stores: ['books', 'covers', 'marks', 'states'],
    book: { id: BOOK, title: 'Seeded Book', author: 'Seeded Author', filename: 'seeded.epub' },
    bytes: [1, 2, 3],
    state,
  });
});
