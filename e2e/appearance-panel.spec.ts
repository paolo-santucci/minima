/* SPDX-License-Identifier: MPL-2.0 */
import { readFile } from 'node:fs/promises';
import { test, expect, type Locator, type Page } from '@playwright/test';
import { APPEARANCE_PAGES, leaveAppearancePage, openAppearancePage } from './support/appearance-panel';
import { importAndOpen } from './support/import';

/**
 * E-ink mode (bible §6.8, §8): turned on in Settings, with two themes. And the Appearance panel (bible
 * §6.5): low pages that never scroll and leave the text in view, with E-ink mode on and off. Browser preview only: no e-paper screen ran.
 */
const BLACK = 'rgb(0, 0, 0)';
const WHITE = 'rgb(255, 255, 255)';
const FIXTURE = 'tests/fixtures/native-smoke/minima-smoke.epub';
/** A 5.84-inch e-ink phone, a 6.1-inch one and a 7-inch reader, in CSS pixels. */
const SCREENS = [{ width: 360, height: 720 }, { width: 412, height: 824 }, { width: 632, height: 840 }];

test.use({ viewport: SCREENS[0] });

const seed = (page: Page, appearance: object) => page.addInitScript(value => {
  // Only once, so a reload shows what the application itself has kept.
  if (sessionStorage.getItem('seeded')) return;
  sessionStorage.setItem('seeded', '1');
  localStorage.setItem('minima.appearance.v1', JSON.stringify(value));
}, appearance);
const EINK = { appearance: 'paper', followSystem: false, eink: true };

async function openBook(page: Page) {
  await page.goto('/');
  await importAndOpen(page, 'smoke.epub', await readFile(FIXTURE));
  await expect(page.locator('.reader > button.status')).toHaveText(/chapter|capitolo/i, { timeout: 15000 });
}
async function openAppearance(page: Page): Promise<Locator> {
  await page.locator('.reveal').first().waitFor({ state: 'attached' });
  const tab = page.locator('[data-tab="appearance"]');
  // On a busy machine the page can lose the first tap while the book is still settling.
  await expect(async () => {
    if (!await tab.isVisible()) await page.locator('.publication').click();
    await tab.click({ timeout: 2000 });
  }).toPass();
  return page.locator('.appearance-panel');
}
/** What the chrome paints, the publication left out. */
const painted = (page: Page) => page.evaluate(() => {
  const seen = new Set<string>();
  for (const el of document.querySelectorAll('main, main *')) {
    if (el.tagName.toLowerCase() === 'foliate-view') continue;
    const style = getComputedStyle(el);
    for (const value of [style.color, style.backgroundColor, style.borderTopColor, style.outlineColor]) seen.add(value);
  }
  return [...seen].filter(value => value !== 'rgba(0, 0, 0, 0)').sort();
});
const sheet = (page: Page) => page.locator('main').evaluate(main => getComputedStyle(main).backgroundColor);
const overflow = (panel: Locator) => panel.evaluate(el => el.scrollHeight - el.clientHeight);
/** The share of the page area that stays in view above the panel. */
const inView = (panel: Locator) => panel.evaluate(el => {
  const area = document.querySelector('foliate-view')!.getBoundingClientRect();
  return (el.getBoundingClientRect().top - area.top) / area.height;
});

test('E-ink mode is turned on in Settings, applies at once and is remembered', async ({ page }) => {
  await seed(page, { appearance: 'paper', followSystem: false });
  await page.goto('/');
  await page.getByRole('button', { name: 'Settings' }).click();
  const mode = page.getByRole('checkbox', { name: 'E-ink mode' });
  await expect(mode).not.toBeChecked();
  await expect(mode).toHaveAccessibleDescription(/^For e-paper screens/);
  await page.getByText('E-ink mode').click();
  await expect(page.locator('main')).toHaveAttribute('data-appearance', 'eink');
  expect(await sheet(page)).toBe(WHITE);
  await page.reload();
  await expect(page.locator('main')).toHaveAttribute('data-appearance', 'eink');
  await page.getByRole('button', { name: 'Settings' }).click();
  await mode.uncheck();
  await expect(page.locator('main')).toHaveAttribute('data-appearance', 'paper');
});

test('a reader who had chosen the former E-ink appearance keeps it', async ({ page }) => {
  await seed(page, { appearance: 'eink', followSystem: false });
  await page.goto('/');
  await expect(page.locator('main')).toHaveAttribute('data-appearance', 'eink');
  await page.getByRole('button', { name: 'Settings' }).click();
  await expect(page.getByRole('checkbox', { name: 'E-ink mode' })).toBeChecked();
});

test('Paper is black on white and Night its inverse, in the chrome and in the book', async ({ page }) => {
  await seed(page, EINK);
  await openBook(page);
  const panel = await openAppearance(page);
  await expect(panel.getByRole('radio', { name: 'E-ink' })).toHaveCount(0);
  const ink = () => page.frames().at(-1)!.locator('body').evaluate(body => getComputedStyle(body).color);
  expect(await painted(page)).toEqual([BLACK, WHITE]);
  expect([await sheet(page), await ink()]).toEqual([WHITE, BLACK]);
  await panel.getByRole('radio', { name: 'Night' }).check();
  await expect.poll(() => sheet(page)).toBe(BLACK);
  expect(await ink()).toBe(WHITE);
  expect(await painted(page)).toEqual([BLACK, WHITE]);
  await panel.getByRole('button', { name: 'Reset appearance' }).click();
  // The system is light here: the theme goes back, the kind of screen does not.
  await expect.poll(() => sheet(page)).toBe(WHITE);
  await expect(page.locator('main')).toHaveAttribute('data-appearance', 'eink');
});

