/* SPDX-License-Identifier: MPL-2.0 */
/**
 * Page turns by a real finger, with the slide on, on a screen like an Android phone's: 2.625 screen
 * pixels to a CSS pixel, so a page never rests on the exact offset the paginator snaps to. An emulated
 * `deviceScaleFactor` keeps whole CSS pixels and hides that, so the browser itself is started with it.
 */
import { test, expect, type Page } from '@playwright/test';
import { zipSync, strToU8 } from 'fflate';

const sentence = 'The quiet reader turns another page and finds the story waiting exactly where it was left. ';
const LONG = Buffer.from(zipSync({
  mimetype: [strToU8('application/epub+zip'), { level: 0 }],
  'META-INF/container.xml': strToU8('<container xmlns="urn:oasis:names:tc:opendocument:xmlns:container" version="1.0"><rootfiles><rootfile full-path="book.opf" media-type="application/oebps-package+xml"/></rootfiles></container>'),
  'book.opf': strToU8('<package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="id"><metadata xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:identifier id="id">urn:uuid:minima-page-turn</dc:identifier><dc:title>Page Turn Fixture</dc:title><dc:language>en</dc:language></metadata><manifest><item id="one" href="one.xhtml" media-type="application/xhtml+xml"/></manifest><spine><itemref idref="one"/></spine></package>'),
  'one.xhtml': strToU8('<html xmlns="http://www.w3.org/1999/xhtml"><head><title>One</title></head><body>' +
    Array.from({ length: 80 }, (_, i) => '<p>Paragraph ' + (i + 1) + '. ' + sentence.repeat(3) + '</p>').join('') + '</body></html>'),
}));

const WIDTH = 411;
/** Longer than the 300 ms slide, and than a second one that would undo it. */
const SETTLED = 700;

const readerStart = (page: Page) => page.evaluate(() => {
  const { start, size } = (document.querySelector('foliate-view') as unknown as { renderer: { start: number; size: number } }).renderer;
  return start / size;
});

test('taps and swipes keep the page they turned to', async ({ playwright, browserName, baseURL, launchOptions }) => {
  test.skip(browserName !== 'chromium', 'needs a Chromium switch and real touch input');
  const browser = await playwright.chromium.launch({ ...launchOptions, args: ['--force-device-scale-factor=2.625', '--window-size=' + WIDTH + ',890'] });
  try {
    const context = await browser.newContext({ baseURL, viewport: null, deviceScaleFactor: undefined, isMobile: undefined, hasTouch: true, reducedMotion: 'no-preference' });
    const page = await context.newPage();
    await page.goto('/');
    await page.locator('input[type=file]').setInputFiles({ name: 'long.epub', mimeType: 'application/epub+zip', buffer: LONG });
    await expect(page.getByRole('button', { name: /min left in chapter/ })).toBeVisible({ timeout: 20000 });
    await page.evaluate(() => document.fonts.ready);
    // The first layout is still settling when the estimate appears.
    await page.waitForTimeout(SETTLED);
    expect(await page.evaluate(() => devicePixelRatio)).toBe(2.625);
    // Chrome may refuse a window as narrow as a phone; the fraction of a pixel is what matters.
    const width = await page.evaluate(() => innerWidth);

    const cdp = await context.newCDPSession(page);
    const touch = (type: 'touchStart' | 'touchMove' | 'touchEnd', x?: number) =>
      cdp.send('Input.dispatchTouchEvent', { type, touchPoints: x === undefined ? [] : [{ x, y: 400 }] });
    const swipe = async (...stops: number[]) => {
      await touch('touchStart', stops[0]);
      for (const x of stops.slice(1)) { await touch('touchMove', x); await page.waitForTimeout(16); }
      await touch('touchEnd');
    };
    /** Pages moved once everything has settled; a fixed wait, because the fault comes after the turn. */
    const moved = async (act: () => Promise<unknown>) => {
      const before = await readerStart(page);
      await act();
      await page.waitForTimeout(SETTLED);
      return Math.round((await readerStart(page) - before) * 100) / 100;
    };
    for (let i = 0; i < 5; i++) expect(await moved(() => page.touchscreen.tap(width * 0.93, 400)), 'forward tap ' + i).toBe(1);
    expect(await moved(() => page.touchscreen.tap(width * 0.05, 400)), 'back tap').toBe(-1);
    expect(await moved(() => swipe(330, 280, 230, 180, 130, 131)), 'swipe that ends one pixel back').toBe(1);
    expect(await moved(() => swipe(330, 290, 250, 215, 190, 178, 172, 170)), 'swipe that slows down').toBe(1);
    expect(await moved(() => swipe(130, 180, 230, 280, 279)), 'swipe back').toBe(-1);
    expect(await moved(() => swipe(330, 280, 230, 260, 300)), 'swipe taken back').toBe(0);
  } finally {
    await browser.close();
  }
});
