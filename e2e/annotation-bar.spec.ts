/* SPDX-License-Identifier: MPL-2.0 */
// The Selection bar, its keys, the right-click and the note sheet (spec sp-20261224 section 7.2, "bar,
// keys, right-click" and "Note sheet"). The Remove and Undo flows live in reader-input.spec.ts, the
// merge flows in annotation-merge.spec.ts.
//
// What these specs cannot prove: the native layer is mocked out and the app runs in the browser
// preview (IndexedDB), in Chromium and WebKit. Nothing here shows Rust persistence, the SQLite
// triggers or the sync outbox. "Saved" means a write to the preview's reading-state store, counted
// by a hook on IDBObjectStore.put, which stands in for "no sync operation was staged". The Android
// Back action reaches the app only through the native plugin, so its routing is not exercised here.
import { readFile } from 'node:fs/promises';
import { test, expect, type Page, type Frame, type Locator } from '@playwright/test';
import { zipSync, strToU8 } from 'fflate';
import { annotationStrings } from '../src/lib/strings';
import { awaitCommitted, cardNotes, highlightSelection, pointOn, readNote, rightClickHighlight, selectionBar, selectRange, tapHighlight, trackCommits } from './support/annotation';

const sentence = 'The quiet reader turns another page and finds the story waiting exactly where it was left. ';
const fixture = () => Buffer.from(zipSync({
  mimetype: [strToU8('application/epub+zip'), { level: 0 }],
  'META-INF/container.xml': strToU8('<container xmlns="urn:oasis:names:tc:opendocument:xmlns:container" version="1.0"><rootfiles><rootfile full-path="book.opf" media-type="application/oebps-package+xml"/></rootfiles></container>'),
  'book.opf': strToU8('<package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="id"><metadata xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:identifier id="id">urn:uuid:minima-annotation-bar</dc:identifier><dc:title>Bar Fixture</dc:title><dc:language>en</dc:language></metadata><manifest><item id="one" href="one.xhtml" media-type="application/xhtml+xml"/></manifest><spine><itemref idref="one"/></spine></package>'),
  'one.xhtml': strToU8('<html xmlns="http://www.w3.org/1999/xhtml"><head><title>One</title></head><body>' +
    Array.from({ length: 80 }, (_, i) => '<p>Paragraph ' + (i + 1) + '. ' + sentence.repeat(3) + '</p>').join('') + '</body></html>'),
}));

async function frameOf(page: Page): Promise<Frame> {
  let found: Frame | undefined;
  await expect.poll(async () => {
    for (const frame of page.frames()) {
      if (frame === page.mainFrame()) continue;
      try { if (await frame.locator('p').count()) { found = frame; return true; } } catch { /* replaced */ }
    }
    return false;
  }, { timeout: 15000 }).toBe(true);
  return found!;
}

/** Records the newest reading-state value written to the preview store, and how many writes there were. */
const recordStateWrites = (page: Page) => page.addInitScript(() => {
  const w = window as unknown as { __stateWrites: number; __lastState: unknown };
  w.__stateWrites = 0;
  const put = IDBObjectStore.prototype.put;
  IDBObjectStore.prototype.put = function (this: IDBObjectStore, ...args: Parameters<IDBObjectStore['put']>) {
    if (this.name === 'states') { w.__stateWrites++; w.__lastState = structuredClone(args[0]); }
    return put.apply(this, args);
  };
});
const stateWrites = (page: Page) => page.evaluate(() => (window as unknown as { __stateWrites: number }).__stateWrites);
/** The highlights of the newest saved state, in order. */
const savedHighlights = (page: Page): Promise<{ note: string; text: string }[]> => page.evaluate(() => {
  const find = (value: unknown): { note: string; text: string }[] | undefined => {
    if (!value || typeof value !== 'object') return undefined;
    const record = value as Record<string, unknown>;
    if (Array.isArray(record.highlights)) return record.highlights as { note: string; text: string }[];
    for (const inner of Object.values(record)) { const hit = find(inner); if (hit) return hit; }
    return undefined;
  };
  return find((window as unknown as { __lastState: unknown }).__lastState) ?? [];
});
const savedNotes = async (page: Page) => (await savedHighlights(page)).map(h => h.note);

async function open(page: Page) {
  await recordStateWrites(page);
  await trackCommits(page);
  await page.goto('/');
  await page.locator('input[type=file]').setInputFiles({ name: 'bar.epub', mimeType: 'application/epub+zip', buffer: fixture() });
  await frameOf(page);
  await expect(page.getByRole('button', { name: /min left in chapter/ })).toBeVisible();
  await page.evaluate(() => document.fonts.ready);
}

/** How far the section is scrolled: the frame's left edge against the page host. A turn changes it. */
async function pageOffset(page: Page): Promise<number> {
  const frame = await frameOf(page);
  const host = (await page.locator('.publication').boundingBox())!;
  return (await (await frame.frameElement()).boundingBox())!.x - host.x;
}

/** The rectangle a run of characters occupies in page coordinates. */
async function textBox(frame: Frame, start: number, end: number, paragraph = 0) {
  const inside = await frame.evaluate(({ start, end, paragraph }) => {
    const range = document.createRange();
    const text = document.querySelectorAll('p')[paragraph]!.firstChild!;
    range.setStart(text, start); range.setEnd(text, end);
    const r = range.getBoundingClientRect();
    return { x: r.left, y: r.top, width: r.width, height: r.height };
  }, { start, end, paragraph });
  const frameBox = (await (await frame.frameElement()).boundingBox())!;
  return { ...inside, x: frameBox.x + inside.x, y: frameBox.y + inside.y };
}

const sheet = (page: Page) => page.getByRole('dialog', { name: 'Note' });
const noteField = (page: Page) => page.getByRole('textbox', { name: 'Note', exact: true });
const done = (page: Page) => sheet(page).getByRole('button', { name: 'Done', exact: true });
const barButton = (page: Page, name: string) => selectionBar(page).getByRole('button', { name, exact: true });
const FIRST = { paragraph: 0, start: 0, end: 30 };

