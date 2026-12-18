/* SPDX-License-Identifier: MPL-2.0 */
import { test, expect, type Page } from '@playwright/test';
import { zipSync, strToU8 } from 'fflate';

/**
 * Library covers (LIB-003, bible §6.6) in browser preview: the first open of a
 * book makes a device-local thumbnail from its EPUB cover, and the library grid
 * shows it from then on. A book without a cover keeps its typographic cover.
 */

// A 2 × 3 opaque PNG: small enough to inline, real enough for the canvas to decode.
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAIAAAADCAIAAAA2iEnWAAAAFElEQVR4nGNU8UplYGBgYmBgQFAAD7wA2SjTgH4AAAAASUVORK5CYII=', 'base64');

function epub(title: string, cover: boolean): Buffer {
  const coverItem = cover ? '<item id="cover" href="cover.png" media-type="image/png" properties="cover-image"/>' : '';
  return Buffer.from(zipSync({
    mimetype: [strToU8('application/epub+zip'), { level: 0 }],
    'META-INF/container.xml': strToU8('<container xmlns="urn:oasis:names:tc:opendocument:xmlns:container" version="1.0"><rootfiles><rootfile full-path="book.opf" media-type="application/oebps-package+xml"/></rootfiles></container>'),
    'book.opf': strToU8('<package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="id"><metadata xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:identifier id="id">urn:uuid:' + title + '</dc:identifier><dc:title>' + title + '</dc:title><dc:language>en</dc:language><dc:creator>Test Author</dc:creator><meta property="dcterms:modified">2026-01-01T00:00:00Z</meta></metadata><manifest><item id="nav" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav"/><item id="one" href="one.xhtml" media-type="application/xhtml+xml"/>' + coverItem + '</manifest><spine><itemref idref="one"/></spine></package>'),
    'nav.xhtml': strToU8('<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops"><head><title>Contents</title></head><body><nav epub:type="toc"><ol><li><a href="one.xhtml">Chapter 1</a></li></ol></nav></body></html>'),
    'one.xhtml': strToU8('<html xmlns="http://www.w3.org/1999/xhtml"><head><title>One</title></head><body><h1>Chapter 1</h1><p>A quiet page.</p></body></html>'),
    ...(cover ? { 'cover.png': PNG } : {}),
  }));
}

async function importAndReturn(page: Page, name: string, buffer: Buffer) {
  await page.locator('.library input[type=file]').setInputFiles({ name, mimeType: 'application/epub+zip', buffer });
  const controls = page.getByRole('button', { name: 'Reading controls', exact: true });
  await expect(controls).toBeAttached({ timeout: 15000 });
  // The thumbnail is made once the publication is open and rendering.
  await expect.poll(async () => {
    for (const frame of page.frames()) {
      if (frame === page.mainFrame()) continue;
      try { if (await frame.getByText('A quiet page.', { exact: true }).isVisible()) return true; } catch { /* replaced frame */ }
    }
    return false;
  }, { timeout: 15000 }).toBe(true);
  await controls.press('Enter');
  await page.getByRole('button', { name: 'Library', exact: true }).click();
}

const shelfBook = (page: Page, title: string) => page.locator('.shelf .book').filter({ hasText: title });

test('the first open makes a thumbnail that the library keeps showing after a reload', async ({ page }) => {
  await page.goto('/');
  await importAndReturn(page, 'covered.epub', epub('Covered Book', true));
  const cover = shelfBook(page, 'Covered Book').locator('img');
  await expect(cover).toBeVisible();
  await expect.poll(() => cover.evaluate((img: HTMLImageElement) => img.complete && img.naturalWidth)).toBe(2);
  expect(await cover.getAttribute('alt')).toBe('');
  await page.reload();
  await expect(shelfBook(page, 'Covered Book').locator('img')).toBeVisible();
});

test('a book without a cover keeps its typographic cover', async ({ page }) => {
  await page.goto('/');
  await importAndReturn(page, 'plain.epub', epub('Plain Book', false));
  const book = shelfBook(page, 'Plain Book');
  await expect(book.locator('.typographic')).toBeVisible();
  await expect(book.locator('img')).toHaveCount(0);
});
