/* SPDX-License-Identifier: MPL-2.0 */
import { expect, type Locator, type Page } from '@playwright/test';
import type { ProviderKind } from '../../src/lib/sync/provider-session';
import { SETTINGS } from './names';

/**
 * CSS selector of the fields that connect or sign in to a cloud. They live only on their own
 * level of Settings. Exported for code that runs inside the page (`page.evaluate`), where a
 * Playwright locator is not available.
 */
export const SYNC_PANEL_SELECTOR = 'section[aria-label="Synchronization settings"]';

/** The connect or sign-in form, addressed by its own accessible name. */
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

/** The box of the sync details behind the header's sync line; hidden while closed. */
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

/** The row of the first Settings page that says how synchronization is and opens its menu; `data-provider-state` carries the setup. */
export function syncSettingsRow(page: Page): Locator {
  return settingsDialog(page).locator('button.settings-row[data-provider-state]');
}

/** One cloud in the Synchronization menu. */
export function serviceRow(page: Page, kind: ProviderKind): Locator {
  return settingsDialog(page).locator(`button[data-service="${kind}"]`);
}

/** The books in the cloud, or the removed books when no cloud is in use: one row of the menu opens both. */
export function cloudRow(page: Page): Locator {
  return settingsDialog(page).locator('button[data-opener="cloud"]');
}

/** The heading of the level on screen, which names the dialog. */
export function levelHeading(page: Page, name: string): Locator {
  return settingsDialog(page).getByRole('heading', { level: 2, name, exact: true });
}

/** Presses Back until the level called `name` is on screen: Back is held while a change is in flight. */
async function backTo(page: Page, name: string): Promise<void> {
  await expect(async () => {
    if (!(await levelHeading(page, name).isVisible())) await settingsDialog(page).getByRole('button', { name: SETTINGS.back, exact: true }).click({ timeout: 1000 });
    await expect(levelHeading(page, name)).toBeVisible({ timeout: 500 });
  }).toPass();
}

/** Shows the Synchronization menu, from the library or from any level of Settings. */
export async function openSyncMenu(page: Page): Promise<void> {
  await openSettings(page);
  if (await levelHeading(page, SETTINGS.pageTitle).isVisible()) await settingsDialog(page).locator('button[data-opener="sync"]').click();
  else await backTo(page, SETTINGS.syncSection);
  await expect(levelHeading(page, SETTINGS.syncSection)).toBeVisible();
}

/** The rows of the removed books, in the order they are drawn. */
export function removedBookRows(page: Page): Locator {
  return settingsDialog(page).getByRole('listitem').filter({ has: page.getByRole('button', { name: SETTINGS.restore, exact: true }) });
}

/** Opens the level that lists the books in the cloud and the removed ones. */
export async function openRemovedBooks(page: Page): Promise<void> {
  await openSyncMenu(page);
  await cloudRow(page).click();
  await expect(cloudRow(page)).toHaveCount(0);
}

/**
 * Activates Restore on the row titled `title` of the open level and returns without waiting for
 * the outcome, so a test can observe the pending state. The row is addressed by its title, not by its position.
 */
export async function restoreRemoved(page: Page, title: string): Promise<void> {
  const row = removedBookRows(page).filter({ hasText: title });
  await row.getByRole('button', { name: SETTINGS.restore, exact: true }).click();
}

/**
 * Opens the page that connects `kind`: directly from its row, or, for the cloud in use, through its own
 * page and `Change folder`, which only WebDAV has.
 */
export async function openConnect(page: Page, kind: ProviderKind): Promise<void> {
  await openSyncMenu(page);
  const inUse = await serviceRow(page, kind).getAttribute('aria-current') === 'true';
  await serviceRow(page, kind).click();
  if (inUse) await settingsDialog(page).locator('button[data-opener="folder"]').click();
  await expect(syncPanel(page)).toBeVisible();
}

/** Opens the page of the cloud in use. */
export async function openService(page: Page): Promise<void> {
  await openSyncMenu(page);
  await settingsDialog(page).locator('button[data-service][aria-current="true"]').click();
}

/** Opens the page that replaces the sign-in of the cloud in use. */
export async function openSignIn(page: Page): Promise<void> {
  await openService(page);
  await settingsDialog(page).locator('button[data-opener="sign-in"]').click();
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
 * Opens the sync details: the line under the library header. They show the state, its facts and the
 * choices that wait, never the setup. The Settings page is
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

/** Rereads the local catalog, which the actions of a book come from, as opening and closing the sync details does. */
export async function loadCatalog(page: Page): Promise<void> {
  await openSyncPanel(page);
  await closeSyncPanel(page);
}

/** Closes the Settings page and returns to the library, one level at a time, as a user would. */
export async function closeSettings(page: Page): Promise<void> {
  const dialog = settingsDialog(page);
  // Back is held while a connect, switch or disconnect is in flight, so each click is retried until it takes.
  await expect(async () => {
    if (await dialog.isVisible()) await dialog.getByRole('button', { name: SETTINGS.back, exact: true }).click({ timeout: 1000 });
    await expect(dialog).toBeHidden({ timeout: 100 });
  }).toPass({ intervals: [50] });
}

/** Shows the first page of Settings, from the library or from any of its levels, and returns the Synchronization row. */
export async function settingsProviderRow(page: Page): Promise<Locator> {
  await openSettings(page);
  await backTo(page, SETTINGS.pageTitle);
  return syncSettingsRow(page);
}

/** Opens the technical details at the foot of the Synchronization menu and returns them. */
export async function openTechnicalDetails(page: Page): Promise<Locator> {
  await openSyncMenu(page);
  const details = settingsDialog(page).locator('details.sync-technical');
  if (await details.getAttribute('open') === null) await details.locator('summary').click();
  return details;
}

/** The way from the sync details to the Synchronization menu. */
export function manageSync(page: Page): Locator {
  return cloudPanel(page).locator('.sync-manage');
}

/** The one step the sync details offer for the state, when it has one. */
export function syncPanelAction(page: Page): Locator {
  return cloudPanel(page).locator('.sync-action');
}

/** One waiting choice of the sync details, or all of them. */
export function choiceRows(page: Page): Locator {
  return cloudPanel(page).locator('button[data-choice]');
}

/** Disconnects the cloud in use from its own page and confirms it in the dialog. */
export async function confirmDisconnect(page: Page): Promise<void> {
  await openService(page);
  await settingsDialog(page).locator('button[data-opener="disconnect"]').click();
  await confirmButton(page, SETTINGS.disconnectConfirm).click();
}
