/* SPDX-License-Identifier: MPL-2.0 */
// M5 TASK-16: reflow, page lifecycle and offline resume (spec FR-17, FR-18, FR-19, NFR-11).
// The tolerances below are PROPOSED per spec OQ-20 and are not requirements: the section of
// the stored CFI must match exactly and the logical section fraction may move by at most
// FRACTION_TOLERANCE. Browser preview only: the fake native surface is not involved, so
// nothing here says anything about installed-device, Flatpak or live-provider behaviour.
import { test, expect, type Page, type Frame } from '@playwright/test';
import { zipSync, strToU8 } from 'fflate';
import { openAppearancePage } from './support/appearance-panel';
import { importAndOpen } from './support/import';

/** Proposed (OQ-20), not a requirement: maximum movement of the section fraction. */
const FRACTION_TOLERANCE = 0.02;
const LINES = 2000;
const MIDDLE_LINE = 1000;
/** Not a decodable position: the paragraph step is far beyond the section's children. */
const UNRESOLVABLE_CFI = 'epubcfi(/6/4!/4/99998/1:0)';
const FALLBACK_NOTICE = 'Your saved position could not be restored';

const xhtml = (body: string) => '<html xmlns="http://www.w3.org/1999/xhtml"><head><title>T</title></head><body>' + body + '</body></html>';
// One short line per paragraph keeps a page far below FRACTION_TOLERANCE of the section.
const fixture = () => Buffer.from(zipSync({
  mimetype: [strToU8('application/epub+zip'), { level: 0 }],
  'META-INF/container.xml': strToU8('<container xmlns="urn:oasis:names:tc:opendocument:xmlns:container" version="1.0"><rootfiles><rootfile full-path="book.opf" media-type="application/oebps-package+xml"/></rootfiles></container>'),
  'book.opf': strToU8('<package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="id"><metadata xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:identifier id="id">urn:uuid:minima-lifecycle</dc:identifier><dc:title>Lifecycle Fixture</dc:title><dc:language>en</dc:language><dc:creator>Test Author</dc:creator><meta property="dcterms:modified">2026-01-01T00:00:00Z</meta></metadata><manifest><item id="nav" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav"/><item id="one" href="one.xhtml" media-type="application/xhtml+xml"/><item id="two" href="two.xhtml" media-type="application/xhtml+xml"/></manifest><spine><itemref idref="one"/><itemref idref="two"/></spine></package>'),
  'nav.xhtml': strToU8('<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops"><head><title>Contents</title></head><body><nav epub:type="toc"><ol><li><a href="one.xhtml">Opening</a></li><li><a href="two.xhtml#l' + MIDDLE_LINE + '">Middle</a></li></ol></nav></body></html>'),
  'one.xhtml': strToU8(xhtml('<h1>Opening</h1><p>Short opening section.</p>')),
  'two.xhtml': strToU8(xhtml('<h1>Long section</h1>' + Array.from({ length: LINES }, (_, i) => '<p id="l' + i + '">Line ' + i + ' of the long section</p>').join(''))),
}));

