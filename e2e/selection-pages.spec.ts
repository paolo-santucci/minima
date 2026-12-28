/* SPDX-License-Identifier: MPL-2.0 */
/**
 * A selection made with a finger on a phone page (bible §6.4): the page holds still under it, and an
 * end held at the last text of the page goes on to the next one. The browsers have no selection handles here, so a
 * mouse drag extends the selection and touches are sent beside it, as a phone sends both.
 */
import { test, expect, type Page } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { importAndOpen } from './support/import';
import { selectionBar, selectRange } from './support/annotation';

const LONG = readFileSync('tests/fixtures/selection/minima-long.epub');
const WIDTH = 390;
/** Longer than the rest that turns a page, and than the turn itself. */
const HELD = 1300;
const EDGE = WIDTH - 2;

test.use({ viewport: { width: WIDTH, height: 844 }, hasTouch: true });

interface Renderer { start: number; size: number; scrollBy(x: number, y: number): void; getContents(): { doc: Document }[] }
const reader = (page: Page) => page.evaluate(() => {
  const { renderer } = document.querySelector('foliate-view') as unknown as { renderer: Renderer };
  return { page: renderer.start / renderer.size, selected: renderer.getContents()[0]!.doc.getSelection()!.toString().length };
});
const pageShown = async (page: Page) => (await reader(page)).page;
const bookFrame = (page: Page) => page.frames().find(frame => frame !== page.mainFrame())!;

test.beforeEach(async ({ page }) => {
  await page.goto('/');
  await importAndOpen(page, 'long.epub', LONG);
  await expect(page.getByRole('button', { name: /min left in chapter/ })).toBeVisible({ timeout: 20000 });
  await page.evaluate(() => document.fonts.ready);
  await expect.poll(() => pageShown(page)).toBe(1);
  // From the second page, so a turn or a shift can show both ways.
  await page.keyboard.press('ArrowRight');
  await expect.poll(() => pageShown(page)).toBe(2);
  await page.waitForTimeout(200);
});

/** The two ends of the text on the page shown: just before its first word and just after its last, in the window. */
const textEnds = async (page: Page): Promise<{ first: [number, number]; last: [number, number] }> => {
  const frame = bookFrame(page);
  const { x, y } = (await (await frame.frameElement()).boundingBox())!;
  const lines = await frame.evaluate(({ x, width }) => {
    const lines: { left: number; right: number; middle: number }[] = [];
    for (const paragraph of document.querySelectorAll('p')) {
      const range = document.createRange();
      range.selectNodeContents(paragraph.firstChild!);
      for (const r of range.getClientRects()) if (x + r.left >= 0 && x + r.right <= width) lines.push({ left: r.left, right: r.right, middle: r.top + r.height / 2 });
    }
    return lines;
  }, { x, width: WIDTH });
  const first = lines[0]!;
  const last = lines[lines.length - 1]!;
  return { first: [x + first.left + 1, y + first.middle], last: [x + last.right - 1, y + last.middle] };
};
const firstWord = async (page: Page) => (await textEnds(page)).first;
const lastWord = async (page: Page) => (await textEnds(page)).last;

/** Presses on the text and drags the selection through `stops`. The button stays down. */
async function drag(page: Page, from: [number, number], ...stops: [number, number][]) {
  await page.mouse.move(...from);
  await page.mouse.down();
  for (const stop of stops) await page.mouse.move(...stop, { steps: 5 });
}

/** A finger that goes from 300 to 270 and ends with `end`; tells which of its events the page cancelled. */
const sendTouches = (page: Page, end: 'touchend' | 'touchcancel') => bookFrame(page).evaluate(end => {
  const send = (type: string, x: number) => {
    const event = Object.assign(new Event(type, { bubbles: true, cancelable: true }), {
      touches: type === end ? [] : [{}], changedTouches: [{ screenX: x, screenY: 400 }],
    });
    document.querySelector('p')!.dispatchEvent(event);
    return event.defaultPrevented;
  };
  return [send('touchstart', 300), ...[285, 275, 270].map(x => send('touchmove', x)), send(end, 270)];
}, end);