async function addNote(page: Page) {
  await selectRange(await frameOf(page), FIRST);
  await barButton(page, 'Add note').click();
  await expect(sheet(page)).toBeVisible();
}
/** Two frames are enough for the paint and the layout that follow an action to have settled. */
const settled = (page: Page) => page.evaluate(() => new Promise<void>(r => requestAnimationFrame(() => requestAnimationFrame(() => r()))));

/** Records, for every contextmenu event of the book, whether the app prevented the default. */
const recordContextMenus = (frame: Frame) => frame.evaluate(() => {
  const w = window as unknown as { __ctx: boolean[] };
  w.__ctx = [];
  // Registered after the app's own listener, so it sees the event once the app has acted on it.
  document.addEventListener('contextmenu', e => w.__ctx.push(e.defaultPrevented));
});
const contextMenus = (frame: Frame) => frame.evaluate(() => (window as unknown as { __ctx: boolean[] }).__ctx);

// ---------------------------------------------------------------------------------------------
// The bar, on a desktop pointer.
// ---------------------------------------------------------------------------------------------
test.describe('selection bar, desktop', () => {
  test.use({ viewport: { width: 1280, height: 800 } });

  test('a selection shows the Annotation toolbar with Highlight, Add note and Export quote and nothing else', async ({ page }) => {
    await open(page);
    await selectRange(await frameOf(page), FIRST);
    const names = await selectionBar(page).getByRole('button').evaluateAll(buttons => buttons.map(b => b.getAttribute('aria-label')));
    expect(names).toEqual([annotationStrings.highlight, annotationStrings.addNote, annotationStrings.exportQuote]);
  });

  test('the floating button is gone: no button name continues "Highlight", and the bar has no Remove', async ({ page }) => {
    await open(page);
    await selectRange(await frameOf(page), FIRST);
    await expect(selectionBar(page)).toBeVisible();
    // The bar's own names are pinned by the test above; here no button of the page may be a longer "Highlight ..." name.
    await expect(page.getByRole('button', { name: /^Highlight\s|Remove/ })).toHaveCount(0);
  });

  test('a collapsed caret takes the bar away', async ({ page }) => {
    await open(page);
    const frame = await frameOf(page);
    await selectRange(frame, FIRST);
    await expect(selectionBar(page)).toBeVisible();
    await selectRange(frame, { paragraph: 0, start: 5, end: 5 });
    await expect(selectionBar(page)).toHaveCount(0);
  });

  test('a whitespace-only selection takes the bar away', async ({ page }) => {
    await open(page);
    const frame = await frameOf(page);
    await selectRange(frame, FIRST);
    await expect(selectionBar(page)).toBeVisible();
    // "Paragraph 1." has a single space at index 9.
    await selectRange(frame, { paragraph: 0, start: 9, end: 10 });
    await expect(selectionBar(page)).toHaveCount(0);
  });

  test('a right-click on a highlight opens the bar and the app prevents the browser menu', async ({ page }) => {
    await open(page);
    const frame = await frameOf(page);
    await selectRange(frame, FIRST);
    await highlightSelection(page);
    await settled(page);
    await recordContextMenus(frame);
    await rightClickHighlight(page, frame, FIRST);
    await expect(barButton(page, 'Remove')).toBeVisible();
    expect(await contextMenus(frame)).toEqual([true]);
  });

  test('a right-click on plain text keeps the browser menu and opens no highlight bar', async ({ page }) => {
    await open(page);
    const frame = await frameOf(page);
    await selectRange(frame, FIRST);
    await highlightSelection(page);
    await recordContextMenus(frame);
    await rightClickHighlight(page, frame, { paragraph: 3, start: 0, end: 30 });
    await settled(page);
    expect(await contextMenus(frame)).toEqual([false]);
    await expect(barButton(page, 'Remove')).toHaveCount(0);
  });

  test('the bar sits above a selection on a fine pointer, clear of its rectangle', async ({ page }) => {
    await open(page);
    const frame = await frameOf(page);
    // The fourth paragraph is far enough from the top edge for the bar to fit above it.
    await selectRange(frame, { paragraph: 3, start: 0, end: 30 });
    const bar = (await selectionBar(page).boundingBox())!;
    const text = await textBox(frame, 0, 30, 3);
    expect(bar.y + bar.height).toBeLessThanOrEqual(text.y);
  });

  test('a selection on the first line puts the bar on the side that fits, clear of the text', async ({ page }) => {
    await open(page);
    const frame = await frameOf(page);
    await selectRange(frame, FIRST);
    const bar = (await selectionBar(page).boundingBox())!;
    const text = await textBox(frame, 0, 30);
    // The book's own margin decides whether the first line leaves room above; the flip rule itself is in selection-bar-placement.test.ts.
    const above = bar.y + bar.height <= text.y;
    const below = bar.y >= text.y + text.height;
    expect(above || below).toBe(true);
    expect(bar.y).toBeGreaterThanOrEqual(0);
  });

  test('every bar button is at least 48 by 48 and neighbours are 8 px apart', async ({ page }) => {
    await open(page);
    await selectRange(await frameOf(page), FIRST);
    const first = (await barButton(page, 'Highlight').boundingBox())!;
    const second = (await barButton(page, 'Add note').boundingBox())!;
    expect([first.width >= 48, first.height >= 48, second.width >= 48, second.height >= 48]).toEqual([true, true, true, true]);
    expect(Math.round(second.x - (first.x + first.width))).toBe(8);
  });

  test('on a fine pointer each button has a tooltip with its name', async ({ page }) => {
    await open(page);
    await selectRange(await frameOf(page), FIRST);
    await expect(barButton(page, 'Highlight')).toHaveAttribute('title', annotationStrings.highlight);
    await expect(barButton(page, 'Add note')).toHaveAttribute('title', annotationStrings.addNote);
  });

  test('Tab moves through the buttons in visual order and the focused one shows a 2 px ring of at least 3:1', async ({ page }) => {
    await open(page);
    await selectRange(await frameOf(page), FIRST);
    await barButton(page, 'Highlight').focus();
    await page.keyboard.press('Tab');
    await expect(barButton(page, 'Add note')).toBeFocused();
    const ring = await barButton(page, 'Add note').evaluate(button => {
      const luminance = (css: string) => {
        const [r, g, b] = (css.match(/[\d.]+/g) ?? []).slice(0, 3).map(Number).map(v => { const c = v / 255; return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4; });
        return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!;
      };
      const style = getComputedStyle(button);
      const surface = getComputedStyle(button.closest('[role=toolbar]')!).backgroundColor;
      const [hi, lo] = [luminance(style.outlineColor), luminance(surface)].sort((a, b) => b - a);
      return { width: style.outlineWidth, style: style.outlineStyle, ratio: (hi! + 0.05) / (lo! + 0.05) };
    });
    expect([ring.width, ring.style]).toEqual(['2px', 'solid']);
    expect(ring.ratio).toBeGreaterThanOrEqual(3);
  });

  test('pressing a bar button keeps the text selection', async ({ page }) => {
    await open(page);
    const frame = await frameOf(page);
    await selectRange(frame, FIRST);
    const box = (await barButton(page, 'Add note').boundingBox())!;
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await page.mouse.down();
    const kept = await frame.evaluate(() => document.getSelection()!.toString().length);
    await page.mouse.move(box.x + box.width / 2, box.y + box.height + 200); // released elsewhere: no click
    await page.mouse.up();
    expect(kept).toBeGreaterThan(0);
  });

  test('Highlight makes one highlight, clears the bar, returns focus to the reader and shows no toast', async ({ page }) => {
    await open(page);
    await selectRange(await frameOf(page), FIRST);
    await barButton(page, 'Highlight').click();
    await expect(selectionBar(page)).toHaveCount(0);
    await expect(page.locator('section.reader')).toBeFocused();
    await expect(page.locator('.annotation-toast')).toHaveCount(0);
    await expect.poll(async () => (await savedHighlights(page)).length).toBe(1);
  });

  test('a highlight survives a reload', async ({ page }) => {
    await open(page);
    await selectRange(await frameOf(page), FIRST);
    await highlightSelection(page);
    await expect.poll(async () => (await savedHighlights(page)).length).toBe(1);
    await awaitCommitted(page); // the write is issued before it commits, and a reload in between drops it
    await page.reload();
    await page.getByRole('button', { name: /Bar Fixture/ }).first().click();
    const frame = await frameOf(page);
    await tapHighlight(page, frame, FIRST);
    await expect(barButton(page, 'Remove')).toBeVisible();
  });

  test('H highlights the selection, in lower and upper case', async ({ page }) => {
    await open(page);
    const frame = await frameOf(page);
    await selectRange(frame, FIRST);
    await page.keyboard.press('h');
    await expect(selectionBar(page)).toHaveCount(0);
    await selectRange(frame, { paragraph: 2, start: 0, end: 30 });
    await page.keyboard.press('Shift+H');
    await expect(selectionBar(page)).toHaveCount(0);
    await expect.poll(async () => (await savedHighlights(page)).length).toBe(2);
  });

  test('N highlights and opens the note sheet', async ({ page }) => {
    await open(page);
    await selectRange(await frameOf(page), FIRST);
    await page.keyboard.press('N');
    await expect(sheet(page)).toBeVisible();
    await expect.poll(async () => (await savedHighlights(page)).length).toBe(1);
  });

  test('Escape closes the bar, drops the selection and creates nothing', async ({ page }) => {
    await open(page);
    const frame = await frameOf(page);
    await selectRange(frame, FIRST);
    await page.keyboard.press('Escape');
    await expect(selectionBar(page)).toHaveCount(0);
    expect(await frame.evaluate(() => document.getSelection()!.toString())).toBe('');
    expect(await savedHighlights(page)).toEqual([]);
  });

  for (const [label, press] of [
    ['Ctrl+H', (page: Page) => page.keyboard.press('Control+h')],
    ['Meta+H', (page: Page) => page.keyboard.press('Meta+h')],
    ['Alt+N', (page: Page) => page.keyboard.press('Alt+n')],
    ['a composing key', (page: Page) => page.locator('section.reader').dispatchEvent('keydown', { key: 'h', isComposing: true })],
    ['a held key', (page: Page) => page.locator('section.reader').dispatchEvent('keydown', { key: 'n', repeat: true })],
  ] as const) {
    test(label + ' does nothing', async ({ page }) => {
      await open(page);
      await selectRange(await frameOf(page), FIRST);
      await expect(selectionBar(page)).toBeVisible();
      await press(page);
      await settled(page);
      await expect(selectionBar(page)).toBeVisible();
      await expect(sheet(page)).toHaveCount(0);
      expect(await savedHighlights(page)).toEqual([]);
    });
  }

  test('H and N with no bar do nothing', async ({ page }) => {
    await open(page);
    await page.keyboard.press('h');
    await page.keyboard.press('n');
    await settled(page);
    await expect(sheet(page)).toHaveCount(0);
    expect(await savedHighlights(page)).toEqual([]);
  });

  test('typing h, n and e in the note field enters the letters and acts on nothing', async ({ page }) => {
    await open(page);
    await addNote(page);
    await page.keyboard.type('hne');
    expect(await readNote(page)).toBe('hne');
    await expect(sheet(page)).toBeVisible();
    expect((await savedHighlights(page)).length).toBe(1);
  });

  test('with the note sheet open Escape closes the sheet and the bar stays closed', async ({ page }) => {
    await open(page);
    await addNote(page);
    await page.keyboard.press('Escape');
    await expect(sheet(page)).toHaveCount(0);
    await expect(selectionBar(page)).toHaveCount(0);
  });

  test('with only the bar open Escape closes it and a second Escape opens no bar, sheet or map', async ({ page }) => {
    await open(page);
    await selectRange(await frameOf(page), FIRST);
    await page.keyboard.press('Escape');
    await expect(selectionBar(page)).toHaveCount(0);
    await page.keyboard.press('Escape');
    await settled(page);
    await expect(page.locator('dialog[open], [role=toolbar][aria-label="Annotation"], aside.book-map')).toHaveCount(0);
  });

  test('E highlights a selection, or merges it, and exports the passage; on a highlight it exports that one', async ({ page }) => {
    await open(page);
    const frame = await frameOf(page);
    const quote = async () => {
      const download = page.waitForEvent('download');
      await page.keyboard.press('e');
      const content = await readFile(await (await download).path(), 'utf8');
      await expect(selectionBar(page)).toHaveCount(0);
      return { id: /minima_highlight: "(.+)"/.exec(content)![1], text: content.split('---\n\n')[1].split('\n')[0] };
    };
    const text = await frame.evaluate(() => document.querySelector('p')!.textContent!);
    await selectRange(frame, FIRST);
    const first = await quote();
    expect(first.text).toBe(text.slice(0, 30).trim());
    await page.getByRole('button', { name: 'Dismiss', exact: true }).click();
    await selectRange(frame, { paragraph: 0, start: 20, end: 40 });
    const merged = await quote();
    expect(merged).toEqual({ id: first.id, text: text.slice(0, 40).trim() });
    await expect(page.getByText(annotationStrings.highlightsMerged)).toHaveCount(0);
    await page.getByRole('button', { name: 'Dismiss', exact: true }).click();
    await tapHighlight(page, frame, FIRST);
    expect(await quote()).toEqual(merged);
  });

  test('a drag selection released in the page-turn zone leaves the page where it was', async ({ page }) => {
    await open(page);
    const frame = await frameOf(page);
    const start = await pointOn(frame, { paragraph: 0, start: 0, end: 1 });
    const before = await pageOffset(page);
    await page.mouse.move(start.x, start.y);
    await page.mouse.down();
    await page.mouse.move(1280 * 0.97, start.y, { steps: 8 });
    await page.mouse.up();
    await expect(selectionBar(page)).toBeVisible();
    expect(await pageOffset(page)).toBe(before);
  });

  test('a cancelled selection leaves the page where it was', async ({ page }) => {
    await open(page);
    const before = await pageOffset(page);
    await selectRange(await frameOf(page), FIRST);
    await page.keyboard.press('Escape');
    await settled(page);
    expect(await pageOffset(page)).toBe(before);
  });

  test('a swipe that starts on a bar button does not turn the page', async ({ page }) => {
    await open(page);
    await selectRange(await frameOf(page), FIRST);
    const before = await pageOffset(page);
    const box = (await barButton(page, 'Highlight').boundingBox())!;
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await page.mouse.down();
    await page.mouse.move(1280 * 0.9, box.y + box.height / 2, { steps: 8 });
    await page.mouse.up();
    await settled(page);
    expect(await pageOffset(page)).toBe(before);
  });

  test('the bar stays inside a 1280 by 800 viewport', async ({ page }) => {
    await open(page);
    await selectRange(await frameOf(page), FIRST);
    const bar = (await selectionBar(page).boundingBox())!;
    expect([bar.x >= 0, bar.y >= 0, bar.x + bar.width <= 1280, bar.y + bar.height <= 800]).toEqual([true, true, true, true]);
  });

  test('the bar shows within 100 ms of the selection change at the 95th percentile', async ({ page, browserName }) => {
    test.skip(browserName !== 'chromium', 'NFR-01 is measured on Chromium only.');
    await open(page);
    const frame = await frameOf(page);
    // The page stamps the moment a visible toolbar appears, on a clock shared with the frame (epoch-based).
    await page.evaluate(() => {
      const w = window as unknown as { __barAt: number | null };
      w.__barAt = null;
      new MutationObserver(() => {
        const bar = document.querySelector<HTMLElement>('[role=toolbar][aria-label="Annotation"]');
        if (bar && w.__barAt === null && getComputedStyle(bar).visibility === 'visible') w.__barAt = performance.timeOrigin + performance.now();
      }).observe(document.body, { subtree: true, childList: true, attributes: true });
    });
    const samples: number[] = [];
    for (let i = 0; i < 20; i++) {
      await page.evaluate(() => { (window as unknown as { __barAt: number | null }).__barAt = null; });
      const start = await frame.evaluate((paragraph) => {
        const range = document.createRange();
        const text = document.querySelectorAll('p')[paragraph]!.firstChild!;
        range.setStart(text, 0); range.setEnd(text, 30);
        const selection = document.getSelection()!;
        selection.removeAllRanges(); selection.addRange(range);
        const at = performance.timeOrigin + performance.now();
        document.dispatchEvent(new Event('selectionchange'));
        return at;
      }, 2 + (i % 5));
      await expect.poll(() => page.evaluate(() => (window as unknown as { __barAt: number | null }).__barAt)).not.toBeNull();
      const shown = await page.evaluate(() => (window as unknown as { __barAt: number }).__barAt);
      samples.push(shown - start);
      await page.keyboard.press('Escape');
      await expect(selectionBar(page)).toHaveCount(0);
    }
    samples.sort((a, b) => a - b);
    expect(samples[Math.ceil(samples.length * 0.95) - 1]).toBeLessThanOrEqual(100);
  });
});

