/* SPDX-License-Identifier: MPL-2.0 */
import { test, expect, type Page } from '@playwright/test';

/**
 * The focus ring follows the keyboard (bible §9.3). WebKit, the engine of iOS and of the Linux app, matches
 * `:focus-visible` on a control that code focuses after a tap, so this spec matters most there.
 */
const gear = (page: Page) => page.getByRole('button', { name: 'Settings', exact: true });
const back = (page: Page) => page.getByRole('button', { name: 'Back', exact: true });

test('a screen opened with a tap moves the focus to Back without a ring', async ({ page }) => {
  await page.goto('/');
  await gear(page).click();
  await expect(back(page)).toBeFocused();
  await expect(back(page)).toHaveCSS('outline-style', 'none');
  await back(page).click();
  await expect(gear(page)).toBeFocused();
  await expect(gear(page)).toHaveCSS('outline-style', 'none');
});

test('the ring is there for the keyboard, and comes back at the first key after a tap', async ({ page }) => {
  await page.goto('/');
  await gear(page).press('Enter');
  await expect(back(page)).toBeFocused();
  await expect(back(page)).toHaveCSS('outline-style', 'solid');
  await back(page).click();
  await expect(gear(page)).toHaveCSS('outline-style', 'none');
  await page.keyboard.press('Shift+Tab');
  await expect(page.locator(':focus')).toHaveCSS('outline-style', 'solid');
});
