/* SPDX-License-Identifier: MPL-2.0 */
import { test, expect, type Page } from '@playwright/test';
import { bookActionsSheet, confirmDialog, openBookActions, settingsPage, sheetRow, syncDetails } from './support/sync-ui';
import { BOOK_ACTIONS } from './support/names';

/**
 * Layer order of the library (spec FR-32, FR-33, EC-15, EC-24): Escape and the Android Back
 * action close exactly the topmost layer, in stacking order and never in DOM order. The native
 * side is a fake `__TAURI_INTERNALS__`: it proves the frontend routing only.
 */

const id = (index: number) => String(index).padStart(64, '0');
const book = (index: number, title: string, series: string | null) => ({
  id: id(index), title, author: 'Test Author', filename: title + '.epub', titleSort: title,
  authors: [{ name: 'Test Author', sort: 'Author, Test' }], published: '2001-01-01',
  series, seriesIndex: series ? index : null, language: 'en',
});
/** Two books of one series (one folder card), and two loose books. */
const BOOKS = [book(1, 'Alpha', 'Saga'), book(2, 'Bravo', 'Saga'), book(3, 'Charlie', null), book(4, 'Delta', null)];
const highlight = (serial: number) => ({
  id: '10000000-0000-4000-8000-' + String(serial).padStart(12, '0'), cfi: 'epubcfi(/6/4!/4/2/' + serial * 2 + ')',
  section: 0, chapter: 'Chapter 1', offset: serial, text: 'passage ' + serial, note: '', createdAt: '2026-01-02T03:04:05.000Z',
});

type Backed = { onmessage(message: unknown): void };
declare global {
  interface Window { __layers: { commands: string[]; back?: Backed } }
}

/** Installs the native mock: the library, a highlighted book in the folder and one loose, and the Android Back listener. */
async function installNative(page: Page) {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.addInitScript(({ books, mark }) => {
    const mock: Window['__layers'] = { commands: [] };
    let revision = 1;
    const document = JSON.stringify({
      version: 1, deviceId: '00000000-0000-4000-8000-000000000010', observed: {}, journal: { version: 2, operations: [] },
    });
    const invoke = async (command: string, args: any = {}): Promise<unknown> => {
      mock.commands.push(command);
      switch (command) {
        case 'list_library': return books;
        // The sheet offers Clear only for a book the marks say has highlights: Alpha (in the folder) and Charlie.
        case 'list_reading_marks':
          return { items: [books[0], books[2]].map(held => ({ bookId: held.id, positioned: true, fraction: 0.4, highlights: 1 })) };
        case 'read_reading_state_v2':
          return [books[0].id, books[2].id].includes(args.input.bookId)
            ? { id: args.input.bookId, cfi: 'epubcfi(/6/4)', highlights: [mark], wordsPerMinute: 225, fraction: 0.4 }
            : null;
        case 'backfill_catalog_metadata': return { updated: 0, remaining: 0, failed: 0 };
        case 'supports_obsidian_file_export': return false;
        case 'read_sync_settings': return { secureStorage: 'available', provider: null, consent: null, lastSuccess: null, admissionWatermark: '0' };
        case 'read_sync_snapshot': return { revision, pending: null, document };
        case 'list_materialization_catalog': return { revision, pendingCapture: false, items: [] };
        case 'read_cover_thumbnail':
        case 'write_cover_thumbnail': return null;
        // Android Back: the application listens only while it has something to close.
        case 'plugin:app|register_listener':
          mock.back = args.handler;
          return null;
        case 'plugin:app|remove_listener':
          mock.back = undefined;
          return null;
        default: throw new Error('Unexpected native command: ' + command);
      }
    };
    Object.assign(window, { isTauri: true, __layers: mock, __TAURI_INTERNALS__: { invoke, transformCallback: () => 0 } });
  }, { books: BOOKS, mark: highlight(1) });
  await page.goto('/');
  await expect(page.getByRole('list', { name: 'Library' }).locator('.book')).toHaveCount(3);
}

