/* SPDX-License-Identifier: MPL-2.0 */
import { expect, type Locator, type Page } from '@playwright/test';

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

/** The cloud status panel behind the header icon; it is hidden, not unmounted, while closed. */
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

/**
 * Opens the synchronization status panel: the header cloud button. It shows the
 * status line and the synchronized-books list, never the setup. The Settings page is
 * modal, so it is closed first when open. It is idempotent when the panel is already open.
 */
export async function openSyncPanel(page: Page): Promise<void> {
  if (await settingsDialog(page).isVisible()) await closeSettings(page);
  const trigger = page.getByRole('button', { name: 'Synchronization', exact: true });
  if ((await trigger.getAttribute('aria-expanded')) !== 'true') await trigger.click();
  await expect(cloudPanel(page)).toBeVisible();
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
