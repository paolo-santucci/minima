/* SPDX-License-Identifier: MPL-2.0 */
import { test, expect, type Frame, type Page } from '@playwright/test';
import { zipSync, strToU8 } from 'fflate';
import { importAndOpen } from './support/import';

/**
 * The Scroll layout and the volume keys (bible §4.4, §6.5, §9). Browser preview only: the shell's
 * volume keys are a stand-in for `VolumeKeys.kt`, touch events are synthesised, and no device ran.
 */
const sentence = 'The quiet reader turns another page and finds the story waiting exactly where it was left. ';
const CHAPTERS = ['One', 'Two'];
const book = () => {
  const xhtml = (title: string, body: string) => strToU8('<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops"><head><title>' + title + '</title></head><body>' + body + '</body></html>');
  return Buffer.from(zipSync({
    mimetype: [strToU8('application/epub+zip'), { level: 0 }],
    'META-INF/container.xml': strToU8('<container xmlns="urn:oasis:names:tc:opendocument:xmlns:container" version="1.0"><rootfiles><rootfile full-path="book.opf" media-type="application/oebps-package+xml"/></rootfiles></container>'),
    'book.opf': strToU8('<package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="id"><metadata xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:identifier id="id">urn:uuid:minima-scroll</dc:identifier><dc:title>Scroll Fixture</dc:title><dc:language>en</dc:language></metadata><manifest><item id="nav" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav"/>'
      + CHAPTERS.map(name => '<item id="' + name + '" href="' + name + '.xhtml" media-type="application/xhtml+xml"/>').join('') + '</manifest><spine>'
      + CHAPTERS.map(name => '<itemref idref="' + name + '"/>').join('') + '</spine></package>'),
    'nav.xhtml': xhtml('Contents', '<nav epub:type="toc"><ol>' + CHAPTERS.map(name => '<li><a href="' + name + '.xhtml">' + name + '</a></li>').join('') + '</ol></nav>'),
    ...Object.fromEntries(CHAPTERS.map(name => [name + '.xhtml', xhtml(name, '<h1>' + name + '</h1>' +
      Array.from({ length: 30 }, (_, i) => '<p id="p' + (i + 1) + '">' + name + ' ' + (i + 1) + '. ' + sentence.repeat(3) + '</p>').join(''))])),
  }));
};

test.use({ viewport: { width: 390, height: 844 } });

async function frameOf(page: Page): Promise<Frame> {
  let found: Frame | undefined;
  await expect.poll(async () => {
    for (const frame of page.frames().slice(1)) {
      try { if (await frame.locator('h1').count()) { found = frame; return true; } } catch { /* replaced */ }
    }
    return false;
  }, { timeout: 15000 }).toBe(true);
  return found!;
}
/** The title of the chapter on the page; a frame the reader replaces while it is read is looked up again. */
async function chapter(page: Page): Promise<string> {
  let title: string | null = null;
  await expect.poll(async () => {
    const frame = await frameOf(page);
    try { title = await frame.locator('h1').textContent({ timeout: 1000 }); } catch { title = null; /* replaced */ }
    return title;
  }, { timeout: 15000 }).not.toBeNull();
  return title!;
}
/** Where the chapter is: how far its top is above the page, its height and the page's. */
async function place(page: Page) {
  const frame = (await (await (await frameOf(page)).frameElement()).boundingBox())!;
  const host = (await page.locator('.publication').boundingBox())!;
  return { top: host.y - frame.y, height: frame.height, screen: host.height };
}
const top = async (page: Page) => (await place(page)).top;
const atEnd = async (page: Page) => { const p = await place(page); return p.height - p.top - p.screen <= 2; };

async function open(page: Page, stored: { appearance?: string; typography?: object; extras?: object; shell?: boolean } = {}) {
  await page.addInitScript(({ appearance = 'paper', typography = { layout: 'scroll' }, extras, shell }) => {
    if (!sessionStorage.getItem('seeded')) {
      sessionStorage.setItem('seeded', '1');
      localStorage.setItem('minima.appearance.v1', JSON.stringify({ appearance, followSystem: false }));
      localStorage.setItem('minima.typography.v1', JSON.stringify(typography));
      if (extras) localStorage.setItem('minima.page-extras.v1', JSON.stringify(extras));
    }
    if (shell) Object.assign(window, { captured: false, MinimaVolumeKeys: { capture: (on: boolean) => Object.assign(window, { captured: on }) } });
  }, stored);
  await page.goto('/');
  await importAndOpen(page, 'scroll.epub', book());
  await frameOf(page);
  await expect(page.getByRole('button', { name: /min left in chapter/ })).toBeVisible();
  await page.evaluate(() => document.fonts.ready);
  await page.waitForTimeout(500);
}
async function openMore(page: Page) {
  await page.keyboard.press('Enter');
  await page.getByRole('navigation', { name: 'Reading controls' }).getByRole('button', { name: 'Appearance' }).click();
  await page.locator('.appearance-panel summary').click();
}
async function wheel(page: Page, delta: number) {
  await page.mouse.move(195, 400);
  await page.mouse.wheel(0, delta);
  await page.waitForTimeout(500);
}
/** Scrolls to the end, letting each wheel land first: one sent late, when the last had already arrived there, would go on to the next chapter. */
async function wheelToEnd(page: Page) {
  for (let i = 0; i < 40 && !await atEnd(page); i++) {
    const before = await top(page);
    await page.mouse.move(195, 400);
    await page.mouse.wheel(0, 2000);
    await expect.poll(() => top(page)).toBeGreaterThan(before);
    for (let last = -1; last !== await top(page);) { last = await top(page); await page.waitForTimeout(100); }
  }
  expect(await atEnd(page)).toBe(true);
  await page.waitForTimeout(700);
}