// ---------------------------------------------------------------------------------------------
// The bar and the Undo toast at 390 x 844: the toast is fixed over the top of the page, so a bar placed
// there would sit under it. The bar treats the toast's bottom edge as the top of its usable area (bible §6.4).
// ---------------------------------------------------------------------------------------------
/** Removes a highlight to raise the toast, then selects text on the first line of the page. */
async function selectNearTopUnderToast(page: Page) {
  await open(page);
  const frame = await frameOf(page);
  await selectRange(frame, { paragraph: 3, start: 0, end: 30 });
  await highlightSelection(page);
  await tapHighlight(page, frame, { paragraph: 3, start: 0, end: 30 });
  await barButton(page, 'Remove').click();
  const toast = page.locator('.annotation-toast');
  await expect(toast).toBeVisible();
  await selectRange(frame, FIRST);
  await expect(selectionBar(page)).toBeVisible();
  return toast;
}

async function expectBarClearOfToast(page: Page, toast: Locator) {
  const bar = (await selectionBar(page).boundingBox())!;
  const covered = (await toast.boundingBox())!;
  expect(bar.y, 'the bar starts below the toast').toBeGreaterThanOrEqual(covered.y + covered.height);
  for (const name of ['Highlight', 'Add note']) await barButton(page, name).click({ trial: true }); // trial: waits for a hit target that is not intercepted
}