interface StoredState { id: string; cfi: string | null; wordsPerMinute: number }
/** Reads the browser-preview reading state through a fresh IndexedDB connection. */
async function storedState(page: Page): Promise<StoredState | undefined> {
  return page.evaluate(() => new Promise<StoredState | undefined>((resolve, reject) => {
    const open = indexedDB.open('minima-poc');
    open.onerror = () => reject(open.error);
    open.onsuccess = () => {
      const db = open.result;
      const all = db.transaction('states', 'readonly').objectStore('states').getAll();
      all.onerror = () => reject(all.error);
      all.onsuccess = () => { db.close(); resolve(all.result[0] as StoredState | undefined); };
    };
  }));
}
/** Replaces the stored locator of the only book, as a corrupted earlier session would have left it. */
async function seedLocator(page: Page, cfi: string): Promise<void> {
  // The state row exists once the first relocate of the opened book has been saved.
  await expect.poll(() => storedState(page), { message: 'initial state saved' }).toBeDefined();
  // Seed from the library screen, where no reader session can save over the row.
  await page.reload();
  await expect(page.getByRole('button', { name: /Lifecycle Fixture/ })).toBeVisible();
  await page.evaluate(next => new Promise<void>((resolve, reject) => {
    const open = indexedDB.open('minima-poc');
    open.onerror = () => reject(open.error);
    open.onsuccess = () => {
      const db = open.result;
      const tx = db.transaction('states', 'readwrite');
      const store = tx.objectStore('states');
      const all = store.getAll();
      all.onsuccess = () => { store.put({ ...all.result[0], cfi: next }); };
      tx.oncomplete = () => { db.close(); resolve(); };
      tx.onabort = () => reject(tx.error);
    };
  }), cfi);
}
const sectionOf = (cfi: string | null) => /^epubcfi\((\/6\/\d+)!/.exec(cfi ?? '')?.[1];

async function publicationFrame(page: Page, text: string): Promise<Frame> {
  let found: Frame | undefined;
  await expect.poll(async () => {
    for (const candidate of page.frames()) {
      if (candidate === page.mainFrame()) continue;
      try {
        if (await candidate.getByText(text, { exact: true }).isVisible()) { found = candidate; return true; }
      } catch { /* a paginator frame may have been replaced */ }
    }
    return false;
  }, { message: 'Find publication text: ' + text, timeout: 15000 }).toBe(true);
  if (!found) throw new Error('Publication frame missing');
  return found;
}
/** Fraction of the long section before the first line that is on screen; independent of any relocate event. */
async function visibleFraction(page: Page): Promise<number> {
  const frame = await publicationFrame(page, 'Long section').catch(() => undefined) ?? await publicationFrame(page, 'Line ' + MIDDLE_LINE + ' of the long section').catch(() => undefined);
  if (!frame) throw new Error('Long section frame missing');
  const host = await page.locator('.publication').boundingBox();
  const frameBox = await (await frame.frameElement()).boundingBox();
  if (!host || !frameBox) throw new Error('Layout boxes unavailable');
  const first = await frame.evaluate(({ fx, hx, hw }) => {
    const lines = Array.from(document.querySelectorAll('p'));
    for (let i = 0; i < lines.length; i++) {
      const x = fx + lines[i].getBoundingClientRect().left;
      if (x >= hx - 1 && x < hx + hw) return i;
    }
    return -1;
  }, { fx: frameBox.x, hx: host.x, hw: host.width });
  if (first < 0) throw new Error('No visible line');
  return first / LINES;
}

const status = (page: Page) => page.getByRole('button', { name: /(min left in chapter|End of chapter|Chapter time unavailable)/ });
async function importFixture(page: Page) {
  await page.goto('/');
  await importAndOpen(page, 'lifecycle.epub', fixture());
  await expect(status(page)).toBeVisible({ timeout: 20000 });
}
async function openControls(page: Page) { await page.getByRole('button', { name: 'Reading controls', exact: true }).press('Enter'); }
/** Jumps to the middle of the long section through the table of contents. */
async function goToMiddle(page: Page) {
  await openControls(page);
  await page.getByRole('button', { name: 'Contents', exact: true }).click();
  await page.getByRole('button', { name: 'Middle', exact: true }).click();
  await publicationFrame(page, 'Line ' + MIDDLE_LINE + ' of the long section');
  await expect.poll(async () => sectionOf((await storedState(page))?.cfi ?? null)).toBe('/6/4');
}
async function setTextSize(page: Page, size: number) {
  await openControls(page);
  await page.getByRole('button', { name: 'Appearance', exact: true }).click();
  await openAppearancePage(page, 'text');
  await page.getByLabel('Text size').fill(String(size));
  await page.getByRole('button', { name: 'Close', exact: true }).click();
  await page.keyboard.press('Escape');
}
test.describe('tap zones follow the visible page, not the whole section (UX-012)', () => {
  test('centre toggles controls and the outer edges turn pages, anywhere in a long section', async ({ page }) => {
    await importFixture(page);
    await goToMiddle(page);
    const host = (await page.locator('.publication').boundingBox())!;
    const clickAt = (ratio: number) => page.mouse.click(host.x + host.width * ratio, host.y + host.height / 2);
    const start = (await storedState(page))?.cfi;
    await clickAt(0.9);
    await expect.poll(async () => (await storedState(page))?.cfi, { message: 'right edge turns forward' }).not.toBe(start);
    const forward = await visibleFraction(page);
    await clickAt(0.5);
    await expect(page.getByRole('button', { name: 'Library', exact: true })).toBeVisible();
    expect(await visibleFraction(page)).toBe(forward);
    await clickAt(0.5);
    await expect(page.getByRole('button', { name: 'Library', exact: true })).toHaveCount(0);
    await clickAt(0.1);
    await expect.poll(() => visibleFraction(page), { message: 'left edge turns back' }).toBeLessThan(forward);
  });
});

const nextFrame = (page: Page) => page.evaluate(() => new Promise<void>(r => requestAnimationFrame(() => requestAnimationFrame(() => r()))));

test.describe('reflow keeps the logical position (FR-18, EC-30)', () => {
  test('font size change and viewport resize keep section and fraction within the proposed tolerance', async ({ page }) => {
    await importFixture(page);
    await goToMiddle(page);
    const before = await visibleFraction(page);
    const cfiBefore = (await storedState(page))?.cfi ?? null;
    expect(before).toBeGreaterThan(0.4);
    expect(before).toBeLessThan(0.6);
    await setTextSize(page, 160);
    await expect.poll(async () => Math.abs(await visibleFraction(page) - before), { message: 'fraction after font size change' }).toBeLessThanOrEqual(FRACTION_TOLERANCE);
    await page.setViewportSize({ width: 820, height: 560 });
    await expect.poll(async () => Math.abs(await visibleFraction(page) - before), { message: 'fraction after resize' }).toBeLessThanOrEqual(FRACTION_TOLERANCE);
    await nextFrame(page);
    expect(sectionOf((await storedState(page))?.cfi ?? null)).toBe(sectionOf(cfiBefore));
  });

  test('with a fallback active, reflow leaves the stored locator untouched', async ({ page }) => {
    await importFixture(page);
    await seedLocator(page, UNRESOLVABLE_CFI);
    await page.reload();
    await page.getByRole('button', { name: /Lifecycle Fixture/ }).click();
    await expect(page.getByRole('status').filter({ hasText: FALLBACK_NOTICE })).toHaveCount(1);
    await publicationFrame(page, 'Opening');
    await setTextSize(page, 160);
    await page.setViewportSize({ width: 820, height: 560 });
    await nextFrame(page);
    await nextFrame(page);
    expect((await storedState(page))?.cfi).toBe(UNRESOLVABLE_CFI);
  });
});

test.describe('page lifecycle resets pace sampling (FR-17, EC-29)', () => {
  const hide = (page: Page) => page.evaluate(() => {
    Object.defineProperty(document, 'hidden', { configurable: true, get: () => true });
    document.dispatchEvent(new Event('visibilitychange'));
  });
  const show = (page: Page) => page.evaluate(() => {
    Object.defineProperty(document, 'hidden', { configurable: true, get: () => false });
    document.dispatchEvent(new Event('visibilitychange'));
  });
  const suspensions: [string, (page: Page) => Promise<unknown>][] = [
    ['visibilitychange hidden then visible', async page => { await hide(page); await show(page); }],
    ['window blur', page => page.evaluate(() => { window.dispatchEvent(new Event('blur')); })],
    ['pagehide', page => page.evaluate(() => { window.dispatchEvent(new Event('pagehide')); })],
  ];

  /** One forward page turn with the controls hidden; resolves once the new position is stored. */
  async function turn(page: Page) {
    const before = (await storedState(page))?.cfi;
    await page.keyboard.press('ArrowRight');
    await expect.poll(async () => (await storedState(page))?.cfi, { message: 'relocate stored' }).not.toBe(before);
    return (await storedState(page))!.wordsPerMinute;
  }

  for (const [name, suspend] of suspensions) {
    test(name + ' with 10 minutes elapsed leaves the estimate unchanged', async ({ page }) => {
      await page.clock.install();
      await importFixture(page);
      await goToMiddle(page);
      await setTextSize(page, 100);
      await turn(page);
      // Positive control: two turns 20 s apart are a valid sample and move the estimate.
      await page.clock.fastForward(20_000);
      const sampled = await turn(page);
      expect(sampled).not.toBe(225);
      // The suspension discards the open window: the 10 minute gap is never sampled.
      await suspend(page);
      await page.clock.fastForward(10 * 60 * 1000);
      expect(await turn(page)).toBe(sampled);
      // The first relocate after the reset started a new window, so the next turn samples again.
      await page.clock.fastForward(20_000);
      expect(await turn(page)).not.toBe(sampled);
    });
  }

  test('a suspension shorter than the sampling ceiling is still not sampled', async ({ page }) => {
    await page.clock.install();
    await importFixture(page);
    await goToMiddle(page);
    await setTextSize(page, 100);
    await turn(page);
    await page.clock.fastForward(20_000);
    const sampled = await turn(page);
    await page.evaluate(() => { window.dispatchEvent(new Event('blur')); });
    await page.clock.fastForward(20_000);
    expect(await turn(page)).toBe(sampled);
  });
});

test.describe('offline resume (FR-19, EC-31, NFR-11)', () => {
  /** Blocks every request that is not served by the app origin and logs what was attempted. */
  async function blockExternal(page: Page, baseURL: string | undefined): Promise<string[]> {
    const external: string[] = [];
    const local = (url: string) => /^(blob:|data:|about:)/.test(url) || url.startsWith(String(baseURL));
    page.on('request', request => { if (!local(request.url())) external.push(request.url()); });
    await page.route(url => !local(url.toString()), route => route.abort());
    return external;
  }

  test('import, reload and reopen restores the position with no external request', async ({ page, baseURL }) => {
    const external = await blockExternal(page, baseURL);
    await importFixture(page);
    await goToMiddle(page);
    const before = await visibleFraction(page);
    await page.reload();
    await page.getByRole('button', { name: /Lifecycle Fixture/ }).click();
    await publicationFrame(page, 'Line ' + MIDDLE_LINE + ' of the long section');
    expect(Math.abs(await visibleFraction(page) - before)).toBeLessThanOrEqual(FRACTION_TOLERANCE);
    await expect(page.getByRole('status')).toHaveCount(0);
    await expect(page.getByRole('alert')).toHaveCount(0);
    expect(external).toEqual([]);
  });

  test('an unresolvable position gives the locator notice only', async ({ page, baseURL }) => {
    const external = await blockExternal(page, baseURL);
    await importFixture(page);
    await seedLocator(page, UNRESOLVABLE_CFI);
    await page.reload();
    await page.getByRole('button', { name: /Lifecycle Fixture/ }).click();
    await publicationFrame(page, 'Opening');
    await expect(page.getByRole('status')).toHaveCount(1);
    await expect(page.getByRole('status')).toContainText(FALLBACK_NOTICE);
    await expect(page.getByRole('status')).not.toContainText(/offline|network|connection/i);
    await expect(page.getByRole('alert')).toHaveCount(0);
    expect((await storedState(page))?.cfi).toBe(UNRESOLVABLE_CFI);
    expect(external).toEqual([]);
  });
});