test('a selection held at the last word goes on to the next page and ends there', async ({ page }) => {
  await drag(page, [200, 500], [300, 600], await lastWord(page));
  await page.waitForTimeout(HELD);
  expect(await pageShown(page)).toBe(3);
  // The finger still at the corner asks for nothing more, even if it trembles.
  const [x, y] = await lastWord(page);
  await page.mouse.move(x - 1, y);
  await page.waitForTimeout(HELD);
  expect(await pageShown(page)).toBe(3);
  const atCorner = (await reader(page)).selected;
  await page.mouse.move(200, 300, { steps: 5 });
  await page.mouse.up();
  const { page: shown, selected } = await reader(page);
  expect(shown).toBe(3);
  expect(selected).toBeGreaterThan(100);
  expect(selected).toBeLessThan(atCorner);
  // The bar is placed by the part of the passage on this page, not by the one left behind.
  const bar = (await selectionBar(page).boundingBox())!;
  expect(Math.abs(bar.x + bar.width / 2 - WIDTH / 2)).toBeLessThan(WIDTH / 4);
  await expect(selectionBar(page)).toBeInViewport({ ratio: 1 });
});

test('a selection held at the first word goes back to the page before', async ({ page }) => {
  await drag(page, [200, 300], [100, 250], await firstWord(page));
  await page.waitForTimeout(HELD);
  expect(await pageShown(page)).toBe(1);
  await page.mouse.up();
});

test('a selection let go at the last word, or moved away from it in time, leaves the page alone', async ({ page }) => {
  await drag(page, [200, 500], await lastWord(page), [300, 620]);
  await page.waitForTimeout(HELD);
  expect(await pageShown(page)).toBe(2);
  await page.mouse.move(...await lastWord(page), { steps: 5 });
  await page.mouse.up();
  await page.waitForTimeout(HELD);
  expect(await pageShown(page)).toBe(2);
});

test('a drag past the side of the page keeps to the line it was on, and turns nothing', async ({ page }) => {
  await drag(page, [200, 400], [360, 500]);
  await page.waitForTimeout(100);
  const onTheLine = (await reader(page)).selected;
  expect(onTheLine).toBeGreaterThan(0);
  await page.mouse.move(EDGE, 500, { steps: 10 });
  await page.waitForTimeout(HELD);
  const { page: shown, selected } = await reader(page);
  expect(shown).toBe(2);
  expect(Math.abs(selected - onTheLine)).toBeLessThan(10);
  await page.mouse.up();
});

test('the page holds still when the browser scrolls it to follow a selection', async ({ page }) => {
  await drag(page, [200, 400], [300, 500]);
  for (const shift of [40, -40, 150]) {
    await page.evaluate(by => (document.querySelector('foliate-view') as unknown as { renderer: Renderer }).renderer.scrollBy(by, by), shift);
    await expect.poll(() => pageShown(page)).toBe(2);
  }
  await page.mouse.up();
});

test('a finger that moves a selection does not drag the page, and is left to the browser', async ({ page }) => {
  await selectRange(bookFrame(page), { paragraph: 8, start: 0, end: 30 });
  const cancelled = await sendTouches(page, 'touchend');
  expect(cancelled).toEqual([false, false, false, false, false]);
  await page.waitForTimeout(500);
  expect(await pageShown(page)).toBe(2);
});

test('a drag that the browser cancels leaves the page whole', async ({ page }) => {
  await sendTouches(page, 'touchcancel');
  await expect.poll(() => pageShown(page)).toBe(2);
});

test('the page holds still while a dragged handle passes over the other and nothing is selected', async ({ page }) => {
  await selectRange(bookFrame(page), { paragraph: 8, start: 0, end: 30 });
  await bookFrame(page).evaluate(() => {
    const send = (type: string, x: number) => document.querySelector('p')!.dispatchEvent(Object.assign(new Event(type, { bubbles: true, cancelable: true }), {
      touches: [{}], changedTouches: [{ screenX: x, screenY: 400 }],
    }));
    send('touchstart', 300);
    document.getSelection()!.collapseToEnd();
    send('touchmove', 200);
  });
  await page.waitForTimeout(200);
  expect(await pageShown(page)).toBe(2);
});