test.describe('selection bar under the toast, fine pointer', () => {
  test.use({ viewport: { width: 390, height: 844 } });

  test('a selection near the top keeps the bar clear of the toast and its buttons clickable', async ({ page }) => {
    await expectBarClearOfToast(page, await selectNearTopUnderToast(page));
  });
});

test.describe('selection bar under the toast, touch', () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true });

  test('a selection near the top keeps the bar clear of the toast and its buttons clickable', async ({ page }) => {
    await expectBarClearOfToast(page, await selectNearTopUnderToast(page));
  });
});

// ---------------------------------------------------------------------------------------------
// The bar, on a coarse touch pointer (390 x 844).
// ---------------------------------------------------------------------------------------------
// Most taps below use the click path of a touch context (mouse.click with hasTouch). The tests on a
// finger's tap use page.touchscreen.tap: only a real touch makes the paginator snap to the page.
test.describe('selection bar, touch', () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });

  test('the bar sits below a selection on a coarse pointer, clear of its rectangle', async ({ page }) => {
    await open(page);
    const frame = await frameOf(page);
    await selectRange(frame, { paragraph: 3, start: 0, end: 30 });
    const bar = (await selectionBar(page).boundingBox())!;
    const text = await textBox(frame, 0, 30, 3);
    expect(bar.y).toBeGreaterThanOrEqual(text.y + text.height);
  });

  test('a selection on the lowest line of the page keeps the bar clear of it and on screen', async ({ page }) => {
    await open(page);
    const frame = await frameOf(page);
    const frameBox = (await (await frame.frameElement()).boundingBox())!;
    // The lowest line that is fully on the visible page: scan the characters of the first paragraphs.
    const lowest = await frame.evaluate(({ left, height }) => {
      let best: { paragraph: number; start: number; bottom: number } | null = null;
      document.querySelectorAll('p').forEach((p, paragraph) => {
        const text = p.firstChild!;
        const range = document.createRange();
        for (let i = 0; i + 12 < text.textContent!.length; i += 12) {
          range.setStart(text, i); range.setEnd(text, i + 12);
          const r = range.getBoundingClientRect();
          const onPage = r.left + left >= 0 && r.right + left <= window.innerWidth && r.bottom <= height - 4;
          if (onPage && (!best || r.bottom > best.bottom)) best = { paragraph, start: i, bottom: r.bottom };
        }
      });
      return best;
    }, { left: frameBox.x, height: 844 });
    expect(lowest).not.toBeNull();
    await selectRange(frame, { paragraph: lowest!.paragraph, start: lowest!.start, end: lowest!.start + 12 });
    const bar = (await selectionBar(page).boundingBox())!;
    const text = await textBox(frame, lowest!.start, lowest!.start + 12, lowest!.paragraph);
    // The page always leaves its footer room below the last line, so the bar fits there; the bottom-edge
    // flip is covered by selection-bar-placement.test.ts.
    const clear = bar.y >= text.y + text.height || bar.y + bar.height <= text.y;
    expect(clear).toBe(true);
    expect(bar.y + bar.height).toBeLessThanOrEqual(844);
  });

  test('the bar stays inside a 390 by 844 viewport', async ({ page }) => {
    await open(page);
    await selectRange(await frameOf(page), FIRST);
    const bar = (await selectionBar(page).boundingBox())!;
    expect([bar.x >= 0, bar.y >= 0, bar.x + bar.width <= 390, bar.y + bar.height <= 844]).toEqual([true, true, true, true]);
  });

  test('on touch the buttons have no tooltip and still keep 48 by 48 targets', async ({ page }) => {
    await open(page);
    await selectRange(await frameOf(page), FIRST);
    await expect(barButton(page, 'Highlight')).not.toHaveAttribute('title', /.*/);
    const box = (await barButton(page, 'Highlight').boundingBox())!;
    expect([box.width >= 48, box.height >= 48]).toEqual([true, true]);
  });

  test('a tap on a highlight with a note offers Edit note and Remove and leaves the page and the map alone', async ({ page }) => {
    await open(page);
    const frame = await frameOf(page);
    await addNote(page);
    await noteField(page).fill('kept');
    await done(page).click();
    const before = await pageOffset(page);
    await tapHighlight(page, frame, FIRST);
    await expect(barButton(page, 'Edit note')).toBeVisible();
    await expect(barButton(page, 'Remove')).toBeVisible();
    await expect(page.locator('aside.book-map')).toHaveCount(0);
    expect(await pageOffset(page)).toBe(before);
  });

  test('a tap on a highlight without a note offers Add note and Remove', async ({ page }) => {
    await open(page);
    const frame = await frameOf(page);
    await selectRange(frame, FIRST);
    await highlightSelection(page);
    await settled(page); // the cleared selection reports itself once more, asynchronously
    await tapHighlight(page, frame, FIRST);
    await expect(barButton(page, 'Add note')).toBeVisible();
    await expect(barButton(page, 'Remove')).toBeVisible();
  });

  test('the bar a finger opens on a highlight stays open', async ({ page }) => {
    await open(page);
    const frame = await frameOf(page);
    await selectRange(frame, FIRST);
    await highlightSelection(page);
    await settled(page);
    const { x, y } = await pointOn(frame, FIRST);
    await page.touchscreen.tap(x, y);
    await expect(barButton(page, 'Add note')).toBeVisible();
    await page.waitForTimeout(400); // longer than the paginator's snap, which used to close the bar
    await expect(barButton(page, 'Add note')).toBeVisible();
  });

  test('a tap between two lines of a highlight opens its bar', async ({ page }) => {
    await open(page);
    const frame = await frameOf(page);
    await selectRange(frame, { paragraph: 0, start: 0, end: 200 });
    await highlightSelection(page);
    await settled(page);
    const first = await textBox(frame, 0, 5);
    const pitch = await frame.evaluate(() => parseFloat(getComputedStyle(document.querySelector('p')!).lineHeight));
    // Halfway between the bottom of the first line and the top of the second.
    await page.touchscreen.tap(first.x + 60, first.y + (first.height + pitch) / 2);
    await expect(barButton(page, 'Add note')).toBeVisible();
  });

  test('a tap beside the highlight still turns the page', async ({ page }) => {
    await open(page);
    const frame = await frameOf(page);
    await selectRange(frame, FIRST);
    await highlightSelection(page);
    const before = await pageOffset(page);
    await page.touchscreen.tap(390 * 0.95, 500);
    await expect.poll(() => pageOffset(page)).not.toBe(before);
  });

  test('a tap on the spot of a highlight that was just removed opens nothing', async ({ page }) => {
    await open(page);
    const frame = await frameOf(page);
    await selectRange(frame, FIRST);
    await highlightSelection(page);
    await settled(page);
    const spot = await pointOn(frame, FIRST);
    await tapHighlight(page, frame, FIRST);
    await barButton(page, 'Remove').click();
    await expect(selectionBar(page)).toHaveCount(0);
    await page.mouse.click(spot.x, spot.y);
    await settled(page);
    await expect(selectionBar(page)).toHaveCount(0);
  });

  test('a swipe that starts on a bar button does not turn the page', async ({ page }) => {
    await open(page);
    await selectRange(await frameOf(page), FIRST);
    const before = await pageOffset(page);
    const box = (await barButton(page, 'Highlight').boundingBox())!;
    const y = box.y + box.height / 2;
    await page.touchscreen.tap(box.x + box.width / 2, y); // a tap here highlights; the swipe below starts on the next bar
    await selectRange(await frameOf(page), { paragraph: 2, start: 0, end: 30 });
    const next = (await barButton(page, 'Highlight').boundingBox())!;
    await page.mouse.move(next.x + next.width / 2, next.y + next.height / 2);
    await page.mouse.down();
    await page.mouse.move(390 * 0.9, next.y + next.height / 2, { steps: 6 });
    await page.mouse.up();
    await settled(page);
    expect(await pageOffset(page)).toBe(before);
  });

  test('Add note opens a compact bottom sheet with a strip of the page above it', async ({ page }) => {
    await open(page);
    await addNote(page);
    const box = (await sheet(page).boundingBox())!;
    expect(box.width).toBeGreaterThanOrEqual(389);
    expect(box.y).toBeGreaterThan(0);
    expect(Math.round(box.y + box.height)).toBe(844);
  });

  test('a tap on the backdrop saves the typed text and closes the sheet', async ({ page }) => {
    await open(page);
    await addNote(page);
    await noteField(page).fill('backdrop');
    await page.mouse.click(100, 20);
    await expect(sheet(page)).toHaveCount(0);
    await expect.poll(() => savedNotes(page)).toEqual(['backdrop']);
  });

  test('a tap on the page in a page-turn zone closes the sheet and does not turn the page', async ({ page }) => {
    await open(page);
    await addNote(page);
    await noteField(page).fill('zone');
    const before = await pageOffset(page);
    await page.mouse.click(390 * 0.95, 20);
    await expect(sheet(page)).toHaveCount(0);
    await expect.poll(() => savedNotes(page)).toEqual(['zone']);
    expect(await pageOffset(page)).toBe(before);
  });
});

