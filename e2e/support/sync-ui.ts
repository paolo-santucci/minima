/* SPDX-License-Identifier: MPL-2.0 */
import { expect, type Locator, type Page } from '@playwright/test';
import { REMOVED_BOOKS_ROW, SETTINGS } from './names';

/**
 * CSS selector of the synchronization setup section. It lives only on the Settings
 * sub-page. Exported for code that runs inside the page (`page.evaluate`), where a
 * Playwright locator is not available.
 */
export const SYNC_PANEL_SELECTOR = 'section[aria-label="Synchronization settings"]';

/** The synchronization setup section, addressed by its own accessible name. */
export function syncPanel(page: Page): Locator {
  return page.locator(SYNC_PANEL_SELECTOR);
}

/** The Settings page itself, for assertions about its own content (notes, alerts, Back). */
export function settingsPage(page: Page): Locator {
  return page.locator('dialog.settings-page');
}

/** The full-screen Settings page. */
function settingsDialog(page: Page): Locator {
  return page.locator('dialog.settings-page');
}

/** The status panel behind the header's sync line; it is hidden, not unmounted, while closed. */
function cloudPanel(page: Page): Locator {
  return page.locator('div.sync-panel');
}

/**
 * Opens the Settings page (the gear in the library header) and waits for it. It is
 * idempotent when the page is already open.
 */
export async function openSettings(page: Page): Promise<void> {
  const dialog = settingsDialog(page);
  if (!(await dialog.isVisible())) await page.getByRole('button', { name: 'Settings', exact: true }).click();
  await expect(dialog).toBeVisible();
}

/**
 * The book-actions sheet (bible 6.6): the one `dialog.sheet` that holds action rows. The View sheet is also a
 * `dialog.sheet` but has no rows, so the rows are what tell them apart.
 */
export function bookActionsSheet(page: Page): Locator {
  return page.locator('dialog.sheet').filter({ has: page.locator('.sheet-rows') });
}

/** One action row of the open sheet, addressed by its accessible name. */
export function sheetRow(page: Page, name: string): Locator {
  return bookActionsSheet(page).getByRole('button', { name, exact: true });
}

/** The modal confirmation of bible 6.7; at most one is open at a time. */
export function confirmDialog(page: Page): Locator {
  return page.locator('dialog.confirm-dialog');
}

/** A button of the open confirmation, addressed by its accessible name. */
export function confirmButton(page: Page, name: string): Locator {
  return confirmDialog(page).getByRole('button', { name, exact: true });
}

/**
 * Opens the sheet of a card with the context-menu gesture and waits for it, so a test starts from the sheet
 * being open. The card is the cover button, not the focus-only Book actions button.
 */
export async function openBookActions(page: Page, card: Locator): Promise<void> {
  await card.click({ button: 'right' });
  await expect(bookActionsSheet(page)).toBeVisible();
}

/** The Removed books level: its heading is the one `h2` of the page while the level is open. */
export function removedBooksLevel(page: Page): Locator {
  return settingsDialog(page).getByRole('heading', { level: 2, name: SETTINGS.removedBooks, exact: true });
}

/** The rows of the Removed books level, in the order they are drawn. */
export function removedBookRows(page: Page): Locator {
  return settingsDialog(page).getByRole('listitem');
}

/**
 * Opens the Removed books level: the gear, then the Removed books row of the page. It is idempotent when the
 * level is already open. The row is drawn at once, so it needs no snapshot, provider or catalog to be ready.
 */
export async function openRemovedBooks(page: Page): Promise<void> {
  await openSettings(page);
  if (!(await removedBooksLevel(page).isVisible())) {
    await settingsDialog(page).getByRole('button', { name: REMOVED_BOOKS_ROW }).click();
  }
  await expect(removedBooksLevel(page)).toBeVisible();
}

/**
 * Activates Restore on the row titled `title` of the open Removed books level and returns without waiting for
 * the outcome, so a test can observe the pending state. The row is addressed by its title, not by its position.
 */