test('Scroll is chosen in the panel, keeps the place, and goes back to Pages', async ({ page }) => {
  await open(page, { typography: {} });
  for (let i = 0; i < 3; i++) { await page.keyboard.press('PageDown'); await page.waitForTimeout(400); }
  const firstVisible = async () => {
    const frame = await frameOf(page);
    const box = (await (await frame.frameElement()).boundingBox())!;
    const host = (await page.locator('.publication').boundingBox())!;
    return frame.evaluate(({ x, y, width, height }) => [...document.querySelectorAll('p')].findIndex(p =>
      [...p.getClientRects()].some(r => r.right + x > 1 && r.left + x < width && r.bottom + y > 1 && r.top + y < height)),
    { x: box.x - host.x, y: box.y - host.y, width: host.width, height: host.height });
  };
  const before = await firstVisible();
  expect(before).toBeGreaterThan(0);
  await openMore(page);
  await page.getByRole('radio', { name: 'Scroll' }).check();
  await expect.poll(async () => (await place(page)).height).toBeGreaterThan(2000);
  expect(Math.abs(await firstVisible() - before)).toBeLessThanOrEqual(1);
  const text = await (await frameOf(page)).locator('p').first().evaluate(p => { const r = p.getBoundingClientRect(); return [r.left, innerWidth - r.right]; });
  expect(text[0]).toBeCloseTo(24, 0);
  expect(text[1]).toBeCloseTo(24, 0);
  await page.getByRole('radio', { name: 'Pages', exact: true }).first().check();
  await expect.poll(async () => (await place(page)).height).toBeLessThan(900);
  expect(Math.abs(await firstVisible() - before)).toBeLessThanOrEqual(1);
});

test('a turn scrolls a screen and keeps a little of the last one; arrows move a few lines', async ({ page }) => {
  await open(page);
  const { screen } = await place(page);
  await page.keyboard.press(' ');
  await expect.poll(() => top(page)).toBeGreaterThan(screen * 0.85);
  expect(await top(page)).toBeLessThan(screen - 30);
  await page.waitForTimeout(300);
  const before = await top(page);
  await page.keyboard.press('ArrowDown');
  await expect.poll(() => top(page)).toBeGreaterThan(before + 40);
  expect(await top(page)).toBeLessThan(before + 150);
  await page.waitForTimeout(300);
  await page.keyboard.press('ArrowUp');
  await expect.poll(() => top(page)).toBeCloseTo(before, 0);
});

test('the first scroll of a chapter is kept, and the book opens there again', async ({ page }) => {
  await open(page);
  await wheel(page, 1200);
  const left = await top(page);
  expect(left).toBeGreaterThan(1000);
  await page.waitForTimeout(700);
  await page.keyboard.press('Enter');
  await page.getByRole('button', { name: 'Library', exact: true }).click();
  await page.getByRole('button', { name: /Scroll Fixture/ }).first().click();
  await frameOf(page);
  await expect.poll(async () => Math.abs(await top(page) - left)).toBeLessThan(40);
});

test('the wheel goes on to the next chapter only when it starts again at the end, and back from the start', async ({ page }) => {
  await open(page);
  await wheelToEnd(page);
  expect(await chapter(page)).toBe('One');
  await wheel(page, 120);
  expect(await chapter(page)).toBe('Two');
  expect(await top(page)).toBeLessThan(2);
  await wheel(page, -120);
  expect(await chapter(page)).toBe('One');
  expect(await atEnd(page)).toBe(true);
});