for (const [locale, eink] of [['en-US', true], ['it-IT', true], ['en-US', false], ['it-IT', false]] as const) {
  test.describe(`${locale}, E-ink mode ${eink ? 'on' : 'off'}`, () => {
    test.use({ locale });
    test('no page of the Appearance panel scrolls on a phone, and each leaves a third of the text or more in view', async ({ page }) => {
      await seed(page, { ...EINK, eink });
      // The shell's volume keys add a row, as on Android.
      await page.addInitScript(() => Object.assign(window, { MinimaVolumeKeys: { capture() {} } }));
      await openBook(page);
      // The status bar and three-button navigation of a phone, which take their height from the page.
      await page.evaluate(() => { document.documentElement.style.setProperty('--shell-inset-top', '28px'); document.documentElement.style.setProperty('--shell-inset-bottom', '48px'); });
      const panel = await openAppearance(page);
      for (const screen of SCREENS) {
        await page.setViewportSize(screen);
        const at = (name: string) => `${name} at ${screen.width} x ${screen.height}`;
        const check = async (name: string) => {
          expect.soft(await overflow(panel), at(name)).toBeLessThanOrEqual(0);
          expect.soft(await inView(panel), at(name)).toBeGreaterThanOrEqual(1 / 3);
        };
        await check('first page');
        const rows = await panel.locator('.page-row').evaluateAll(all => all.map(row => { const { x, y } = row.getBoundingClientRect(); return [Math.round(x), Math.round(y)]; }));
        expect(new Set(rows.map(([x]) => x)).size, at('columns')).toBe(2);
        expect(new Set(rows.map(([, y]) => y)).size, at('rows')).toBe(2);
        for (const name of APPEARANCE_PAGES) {
          await panel.locator(`[data-page="${name}"]`).click();
          await expect(panel.locator('.back')).toBeFocused();
          await check(name);
          await panel.locator('.back').click();
          await expect(panel.locator(`[data-page="${name}"]`)).toBeFocused();
        }
      }
    });
  });
}

for (const eink of [true, false]) test(`values change with − and + or the slider between them, and Escape goes back one page before it closes the panel, E-ink mode ${eink ? 'on' : 'off'}`, async ({ page }) => {
  await seed(page, { ...EINK, eink });
  await openBook(page);
  const panel = await openAppearance(page);
  await openAppearancePage(page, 'text');
  await expect(panel.locator('.amount:has(button + input[type=range] + button)')).toHaveCount(1);
  await panel.getByRole('button', { name: 'Larger text' }).click();
  await expect(panel.getByText('Text size (105%)')).toBeVisible();

  await leaveAppearancePage(page);
  await openAppearancePage(page, 'spacing');
  await expect(panel.locator('.amount:has(button + input[type=range] + button)')).toHaveCount(3);
  await panel.getByRole('button', { name: /^Line spacing.*increase$/ }).click();
  await expect(panel.getByText('Line spacing (1.70)')).toBeVisible();
  await panel.getByRole('slider', { name: /^Line spacing/ }).fill('1.5');
  await expect(panel.getByText('Line spacing (1.50)')).toBeVisible();
  const less = panel.getByRole('button', { name: /^Paragraph spacing.*decrease$/ });
  await expect(less).toHaveAttribute('aria-disabled', 'true');
  await panel.getByRole('button', { name: /^Paragraph spacing.*increase$/ }).click();
  await expect(panel.getByText('Paragraph spacing (none)')).toBeVisible();
  await less.click();
  await expect(panel.getByText('Paragraph spacing (as in the book)')).toBeVisible();

  await page.keyboard.press('Escape');
  await expect(panel.getByRole('button', { name: 'Spacing', exact: true })).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(panel).toHaveCount(0);
});

test('the paragraph spacing reaches the book, is remembered, and is the book\'s own again after a reset', async ({ page }) => {
  await seed(page, { appearance: 'paper', followSystem: false });
  await openBook(page);
  const panel = await openAppearance(page);
  await openAppearancePage(page, 'spacing');
  const margins = () => page.frames().at(-1)!.locator('p').first().evaluate(p => { const { marginTop, marginBottom } = getComputedStyle(p); return [marginTop, marginBottom]; });
  const own = await margins();
  await panel.getByRole('slider', { name: /^Paragraph spacing/ }).fill('1.5');
  await expect.poll(margins).toEqual(['24px', '0px']);
  expect(await page.evaluate(() => JSON.parse(localStorage.getItem('minima.typography.v1')!).paragraphSpacing)).toBe(1.5);
  await leaveAppearancePage(page);
  await panel.getByRole('button', { name: 'Reset appearance' }).click();
  await expect.poll(margins).toEqual(own);
});
