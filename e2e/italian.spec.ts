/* SPDX-License-Identifier: MPL-2.0 */
import { test, expect, type Page } from '@playwright/test';
import { readFile } from 'node:fs/promises';
import { importAndOpen } from './support/import';

/**
 * The interface on an Italian device, at the narrowest phone width (bible §10, §11): it follows the
 * device language, and its longer words fit. The Italian wording itself is asserted by the catalog tests.
 */
test.use({ locale: 'it-IT', viewport: { width: 320, height: 640 } });

/** Visible text that leaves the screen sideways or is cut by its own box, unless its box ends it with an ellipsis. */
async function cutText(page: Page): Promise<string[]> {
  return page.evaluate(() => {
    const dialogs = document.querySelectorAll('dialog[open]');
    const surface = dialogs[dialogs.length - 1] ?? document.querySelector('main')!;
    return [...surface.querySelectorAll<HTMLElement>('button, label, legend, summary, p, h1, h2, h3, li, dt, dd, span, strong')]
      .filter(element => element.checkVisibility({ visibilityProperty: true }) && !element.closest('.visually-hidden, .reveal, [inert]'))
      .filter(element => [...element.childNodes].some(node => node.nodeType === Node.TEXT_NODE && node.textContent?.trim()))
      .filter(element => {
        const text = document.createRange();
        text.selectNodeContents(element);
        const box = text.getBoundingClientRect();
        const { textOverflow, overflowX } = getComputedStyle(element);
        if (textOverflow === 'ellipsis') return false;
        return box.left < -0.5 || box.right > innerWidth + 0.5
          || (overflowX !== 'visible' && element.scrollWidth > element.clientWidth + 1);
      })
      .map(element => element.textContent!.trim());
  });
}

async function expectFits(page: Page, surface: string) {
  expect(await cutText(page), surface).toEqual([]);
}

test('the library, the reader and Settings speak Italian and fit a 320 px screen', async ({ page }) => {
  await page.goto('/');
  await expect(page.locator('html')).toHaveAttribute('lang', 'it');
  await expect(page.getByText('Nient’altro che il libro. Importa un EPUB per iniziare.')).toBeVisible();
  await expectFits(page, 'empty library');

  await importAndOpen(page, 'fixture.epub', await readFile('tests/fixtures/native-smoke/minima-smoke.epub'));
  await expect(page.locator('.reader > button.status')).toHaveText(/alla fine del capitolo|Fine del capitolo/, { timeout: 15000 });
  await expectFits(page, 'reading page');

  await page.getByRole('button', { name: 'Comandi di lettura' }).press('Enter');
  const tools = page.getByRole('navigation', { name: 'Comandi di lettura' });
  await expect(tools.getByRole('button')).toHaveText(['Indice', 'Evidenziazioni', 'Aspetto']);
  await expectFits(page, 'reading controls');

  await tools.getByRole('button', { name: 'Aspetto' }).click();
  await expectFits(page, 'appearance panel');
  for (const name of ['Testo', 'Pagina', 'Cambio pagina', 'Spazi']) {
    await page.getByRole('button', { name, exact: true }).click();
    await expectFits(page, 'appearance panel, ' + name);
    if (name !== 'Spazi') await page.getByRole('button', { name: 'Indietro', exact: true }).click();
  }
  await expect(page.getByText('Interlinea (1,65)')).toBeVisible();
  await expect(page.getByText('Spazio tra i paragrafi (come nel libro)')).toBeVisible();
  await page.getByRole('complementary', { name: 'Aspetto' }).getByRole('button', { name: 'Chiudi' }).click();

  await tools.getByRole('button', { name: 'Indice' }).click();
  await expect(page.getByRole('group', { name: 'Mostra' }).getByRole('button')).toHaveText(['Tutto', 'Capitoli', 'Evidenziazioni']);
  await expectFits(page, 'book map');
  await page.getByRole('button', { name: 'Esporta', exact: true }).click();
  await expect(page.getByRole('button', { name: /^Esporta Markdown/ })).toBeVisible();
  await expectFits(page, 'export sheet');
  await page.getByRole('dialog').getByRole('button', { name: 'Chiudi' }).click();
  await page.getByRole('complementary').getByRole('button', { name: 'Chiudi' }).click();

  await page.getByRole('button', { name: 'Libreria', exact: true }).click();
  await expect(page.getByText('Libreria · 1 libro')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Continua a leggere' })).toBeVisible();
  await expectFits(page, 'library');
  await page.getByRole('button', { name: 'Vista' }).click();
  await expect(page.getByText('Raggruppa per')).toBeVisible();
  await expectFits(page, 'view card');
  await page.keyboard.press('Escape');

  await page.getByRole('button', { name: 'Impostazioni' }).click();
  await expect(page.getByRole('heading', { name: 'Impostazioni' })).toBeVisible();
  await expectFits(page, 'settings');
});