// ---------------------------------------------------------------------------------------------
// The note sheet.
// ---------------------------------------------------------------------------------------------
test.describe('note sheet', () => {
  test.use({ viewport: { width: 1280, height: 800 } });

  test('Add note creates the highlight and opens a labelled, focused field with Done', async ({ page }) => {
    await open(page);
    await addNote(page);
    await expect(noteField(page)).toBeFocused();
    await expect(done(page)).toBeVisible();
    await expect.poll(() => savedNotes(page)).toEqual(['']);
  });

  test('on desktop it is a card under the passage, aligned with its start', async ({ page }) => {
    await open(page);
    const passage = await textBox(await frameOf(page), FIRST.start, FIRST.end);
    await addNote(page);
    const box = (await sheet(page).boundingBox())!;
    expect(Math.abs(box.y - (passage.y + passage.height) - 8)).toBeLessThanOrEqual(1);
    expect(Math.abs(box.x - passage.x)).toBeLessThanOrEqual(1);
    expect(box.width).toBe(384);
    expect(box.y + box.height).toBeLessThan(800);
  });

  test('on the book map the highlight actions and then the note hang under the highlight', async ({ page }) => {
    await open(page);
    await addNote(page);
    await done(page).click();
    await page.locator('button.reveal').nth(1).press('Enter');
    await page.locator('[data-tab="highlights"]').click();
    const card = page.locator('.book-map .quote');
    await card.click({ button: 'right' });
    const quote = (await card.boundingBox())!;
    const hangsUnderQuote = async (dialog: Locator) => {
      const box = (await dialog.boundingBox())!;
      expect(Math.round(box.y - quote.y - quote.height)).toBe(8);
      expect(Math.round(box.x)).toBe(Math.round(quote.x));
    };
    const actions = page.getByRole('dialog', { name: 'Highlight' });
    await expect(actions).toBeVisible();
    await hangsUnderQuote(actions);
    await actions.getByRole('button', { name: 'Add note' }).click();
    await expect(noteField(page)).toBeFocused();
    await hangsUnderQuote(sheet(page));
  });

  test('it follows the passage when the window is resized', async ({ page }) => {
    await open(page);
    await addNote(page);
    await page.setViewportSize({ width: 800, height: 800 });
    const frame = await frameOf(page);
    await expect.poll(async () => {
      const passage = await textBox(frame, FIRST.start, FIRST.end);
      const box = (await sheet(page).boundingBox())!;
      return Math.max(Math.abs(box.y - (passage.y + passage.height) - 8), Math.abs(box.x - passage.x));
    }).toBeLessThanOrEqual(1);
  });

  test('at the foot of the page it goes over the passage instead of covering it', async ({ page }) => {
    await open(page);
    const frame = await frameOf(page);
    const paragraph = await frame.evaluate(() => {
      const shown = Array.from(document.querySelectorAll('p'), p => {
        const range = document.createRange();
        range.setStart(p.firstChild!, 0); range.setEnd(p.firstChild!, 10);
        return range.getBoundingClientRect();
      });
      const first = shown[0]!;
      const column = shown.filter(rect => Math.abs(rect.left - first.left) < 5);
      return column.length - 1;
    });
    const passage = await textBox(frame, 0, 10, paragraph);
    expect(passage.y).toBeGreaterThan(560);
    await selectRange(frame, { paragraph, start: 0, end: 10 });
    await barButton(page, 'Add note').click();
    await expect(sheet(page)).toBeVisible();
    const box = (await sheet(page).boundingBox())!;
    expect(Math.abs(passage.y - (box.y + box.height) - 8)).toBeLessThanOrEqual(1);
  });

  test('the dialog has a title and the page behind it is inert', async ({ page }) => {
    await open(page);
    await addNote(page);
    await expect(sheet(page)).toHaveAccessibleName(annotationStrings.noteTitle);
    await expect(page.locator('main')).toHaveJSProperty('inert', false);
    expect(await page.evaluate(() => document.querySelector('dialog[open]')!.matches(':modal'))).toBe(true); // the rest of the page is inert while it is open
  });

  test('Edit note opens with the stored note and Done with no change saves nothing', async ({ page }) => {
    await open(page);
    const frame = await frameOf(page);
    await addNote(page);
    await noteField(page).fill('stored');
    await done(page).click();
    await expect.poll(() => savedNotes(page)).toEqual(['stored']);
    await tapHighlight(page, frame, FIRST);
    await barButton(page, 'Edit note').click();
    expect(await readNote(page)).toBe('stored');
    const before = await stateWrites(page);
    await done(page).click();
    await expect(sheet(page)).toHaveCount(0);
    expect(await stateWrites(page)).toBe(before);
  });

  test('typing is saved 500 ms later without pressing Done', async ({ page }) => {
    await page.clock.install();
    await open(page);
    await addNote(page);
    await noteField(page).pressSequentially('abc');
    await page.clock.runFor(600);
    await expect.poll(() => savedNotes(page)).toEqual(['abc']);
    await expect(sheet(page)).toBeVisible();
  });

  test('ten characters over one second cost at most two trailing saves and one on close, and the full text is stored', async ({ page }) => {
    await page.clock.install();
    await open(page);
    await addNote(page);
    // install() leaves time flowing, so on a loaded machine the typing would take more than the one second
    // the title promises; pausing makes runFor the only thing that moves the trailing-save timer.
    await page.clock.pauseAt(await page.evaluate(() => Date.now() + 1000));
    const before = await stateWrites(page);
    for (const char of 'abcdefghij') {
      await page.keyboard.type(char);
      await page.clock.runFor(100);
    }
    await done(page).click();
    await expect(sheet(page)).toHaveCount(0);
    await expect.poll(() => savedNotes(page)).toEqual(['abcdefghij']);
    expect((await stateWrites(page)) - before).toBeLessThanOrEqual(3);
  });

  test('closing within 100 ms of the first keystroke still saves the text', async ({ page }) => {
    await page.clock.install();
    await open(page);
    await addNote(page);
    await page.keyboard.type('q');
    await page.clock.runFor(50);
    await done(page).click();
    await expect.poll(() => savedNotes(page)).toEqual(['q']);
  });

  test('Done saves the typed text and closes the sheet', async ({ page }) => {
    await open(page);
    await addNote(page);
    await noteField(page).fill('by done');
    await done(page).click();
    await expect(sheet(page)).toHaveCount(0);
    await expect.poll(() => savedNotes(page)).toEqual(['by done']);
  });

  test('Escape saves the typed text and closes the sheet', async ({ page }) => {
    await open(page);
    await addNote(page);
    await noteField(page).fill('by escape');
    await page.keyboard.press('Escape');
    await expect(sheet(page)).toHaveCount(0);
    await expect.poll(() => savedNotes(page)).toEqual(['by escape']);
  });

  test('a whitespace-only note is stored as empty and the highlight stays', async ({ page }) => {
    await open(page);
    const frame = await frameOf(page);
    await addNote(page);
    await noteField(page).fill(' \n  \n');
    await done(page).click();
    await expect.poll(() => savedNotes(page)).toEqual(['']);
    await tapHighlight(page, frame, FIRST);
    await expect(barButton(page, 'Add note')).toBeVisible();
  });

  test('Add note opened and closed untouched leaves a plain highlight', async ({ page }) => {
    await open(page);
    await addNote(page);
    await done(page).click();
    await expect(sheet(page)).toHaveCount(0);
    expect(await savedHighlights(page)).toHaveLength(1);
    expect(await savedNotes(page)).toEqual(['']);
  });

  test('the field limits a note to 200000 characters and a 200001-character paste stores 200000', async ({ page }) => {
    await open(page);
    await addNote(page);
    await expect(noteField(page)).toHaveAttribute('maxlength', '200000');
    await page.keyboard.insertText('x'.repeat(200001));
    await done(page).click();
    await expect.poll(async () => (await savedNotes(page))[0]?.length).toBe(200000);
  });

  test('focus returns to the reading surface when the sheet closes', async ({ page }) => {
    await open(page);
    await addNote(page);
    await done(page).click();
    await expect(page.locator('section.reader')).toBeFocused();
  });

  test('a note with markup is shown as literal text in the sheet and the book map and runs nothing', async ({ page }) => {
    const hostile = '<b>x</b><img src=x onerror="window.__x=1">';
    await open(page);
    const frame = await frameOf(page);
    await addNote(page);
    await noteField(page).fill(hostile);
    await done(page).click();
    await tapHighlight(page, frame, FIRST);
    await barButton(page, 'Edit note').click();
    expect(await readNote(page)).toBe(hostile);
    await done(page).click();
    await page.getByRole('button', { name: 'Reading controls', exact: true }).press('Enter');
    await page.getByRole('button', { name: 'Highlights', exact: true }).click();
    await expect(cardNotes(page)).toHaveText(hostile);
    await expect(page.locator('main img[src="x"]')).toHaveCount(0);
    expect(await page.evaluate(() => (window as unknown as { __x?: unknown }).__x)).toBeUndefined();
    expect(await frame.evaluate(() => (window as unknown as { __x?: unknown }).__x)).toBeUndefined();
  });

  test('pagehide saves an unsaved draft', async ({ page }) => {
    await open(page);
    await addNote(page);
    await noteField(page).fill('on pagehide');
    await page.evaluate(() => window.dispatchEvent(new Event('pagehide')));
    await expect.poll(() => savedNotes(page)).toEqual(['on pagehide']);
  });

  test('the page turning hidden saves an unsaved draft', async ({ page }) => {
    await open(page);
    await addNote(page);
    await noteField(page).fill('on hidden');
    await page.evaluate(() => {
      Object.defineProperty(document, 'hidden', { configurable: true, get: () => true });
      Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'hidden' });
      document.dispatchEvent(new Event('visibilitychange'));
    });
    await expect.poll(() => savedNotes(page)).toEqual(['on hidden']);
  });

  test('closing the book saves an unsaved draft', async ({ page }) => {
    await open(page);
    await addNote(page);
    await noteField(page).fill('on close');
    await page.keyboard.press('Escape'); // the sheet saves and closes first
    await page.getByRole('button', { name: 'Reading controls', exact: true }).press('Enter');
    await page.getByRole('button', { name: 'Library', exact: true }).click();
    await expect.poll(() => savedNotes(page)).toEqual(['on close']);
  });
});

