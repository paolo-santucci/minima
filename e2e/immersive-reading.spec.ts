/* SPDX-License-Identifier: MPL-2.0 */
/**
 * The system bars leave while a book is read and come back with the controls (bible §2). The shell is a
 * stand-in with the contract of `SystemBars.kt` and `ShellInsets.kt`: it reports new insets each time the
 * bars change, and the page of the book must not move with them.
 */
import { expect, test, type Page } from '@playwright/test';
import { strToU8, zipSync } from 'fflate';
import { importAndOpen } from './support/import';

const book = () => Buffer.from(zipSync({
  mimetype: [strToU8('application/epub+zip'), { level: 0 }],
  'META-INF/container.xml': strToU8('<container xmlns="urn:oasis:names:tc:opendocument:xmlns:container" version="1.0"><rootfiles><rootfile full-path="book.opf" media-type="application/oebps-package+xml"/></rootfiles></container>'),
  'book.opf': strToU8('<package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="id"><metadata xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:identifier id="id">urn:uuid:minima-immersive</dc:identifier><dc:title>Quiet Book</dc:title><dc:language>en</dc:language><meta property="dcterms:modified">2026-01-01T00:00:00Z</meta></metadata><manifest><item id="nav" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav"/><item id="one" href="one.xhtml" media-type="application/xhtml+xml"/></manifest><spine><itemref idref="one"/></spine></package>'),
  'nav.xhtml': strToU8('<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops"><head><title>Contents</title></head><body><nav epub:type="toc"><ol><li><a href="one.xhtml">Chapter 1</a></li></ol></nav></body></html>'),
  'one.xhtml': strToU8('<html xmlns="http://www.w3.org/1999/xhtml"><head><title>One</title></head><body><h1>Chapter 1</h1><p>' + 'word '.repeat(900) + '</p></body></html>'),
}));

type Sides = { top: number; right: number; bottom: number; left: number };
type Shell = { __hidden: boolean[] };

/** A phone whose bars cover `bars` while they show, and whose cutout always covers `cutout`. */
async function openOnPhone(page: Page, bars: Sides, cutout: Sides) {
  await page.addInitScript(({ bars, cutout }) => {
    const hidden: boolean[] = [];
    const request = () => {
      const covered = hidden.at(-1) ? cutout : bars;
      window.dispatchEvent(new CustomEvent('minima-insets', { detail: { ...covered, reading: cutout } }));
    };
    Object.assign(window, {
      __hidden: hidden,
      MinimaInsets: { request },
      MinimaSystemBars: { darkPage() {}, hide(on: boolean) { hidden.push(on); request(); } },
    });
  }, { bars, cutout });
  await page.goto('/');
  await importAndOpen(page, 'quiet.epub', book());
  await expect(page.locator('.reader > .status')).toContainText('left in chapter', { timeout: 20000 });
}
const barsHidden = (page: Page) => page.evaluate(() => (window as unknown as Shell).__hidden.at(-1));
const controls = (page: Page) => page.getByRole('button', { name: 'Reading controls', exact: true }).press('Enter');
const boxOf = async (page: Page, selector: string) => (await page.locator(selector).first().boundingBox())!;

test.describe('upright', () => {
  test.use({ viewport: { width: 390, height: 844 } });

  test('the bars are hidden on the page alone and come back with the controls', async ({ page }) => {
    await openOnPhone(page, { top: 40, right: 0, bottom: 48, left: 0 }, { top: 0, right: 0, bottom: 0, left: 0 });
    await expect.poll(() => barsHidden(page)).toBe(true);
    await controls(page);
    await expect.poll(() => barsHidden(page)).toBe(false);
    await page.locator('[data-tab="toc"]').click();
    expect(await barsHidden(page)).toBe(false);
    await page.keyboard.press('Escape');
    await page.keyboard.press('Escape');
    await expect.poll(() => barsHidden(page)).toBe(true);
    await controls(page);
    await page.getByRole('button', { name: 'Library', exact: true }).click();
    await expect(page.getByRole('button', { name: 'Import EPUB' })).toBeVisible();
    expect(await barsHidden(page)).toBe(false);
  });

  test('the book takes the room of the bars, below the cutout, and stays still when they come back', async ({ page }) => {
    await openOnPhone(page, { top: 40, right: 0, bottom: 48, left: 0 }, { top: 30, right: 0, bottom: 0, left: 0 });
    const reading = await boxOf(page, '.publication');
    const status = await boxOf(page, '.reader > .status');
    expect(reading.y).toBe(30);
    expect(status.y + status.height).toBe(844);
    await controls(page);
    await expect.poll(() => barsHidden(page)).toBe(false);
    await expect(page.locator('.reader-tools')).toBeVisible();
    expect(await boxOf(page, '.publication')).toEqual(reading);
    expect((await boxOf(page, '.reader-top .icon-button')).y).toBeGreaterThanOrEqual(40);
    const tab = await boxOf(page, '.reader-tools .tab');
    expect(tab.y + tab.height).toBeLessThanOrEqual(844 - 48);
  });
});

test.describe('on its side', () => {
  test.use({ viewport: { width: 844, height: 390 } });

  test('buttons at the side move the controls, not the book', async ({ page }) => {
    await openOnPhone(page, { top: 24, right: 48, bottom: 0, left: 30 }, { top: 0, right: 0, bottom: 0, left: 30 });
    const reading = await boxOf(page, '.publication');
    expect([reading.x, reading.x + reading.width]).toEqual([30, 844]);
    await controls(page);
    await expect(page.locator('.reader-tools')).toBeVisible();
    expect(await boxOf(page, '.publication')).toEqual(reading);
    const surface = await boxOf(page, '.reader-tools');
    expect(surface.x + surface.width).toBe(844);
    const last = (await page.locator('.reader-tools .tab').last().boundingBox())!;
    expect(last.x + last.width).toBeLessThanOrEqual(844 - 48);
    await page.locator('[data-tab="appearance"]').click();
    const close = (await page.locator('.panel').getByRole('button', { name: 'Close' }).boundingBox())!;
    expect(close.x + close.width).toBeLessThanOrEqual(844 - 48);
  });
});
