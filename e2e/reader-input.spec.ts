/* SPDX-License-Identifier: MPL-2.0 */
import { test, expect, type Page, type Frame } from '@playwright/test';
import { zipSync, strToU8 } from 'fflate';

const sentence = 'The quiet reader turns another page and finds the story waiting exactly where it was left. ';
const fixture = () => Buffer.from(zipSync({
  mimetype: [strToU8('application/epub+zip'), { level: 0 }],
  'META-INF/container.xml': strToU8('<container xmlns="urn:oasis:names:tc:opendocument:xmlns:container" version="1.0"><rootfiles><rootfile full-path="book.opf" media-type="application/oebps-package+xml"/></rootfiles></container>'),
  'book.opf': strToU8('<package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="id"><metadata xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:identifier id="id">urn:uuid:minima-input</dc:identifier><dc:title>Input Fixture</dc:title><dc:language>en</dc:language></metadata><manifest><item id="one" href="one.xhtml" media-type="application/xhtml+xml"/></manifest><spine><itemref idref="one"/></spine></package>'),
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

/** The page's place in the window: what of the section is visible, and where its text starts. */
async function view(page: Page) {
  const frame = await frameOf(page);
  const host = (await page.locator('.publication').boundingBox())!;
  const lines = await frame.evaluate(() => {
    const out: { left: number; right: number; top: number; chars: number }[] = [];
    for (const p of document.querySelectorAll('p')) {
      const range = document.createRange();
      const text = p.firstChild!;
      let line: { left: number; right: number; top: number; chars: number } | undefined;
      for (let i = 0; i < text.textContent!.length; i++) {
        range.setStart(text, i); range.setEnd(text, i + 1);
        const r = range.getBoundingClientRect();
        if (!line || Math.abs(r.top - line.top) > 4) out.push(line = { left: r.left, right: r.right, top: r.top, chars: 0 });
        line.right = Math.max(line.right, r.right); line.chars++;
      }
      if (out.length > 120) break;
    }
    return out;
  });
  const offset = (await (await frame.frameElement()).boundingBox())!.x - host.x;
  const visible = lines.map(l => ({ ...l, left: l.left + offset, right: l.right + offset }))
    .filter(l => l.left >= -1 && l.right <= host.width + 1);
  const full = visible.map(l => l.chars).sort((a, b) => a - b);
  return {
    offset,
    left: Math.min(...visible.map(l => l.left)),
    right: host.width - Math.max(...visible.map(l => l.right)),
    chars: full[Math.floor(full.length * 0.6)],
  };
}
const offset = async (page: Page) => (await view(page)).offset;
const controls = (page: Page) => page.getByRole('navigation', { name: 'Reading controls' });

async function open(page: Page) {
  await page.goto('/');
  await page.locator('input[type=file]').setInputFiles({ name: 'input.epub', mimeType: 'application/epub+zip', buffer: fixture() });
  await frameOf(page);
  // The estimate appears once the book is laid out and takes page turns.
  await expect(page.getByRole('button', { name: /min left in chapter/ })).toBeVisible();
  await page.evaluate(() => document.fonts.ready);
}
const tapAt = async (page: Page, x: number, y = 0.5) => {
  const host = (await page.locator('.publication').boundingBox())!;
  await page.mouse.click(host.x + host.width * x, host.y + host.height * y);
};
async function turns(page: Page, act: () => Promise<unknown>, direction: 'forward' | 'back') {
  // The paginator drops a turn asked for while the last one is still settling.
  await page.waitForTimeout(300);
  const before = await offset(page);
  await act();
  await expect.poll(async () => Math.sign(before - await offset(page)), { message: direction }).toBe(direction === 'forward' ? 1 : -1);
}

test('page keys turn and Enter shows and hides the controls', async ({ page }) => {
  await open(page);
  await turns(page, () => page.keyboard.press('PageDown'), 'forward');
  await turns(page, () => page.keyboard.press('Space'), 'forward');
  await turns(page, () => page.keyboard.press('Shift+Space'), 'back');
  await turns(page, () => page.keyboard.press('PageUp'), 'back');
  await page.keyboard.press('Enter');
  await expect(controls(page)).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(controls(page)).toHaveCount(0);
  // With the focus back on the page, the keys still act on it.
  await turns(page, () => page.keyboard.press('Space'), 'forward');
});

test('page keys work with the focus inside the book', async ({ page }) => {
  await open(page);
  await tapAt(page, 0.9);
  await expect.poll(() => page.evaluate(() => document.activeElement?.tagName)).toBe('FOLIATE-VIEW');
  await turns(page, () => page.keyboard.press('PageDown'), 'forward');
  await page.keyboard.press('Enter');
  await expect(controls(page)).toBeVisible();
});

test('a tap on the page closes the controls without turning', async ({ page }) => {
  await open(page);
  await tapAt(page, 0.5);
  await expect(controls(page)).toBeVisible();
  const before = await offset(page);
  await tapAt(page, 0.95);
  await expect(controls(page)).toHaveCount(0);
  expect(await offset(page)).toBe(before);
  await turns(page, () => tapAt(page, 0.95), 'forward');
});

test('taps in the wide side margins turn pages and close the controls', async ({ page }) => {
  await page.setViewportSize({ width: 800, height: 1200 });
  await open(page);
  expect((await view(page)).left).toBeGreaterThan(100);
  await turns(page, () => tapAt(page, 0.97), 'forward');
  await turns(page, () => tapAt(page, 0.03), 'back');
  await tapAt(page, 0.5);
  await expect(controls(page)).toBeVisible();
  await tapAt(page, 0.97);
  await expect(controls(page)).toHaveCount(0);
});

test('the side margins follow the setting and the line stays within the measure', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await open(page);
  expect((await view(page)).left).toBeCloseTo(24, 0);
  await page.getByRole('button', { name: 'Reading controls', exact: true }).press('Enter');
  await page.getByRole('button', { name: 'Appearance', exact: true }).click();
  await page.locator('summary', { hasText: 'More' }).click();
  await page.getByLabel(/Margins/).fill('48');
  await expect.poll(async () => Math.round((await view(page)).left)).toBe(48);
});

for (const [width, height] of [[800, 1200], [1024, 768], [1440, 900]]) {
  test(`lines are 60 to 75 characters at ${width} x ${height}`, async ({ page }) => {
    await page.setViewportSize({ width, height });
    await open(page);
    const measured = await view(page);
    console.log(width, height, JSON.stringify(measured));
    expect(measured.chars).toBeGreaterThanOrEqual(60);
    expect(measured.chars).toBeLessThanOrEqual(75);
  });
}

test('a tap on a highlight opens it and never turns the page', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await open(page);
  const frame = await frameOf(page);
  const point = await frame.evaluate(() => {
    const range = document.createRange();
    const text = document.querySelector('p')!.firstChild!;
    range.setStart(text, 0); range.setEnd(text, 60);
    document.getSelection()!.removeAllRanges(); document.getSelection()!.addRange(range);
    const line = range.getClientRects()[0]!;
    return { x: line.right - 8, y: line.top + line.height / 2 };
  });
  await page.getByRole('button', { name: 'Highlight selection' }).click();
  const before = await offset(page);
  const box = (await (await frame.frameElement()).boundingBox())!;
  expect((box.x + point.x) / 390).toBeGreaterThan(0.82); // inside the forward zone
  await page.mouse.click(box.x + point.x, box.y + point.y);
  await expect(page.locator('.highlight .quote')).toHaveCount(1);
  await page.keyboard.press('Escape');
  expect(await offset(page)).toBe(before);
});

async function highlightAndOpenMap(page: Page) {
  const frame = await frameOf(page);
  const select = () => frame.evaluate(() => {
    const range = document.createRange();
    const text = document.querySelector('p')!.firstChild!;
    range.setStart(text, 0); range.setEnd(text, 30);
    document.getSelection()!.removeAllRanges(); document.getSelection()!.addRange(range);
  });
  const openMap = async () => {
    await page.getByRole('button', { name: 'Reading controls', exact: true }).press('Enter');
    await page.getByRole('button', { name: 'Highlights', exact: true }).click();
  };
  await select();
  await page.getByRole('button', { name: 'Highlight selection' }).click();
  await openMap();
  return { select, openMap };
}
const undo = (page: Page) => page.getByRole('button', { name: 'Undo', exact: true });
const remove = (page: Page) => page.getByRole('button', { name: 'Delete', exact: true }).click();

test('highlighting the removed passage again brings it back with its note', async ({ page }) => {
  await open(page);
  const { select, openMap } = await highlightAndOpenMap(page);
  await page.getByLabel('Personal note').fill('keep me');
  await remove(page);
  await page.getByRole('button', { name: 'Close', exact: true }).click();
  await select();
  await page.getByRole('button', { name: 'Highlight selection' }).click();
  await expect(undo(page)).toHaveCount(0);
  await page.keyboard.press('Escape'); // closes the controls the map was opened from, if still up
  if (!(await page.getByRole('button', { name: 'Highlights', exact: true }).count())) await openMap();
  else await page.getByRole('button', { name: 'Highlights', exact: true }).click();
  await expect(page.getByLabel('Personal note')).toHaveValue('keep me');
});

test('a resize keeps Undo, and Undo keeps the focus on the map', async ({ page }) => {
  await open(page);
  await highlightAndOpenMap(page);
  await remove(page);
  await expect(undo(page)).toBeFocused();
  await page.setViewportSize({ width: 1000, height: 700 });
  await page.waitForTimeout(500);
  await undo(page).click();
  await expect(page.locator('.highlight .quote')).toBeFocused();
});

test('a tap in the margin drops a selection without turning', async ({ page }) => {
  await page.setViewportSize({ width: 800, height: 1200 });
  await open(page);
  const frame = await frameOf(page);
  await frame.evaluate(() => {
    const range = document.createRange();
    range.selectNodeContents(document.querySelector('p')!);
    document.getSelection()!.removeAllRanges(); document.getSelection()!.addRange(range);
  });
  await expect(page.getByRole('button', { name: 'Highlight selection' })).toBeVisible();
  const before = await offset(page);
  await tapAt(page, 0.97);
  await expect(page.getByRole('button', { name: 'Highlight selection' })).toHaveCount(0);
  expect(await offset(page)).toBe(before);
});

test('page keys from inside the book leave the page alone while a panel is open', async ({ page }) => {
  await open(page);
  await tapAt(page, 0.5);
  await page.getByRole('button', { name: 'Appearance', exact: true }).click();
  const before = await offset(page);
  await (await frameOf(page)).locator('body').dispatchEvent('keydown', { key: 'PageDown' });
  await page.waitForTimeout(500);
  expect(await offset(page)).toBe(before);
});

test('a removed highlight can be undone and is committed when the toast ends', async ({ page }) => {
  await open(page);
  const frame = await frameOf(page);
  await frame.evaluate(() => {
    const range = document.createRange();
    const text = document.querySelector('p')!.firstChild!;
    range.setStart(text, 0); range.setEnd(text, 30);
    document.getSelection()!.removeAllRanges(); document.getSelection()!.addRange(range);
  });
  await page.getByRole('button', { name: 'Highlight selection' }).click();
  const openMap = async () => {
    await page.getByRole('button', { name: 'Reading controls', exact: true }).press('Enter');
    await page.getByRole('button', { name: 'Highlights', exact: true }).click();
  };
  await openMap();
  const quote = page.locator('.highlight .quote');
  await page.getByLabel('Personal note').fill('keep me');
  await page.getByRole('button', { name: 'Delete', exact: true }).click();
  await expect(quote).toHaveCount(0);
  await page.getByRole('button', { name: 'Undo', exact: true }).click();
  await expect(quote).toHaveCount(1);
  await expect(page.getByLabel('Personal note')).toHaveValue('keep me');
  // Left alone, the toast ends and the deletion is saved.
  await page.getByRole('button', { name: 'Delete', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Undo', exact: true })).toHaveCount(0, { timeout: 10000 });
  await page.reload();
  await page.getByRole('button', { name: /Input Fixture/ }).first().click();
  await frameOf(page);
  await openMap();
  await expect(page.getByText('No highlights yet.')).toBeVisible();
});

test('Night keeps the book frame see-through and the chosen pill covers its radio', async ({ page }) => {
  await open(page);
  await page.getByRole('button', { name: 'Reading controls', exact: true }).press('Enter');
  await page.getByRole('button', { name: 'Appearance', exact: true }).click();
  await page.getByRole('radio', { name: 'Night', exact: true }).check();
  // A frame whose scheme differs from its document's is painted opaque white.
  await expect(page.locator('.publication')).toHaveCSS('color-scheme', 'normal');
  const night = page.getByRole('radio', { name: 'Night', exact: true });
  const radio = (await night.boundingBox())!;
  const pill = (await page.locator('label', { has: night }).boundingBox())!;
  expect(radio.width).toBeGreaterThanOrEqual(pill.width - 2);
  expect(radio.height).toBeGreaterThanOrEqual(pill.height - 2);
});