// ---------------------------------------------------------------------------------------------
// Appearances: the bar and the sheet resolve to the bible's chrome tokens and stay readable.
// ---------------------------------------------------------------------------------------------
test.describe('appearances', () => {
  test.use({ viewport: { width: 1280, height: 800 } });

  for (const appearance of ['paper', 'night', 'eink'] as const) {
    test('the bar and the sheet use the chrome tokens, stay readable and are instant in ' + appearance, async ({ page }) => {
      await page.addInitScript(name => localStorage.setItem('minima.appearance.v1', JSON.stringify({ appearance: name, followSystem: false })), appearance);
      await open(page);
      await expect(page.locator('main')).toHaveAttribute('data-appearance', appearance);
      await selectRange(await frameOf(page), FIRST);
      const bar = await selectionBar(page).evaluate(el => {
        const resolve = (token: string, property: 'backgroundColor' | 'color') => {
          const probe = document.createElement('i');
          probe.style[property] = 'var(' + token + ')';
          el.parentElement!.append(probe);
          const value = getComputedStyle(probe)[property];
          probe.remove();
          return value;
        };
        const style = getComputedStyle(el);
        const button = getComputedStyle(el.querySelector('button')!);
        const luminance = (css: string) => {
          const [r, g, b] = (css.match(/[\d.]+/g) ?? []).slice(0, 3).map(Number).map(v => { const c = v / 255; return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4; });
          return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!;
        };
        const [hi, lo] = [luminance(style.color), luminance(style.backgroundColor)].sort((a, b) => b - a);
        return {
          background: style.backgroundColor, surfaceToken: resolve(el.closest('main')!.getAttribute('data-appearance') === 'eink' ? '--page-sheet' : '--page-card', 'backgroundColor'),
          edge: style.borderTopWidth + ' ' + style.borderTopStyle, contrast: (hi! + 0.05) / (lo! + 0.05),
          animation: style.animationDuration, transition: button.transitionDuration,
        };
      });
      expect(bar.background).toBe(bar.surfaceToken);
      expect(bar.contrast).toBeGreaterThanOrEqual(4.5);
      expect(bar.animation).toBe('0s'); // reduced motion is the project default and E-ink is always instant
      if (appearance === 'eink') {
        expect(bar.edge).toBe('2px solid');
        expect(bar.transition).toBe('0s');
      }
      await barButton(page, 'Add note').click();
      const dialog = await sheet(page).evaluate(el => {
        const style = getComputedStyle(el);
        const luminance = (css: string) => {
          const [r, g, b] = (css.match(/[\d.]+/g) ?? []).slice(0, 3).map(Number).map(v => { const c = v / 255; return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4; });
          return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!;
        };
        const [hi, lo] = [luminance(style.color), luminance(style.backgroundColor)].sort((a, b) => b - a);
        return { contrast: (hi! + 0.05) / (lo! + 0.05), animation: style.animationDuration };
      });
      expect(dialog.contrast).toBeGreaterThanOrEqual(4.5);
      expect(dialog.animation).toBe('0s');
    });
  }
});