const folderCard = (page: Page) => page.getByRole('button', { name: 'Saga, 2 books', exact: true });
const folder = (page: Page) => page.getByRole('dialog', { name: 'Saga' });
const viewSheet = (page: Page) => page.getByRole('dialog', { name: 'View' });
const detailsButton = (page: Page) => syncDetails(page);
const gearButton = (page: Page) => page.getByRole('button', { name: 'Settings', exact: true });
const cloudPanel = (page: Page) => page.locator('div.sync-panel');
const reviewList = (page: Page) => page.getByRole('heading', { name: 'Synchronized books', exact: true });
const looseCard = (page: Page) => page.locator('.library-row .book').filter({ has: page.locator('strong', { hasText: 'Charlie' }) });
const otherCard = (page: Page) => page.locator('.library-row .book').filter({ has: page.locator('strong', { hasText: 'Delta' }) });
const folderMember = (page: Page) => folder(page).locator('.book').first();
const actionsSheet = bookActionsSheet;

/**
 * The two ways to close the topmost layer. The Android Back action is fed through the listener
 * the application registered with the mock; the application registers it only while a layer is open.
 */
const WAYS = {
  Escape: async (page: Page) => { await page.keyboard.press('Escape'); },
  'Android Back': async (page: Page) => {
    await expect.poll(() => page.evaluate(() => !!window.__layers.back)).toBe(true);
    await page.evaluate(() => window.__layers.back!.onmessage({}));
  },
} as const;

for (const [way, closeTop] of Object.entries(WAYS)) {
  test.describe(way + ' closes the topmost library layer', () => {
    if (way === 'Android Back') test.use({ userAgent: 'Mozilla/5.0 (Linux; Android 15) AppleWebKit/537.36 Mobile' });

    test('the View sheet closes before the series folder under it, then the folder', async ({ page }) => {
      await installNative(page);
      await folderCard(page).click();
      await expect(folder(page)).toBeVisible();
      // The folder is modal, so a pointer cannot reach the library header: the click is dispatched
      // to the View button itself, the order of opening this regression needs.
      await page.getByRole('button', { name: 'View', exact: true }).evaluate(element => (element as HTMLElement).click());
      await expect(viewSheet(page)).toBeVisible();

      await closeTop(page);
      await expect(viewSheet(page)).toHaveCount(0);
      await expect(folder(page)).toBeVisible();

      await closeTop(page);
      await expect(folder(page)).toHaveCount(0);
    });

    test('the series folder closes before the cloud panel under it, then the panel', async ({ page }) => {
      await installNative(page);
      await detailsButton(page).click();
      await expect(cloudPanel(page)).toBeVisible();
      // A press outside the floating panel only closes it: the click is dispatched to the card itself, the
      // order of opening this regression needs.
      await folderCard(page).evaluate(element => (element as HTMLElement).click());
      await expect(folder(page)).toBeVisible();

      await closeTop(page);
      await expect(folder(page)).toHaveCount(0);
      // A hidden dialog is not yet a closed layer: the folder's native close event resets the
      // application's state in a later task, and a key pressed before it is taken by the folder.
      // The reader sees the state settled when the focus is back on the folder's card.
      await expect(folderCard(page)).toBeFocused();
      await expect(cloudPanel(page)).toBeVisible();

      await closeTop(page);
      await expect(cloudPanel(page)).toBeHidden();
      await expect(detailsButton(page)).toHaveAttribute('aria-expanded', 'false');
    });

    test('an expanded review list collapses first, then the panel closes with focus on the cloud button', async ({ page }) => {
      await installNative(page);
      await detailsButton(page).click();
      await page.getByRole('button', { name: 'Synchronized books', exact: true }).click();
      await expect(reviewList(page)).toBeVisible();

      await closeTop(page);
      await expect(reviewList(page)).toBeHidden();
      await expect(cloudPanel(page)).toBeVisible();

      await closeTop(page);
      await expect(cloudPanel(page)).toBeHidden();
      await expect(detailsButton(page)).toBeFocused();
    });

    test('the clear confirmation closes before the book-actions sheet under it, then the sheet', async ({ page }) => {
      await installNative(page);
      await openBookActions(page, looseCard(page));
      await sheetRow(page, BOOK_ACTIONS.clear).click();
      await expect(confirmDialog(page)).toBeVisible();

      await closeTop(page);
      await expect(confirmDialog(page)).toHaveCount(0);
      await expect(actionsSheet(page)).toBeVisible();
      await expect(sheetRow(page, BOOK_ACTIONS.clear)).toBeFocused();

      await closeTop(page);
      await expect(actionsSheet(page)).toHaveCount(0);
      await expect(looseCard(page)).toBeFocused();
    });

    test('from a series folder the confirmation, the sheet and the folder close one layer at a time', async ({ page }) => {
      await installNative(page);
      await folderCard(page).click();
      await expect(folder(page)).toBeVisible();
      await openBookActions(page, folderMember(page));
      await sheetRow(page, BOOK_ACTIONS.clear).click();
      await expect(confirmDialog(page)).toBeVisible();

      await closeTop(page);
      await expect(confirmDialog(page)).toHaveCount(0);
      await expect(actionsSheet(page)).toBeVisible();
      await expect(folder(page)).toBeVisible();

      await closeTop(page);
      await expect(actionsSheet(page)).toHaveCount(0);
      await expect(folder(page)).toBeVisible();
      await expect(folderMember(page)).toBeFocused();

      await closeTop(page);
      await expect(folder(page)).toHaveCount(0);
      await expect(folderCard(page)).toBeFocused();
    });

    test('the sheet closes before the series folder under it and returns the focus to the member that asked', async ({ page }) => {
      await installNative(page);
      await folderCard(page).click();
      await openBookActions(page, folderMember(page));

      await closeTop(page);
      await expect(actionsSheet(page)).toHaveCount(0);
      await expect(folder(page)).toBeVisible();
      await expect(folderMember(page)).toBeFocused();
    });

    test('one sheet at a time: a second trigger opens nothing and closing the first returns the focus to its card', async ({ page }) => {
      await installNative(page);
      await openBookActions(page, looseCard(page));
      await otherCard(page).dispatchEvent('contextmenu');
      await expect(actionsSheet(page)).toHaveCount(1);
      await expect(actionsSheet(page)).toHaveAccessibleName('Charlie');

      await closeTop(page);
      await expect(actionsSheet(page)).toHaveCount(0);
      await expect(looseCard(page)).toBeFocused();
    });

    test('with nothing open it does nothing', async ({ page }) => {
      await installNative(page);
      const before = await page.evaluate(() => window.__layers.commands.length);

      if (way === 'Escape') await page.keyboard.press('Escape');
      else expect(await page.evaluate(() => window.__layers.back)).toBeUndefined();

      await expect(page.locator('dialog[open]')).toHaveCount(0);
      await expect(detailsButton(page)).toHaveAttribute('aria-expanded', 'false');
      expect(await page.evaluate(() => window.__layers.commands.length)).toBe(before);
    });
  });
}

