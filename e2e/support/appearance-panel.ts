/* SPDX-License-Identifier: MPL-2.0 */
import { expect, type Page } from '@playwright/test';
import { APPEARANCE_PAGES, READER_CATALOG, type AppearancePage } from '../../src/lib/reader-strings';

const STRINGS = READER_CATALOG.en;
export { APPEARANCE_PAGES };

/** Opens an inner page of the open Appearance panel (bible §6.5). */
export async function openAppearancePage(page: Page, name: AppearancePage): Promise<void> {
  const panel = page.locator('.appearance-panel');
  await panel.getByRole('button', { name: STRINGS.appearancePage[name], exact: true }).click();
  await expect(panel.getByRole('heading', { name: STRINGS.appearancePage[name], exact: true })).toBeVisible();
}
export async function leaveAppearancePage(page: Page): Promise<void> {
  await page.locator('.appearance-panel').getByRole('button', { name: STRINGS.back, exact: true }).click();
}