export async function restoreRemoved(page: Page, title: string): Promise<void> {
  const row = removedBookRows(page).filter({ hasText: title });
  await row.getByRole('button', { name: SETTINGS.restore, exact: true }).click();
}

/**
 * Opens the synchronization setup level: the gear, then the provider row. The setup
 * section carries the provider choice, disclosure and credentials. It is idempotent
 * when the setup level is already open.
 */
export async function openSyncSetup(page: Page): Promise<void> {
  await openSettings(page);
  if (!(await syncPanel(page).isVisible())) {
    await settingsDialog(page).locator('button.settings-row[data-provider-state]').click();
  }
  await expect(syncPanel(page)).toBeVisible();
}

/** The library's sync line, or the reader's title: the words that open the sync details (bible 6.2, 6.6). */
export function syncDetails(page: Page): Locator {
  return page.getByRole('button', { name: /Show synchronization status$/ });
}

/** The cloud in the library header and in the reader's top bar: a tap synchronizes (bible 6.2, 6.6). */
export function syncNow(page: Page): Locator {
  return page.getByRole('button', { name: 'Synchronize now', exact: true });
}

/**
 * Opens the synchronization status panel: the line under the library header. It shows the
 * status line and the synchronized-books list, never the setup. The Settings page is
 * modal, so it is closed first when open. It is idempotent when the panel is already open.
 */
export async function openSyncPanel(page: Page): Promise<void> {
  if (await settingsDialog(page).isVisible()) await closeSettings(page);
  const trigger = syncDetails(page);
  if ((await trigger.getAttribute('aria-expanded')) !== 'true') await trigger.click();
  await expect(cloudPanel(page)).toBeVisible();
}

/** Closes the sync details, which float over the shelf, so the books under them can be pressed again. */
export async function closeSyncPanel(page: Page): Promise<void> {
  const trigger = syncDetails(page);
  if ((await trigger.getAttribute('aria-expanded')) === 'true') await trigger.click();
  await expect(cloudPanel(page)).toBeHidden();
}

/**
 * Closes the Settings page and returns to the library. From the setup level it takes
 * Back twice (setup to page, page to library), as a user would.
 */
export async function closeSettings(page: Page): Promise<void> {
  const dialog = settingsDialog(page);
  const back = dialog.getByRole('button', { name: 'Back', exact: true });
  // Back is held while a connect, switch or disconnect is in flight, so each click is retried until it takes.
  await expect(async () => {
    if (await syncPanel(page).isVisible()) await back.click();
    await expect(syncPanel(page)).toBeHidden({ timeout: 1000 });
  }).toPass();
  await expect(async () => {
    if (await dialog.isVisible()) await back.click();
    await expect(dialog).toBeHidden({ timeout: 1000 });
  }).toPass();
}

/**
 * Shows the Settings page at its page level (stepping back from the setup level when
 * needed) and returns the provider row: the one place that states whether, and to
 * what, minima is connected. Its `data-provider-state` carries the state.
 */
export async function settingsProviderRow(page: Page): Promise<Locator> {
  const dialog = settingsDialog(page);
  await openSettings(page);
  const row = dialog.locator('button.settings-row[data-provider-state]');
  // Back is held while a connect, switch or disconnect is in flight, so the click is retried until it takes.
  await expect(async () => {
    if (await syncPanel(page).isVisible()) await dialog.getByRole('button', { name: 'Back', exact: true }).click();
    await expect(row).toBeVisible({ timeout: 1000 });
  }).toPass();
  return row;
}

/**
 * Activates Disconnect on the Settings page and confirms it in the dialog. When the
 * setup level is open it first steps back to the page level, where Disconnect lives.
 */
export async function confirmDisconnect(page: Page): Promise<void> {
  const dialog = settingsDialog(page);
  await openSettings(page);
  if (await syncPanel(page).isVisible()) await dialog.getByRole('button', { name: 'Back', exact: true }).click();
  await dialog.getByRole('button', { name: 'Disconnect', exact: true }).click();
  await page.locator('dialog.confirm-dialog').getByRole('button', { name: 'Disconnect', exact: true }).click();
}