test('a finger goes on past the end of the chapter', async ({ page }) => {
  await open(page);
  const drag = async () => (await frameOf(page)).evaluate(() => {
    const send = (type: string, y: number, down: number) => {
      const touch = { screenX: 200, screenY: y };
      document.dispatchEvent(Object.assign(new Event(type, { bubbles: true, cancelable: true }), { touches: Array(down).fill(touch), changedTouches: [touch] }));
    };
    send('touchstart', 600, 1); send('touchmove', 400, 1); send('touchend', 400, 0);
  });
  await drag();
  await page.waitForTimeout(400);
  expect(await chapter(page)).toBe('One');
  await wheelToEnd(page);
  await drag();
  await expect.poll(() => chapter(page)).toBe('Two');
});

test('both ends of the book hold, and the keys still work after them', async ({ page }) => {
  await open(page);
  await page.keyboard.press('PageUp');
  await page.waitForTimeout(300);
  await page.keyboard.press('PageDown');
  await expect.poll(() => top(page)).toBeGreaterThan(300);
  await wheelToEnd(page);
  await wheel(page, 120);
  await wheelToEnd(page);
  await wheel(page, 300);
  for (let i = 0; i < 2; i++) { await page.keyboard.press('PageDown'); await page.waitForTimeout(300); }
  expect(await chapter(page)).toBe('Two');
  const end = await top(page);
  await page.keyboard.press('PageUp');
  await expect.poll(() => top(page)).toBeLessThan(end - 300);
});

test('the status line keeps to the time while scrolling', async ({ page }) => {
  await open(page);
  const status = page.getByRole('button', { name: /min left in chapter$/ });
  await status.click();
  await expect(status).toBeVisible();
  expect(await page.evaluate(() => localStorage.getItem('minima.status-line.v1'))).toBeNull();
});

test('E-ink reads in pages and says why Scroll is missing; the choice waits for e-ink to be off', async ({ page }) => {
  await open(page, { appearance: 'eink' });
  expect((await place(page)).height).toBeLessThan(900);
  await page.keyboard.press('Enter');
  await page.getByRole('navigation', { name: 'Reading controls' }).getByRole('button', { name: 'Appearance' }).click();
  await page.getByRole('button', { name: 'Page', exact: true }).click();
  const scroll = page.getByRole('radio', { name: 'Scroll' });
  await expect(scroll).toBeDisabled();
  await expect(scroll).toHaveAccessibleDescription('Not available in E-ink');
  await page.getByRole('radio', { name: 'Time' }).check();
  expect(await page.evaluate(() => JSON.parse(localStorage.getItem('minima.typography.v1')!).layout)).toBe('scroll');
});

const press = (page: Page, key: 'up' | 'down') => page.evaluate(detail => { window.dispatchEvent(new CustomEvent('minima-volume-key', { detail })); }, key);
const captured = (page: Page) => page.evaluate(() => (window as unknown as { captured: boolean }).captured);

test('without a shell that has them, the volume keys are not offered', async ({ page }) => {
  await open(page);
  await openMore(page);
  await expect(page.getByRole('checkbox', { name: 'Volume keys turn pages' })).toHaveCount(0);
});

test('the volume keys turn pages once chosen, and are the volume again under a panel and in the library', async ({ page }) => {
  await open(page, { shell: true });
  expect(await captured(page)).toBe(false);
  await openMore(page);
  await page.getByRole('checkbox', { name: 'Volume keys turn pages' }).check();
  expect(await captured(page)).toBe(false);
  await page.getByRole('button', { name: 'Close' }).click();
  await expect.poll(() => captured(page)).toBe(true);
  await press(page, 'down');
  await expect.poll(() => top(page)).toBeGreaterThan(300);
  await page.waitForTimeout(300);
  await press(page, 'up');
  await expect.poll(() => top(page)).toBeLessThan(2);
  await page.getByRole('button', { name: 'Library', exact: true }).click();
  await expect.poll(() => captured(page)).toBe(false);
});

test('in E-ink the volume keys are on, and turn the pages of the book map too', async ({ page }) => {
  await open(page, { shell: true, appearance: 'eink' });
  expect(await captured(page)).toBe(true);
  await page.setViewportSize({ width: 390, height: 330 });
  await page.keyboard.press('Enter');
  await page.getByRole('navigation', { name: 'Reading controls' }).getByRole('button', { name: 'Contents' }).click();
  const pager = page.getByRole('navigation', { name: 'Map pages' });
  await expect(pager).toContainText('Page 1 of');
  expect(await captured(page)).toBe(true);
  await press(page, 'down');
  await expect(pager).toContainText('Page 2 of');
  await press(page, 'up');
  await press(page, 'up');
  await expect(pager).toContainText('Page 1 of');
});

test('one wheel notch that reaches the end stays in the chapter', async ({ page }) => {
  await open(page);
  await wheelToEnd(page);
  await wheel(page, -300);
  await wheel(page, 2000);
  expect(await chapter(page)).toBe('One');
  expect(await atEnd(page)).toBe(true);
  await wheel(page, 120);
  expect(await chapter(page)).toBe('Two');
});