test.describe('the sheet is held back by the layers above or around it', () => {
  test('an open Settings page holds it back', async ({ page }) => {
    await installNative(page);
    await gearButton(page).click();
    await expect(settingsPage(page)).toBeVisible();
    await otherCard(page).dispatchEvent('contextmenu');
    await expect(actionsSheet(page)).toHaveCount(0);
  });

  test('an open View sheet holds it back', async ({ page }) => {
    await installNative(page);
    await page.getByRole('button', { name: 'View', exact: true }).click();
    await expect(viewSheet(page)).toBeVisible();
    await otherCard(page).dispatchEvent('contextmenu');
    await expect(actionsSheet(page)).toHaveCount(0);
    await expect(viewSheet(page)).toBeVisible();
  });

  test('an open clear confirmation holds a second sheet back', async ({ page }) => {
    await installNative(page);
    await openBookActions(page, looseCard(page));
    await sheetRow(page, BOOK_ACTIONS.clear).click();
    await expect(confirmDialog(page)).toBeVisible();
    await otherCard(page).dispatchEvent('contextmenu');
    await expect(actionsSheet(page)).toHaveCount(1);
    await expect(actionsSheet(page)).toHaveAccessibleName('Charlie');
  });
});

test.describe('the gear while the cloud panel is open', () => {
  test('closes the panel, opens Settings, and closing Settings focuses the gear', async ({ page }) => {
    await installNative(page);
    await detailsButton(page).click();
    await expect(detailsButton(page)).toHaveAttribute('aria-expanded', 'true');

    await gearButton(page).click();
    await expect(settingsPage(page)).toBeVisible();
    await expect(detailsButton(page)).toHaveAttribute('aria-expanded', 'false');
    await expect(cloudPanel(page)).toBeHidden();

    await page.keyboard.press('Escape');
    await expect(settingsPage(page)).toHaveCount(0);
    await expect(gearButton(page)).toBeFocused();
  });
});
