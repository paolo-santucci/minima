/* SPDX-License-Identifier: MPL-2.0 */
import { expect, test, type Page } from '@playwright/test';
import { BOOK_ACTIONS } from './support/names';
import { bookActionsSheet, confirmButton, confirmDialog, openBookActions, sheetRow } from './support/sync-ui';

const BOOK = 'a'.repeat(64);
const state = { id: BOOK, cfi: 'epubcfi(/6/4)', highlights: [], wordsPerMinute: 240, fraction: 0.4 };

/** The database as the previous release left it, created before the app runs. */
async function seedVersion2(page: Page, seeded: typeof state = state) {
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
  }), { id: BOOK, state: seeded });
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

const highlight = (serial: number, note: string) => ({
  id: '10000000-0000-4000-8000-' + String(serial).padStart(12, '0'), cfi: 'epubcfi(/6/4!/4/2/' + serial * 2 + ')',
  section: 0, chapter: 'Chapter 1', offset: serial, text: 'passage ' + serial, note, createdAt: '2026-01-02T03:04:05.000Z',
});

test.describe('the book-actions sheet in the browser preview (FR-17, FR-24)', () => {
  test.use({ viewport: { width: 390, height: 844 } });

  const card = (page: Page) => page.getByRole('button', { name: /Seeded Book/ });
  const rows = (page: Page) => bookActionsSheet(page).locator('.sheet-row');

  /** Every request that leaves the application origin, and whether any native bridge exists. */
  async function watch(page: Page) {
    const foreign: string[] = [];
    page.on('request', request => {
      const url = new URL(request.url());
      if (!['data:', 'blob:'].includes(url.protocol) && url.origin !== 'http://127.0.0.1:4173') foreign.push(request.method() + ' ' + url.href);
    });
    return foreign;
  }
  const hasNativeBridge = (page: Page) => page.evaluate(() => '__TAURI_INTERNALS__' in window);

  test('an annotated book offers only Export, Mark as finished and Clear, with no sync-only row, and reaches nothing outside the page', async ({ page }) => {
    const foreign = await watch(page);
    await seedVersion2(page, { ...state, highlights: [highlight(1, 'note'), highlight(2, '')] } as typeof state);
    await page.goto('/');
    await openBookActions(page, card(page));
    await expect(bookActionsSheet(page)).toHaveAccessibleName('Seeded Book');
    await expect(bookActionsSheet(page).locator('.sheet-subtitle')).toHaveText('Seeded Author · On this device · 2 highlights, 1 note');
    await expect(rows(page)).toHaveText([BOOK_ACTIONS.export, BOOK_ACTIONS.finish, BOOK_ACTIONS.clear]);
    await expect(sheetRow(page, BOOK_ACTIONS.evict)).toHaveCount(0);
    await expect(sheetRow(page, BOOK_ACTIONS.remove)).toHaveCount(0);
    expect(await hasNativeBridge(page)).toBe(false);
    expect(foreign).toEqual([]);
  });

  test('a book without highlights offers only Mark as finished, and marking it needs no native call or network', async ({ page }) => {
    const foreign = await watch(page);
    await seedVersion2(page);
    await page.goto('/');
    await openBookActions(page, card(page));
    await expect(rows(page)).toHaveText([BOOK_ACTIONS.export, BOOK_ACTIONS.finish]);
    await sheetRow(page, BOOK_ACTIONS.finish).click();
    await expect(bookActionsSheet(page)).toHaveCount(0);
    await expect(card(page)).toHaveAccessibleName(/finished/);
    await expect(card(page)).toBeFocused();
    expect(await hasNativeBridge(page)).toBe(false);
    expect(foreign).toEqual([]);
  });

  test('Clear asks with the local sentence, and Cancel leaves the highlights and the sheet as they were', async ({ page }) => {
    await seedVersion2(page, { ...state, highlights: [highlight(1, 'note'), highlight(2, '')] } as typeof state);
    await page.goto('/');
    await openBookActions(page, card(page));
    await sheetRow(page, BOOK_ACTIONS.clear).click();
    await expect(confirmDialog(page)).toHaveAccessibleName('Clear 2 highlights and 1 note?');
    await expect(confirmDialog(page).locator('p')).toHaveText('They are removed from “Seeded Book”. This can’t be undone. Your reading position stays.');
    await expect(confirmButton(page, BOOK_ACTIONS.cancel)).toBeFocused();
    await confirmButton(page, BOOK_ACTIONS.cancel).click();
    await expect(confirmDialog(page)).toHaveCount(0);
    await expect(rows(page)).toHaveText([BOOK_ACTIONS.export, BOOK_ACTIONS.finish, BOOK_ACTIONS.clear]);
    await expect(sheetRow(page, BOOK_ACTIONS.clear)).toBeFocused();
  });
});
