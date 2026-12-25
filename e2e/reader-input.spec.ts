/* SPDX-License-Identifier: MPL-2.0 */
import { test, expect, type Page, type Frame } from '@playwright/test';
import { zipSync, strToU8 } from 'fflate';
import { annotationStrings } from '../src/lib/strings';
import { highlightSelection, rightClickHighlight, selectionBar, selectRange, tapHighlight } from './support/annotation';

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

test('a tap on a highlight targets it with the bar and never turns the page', async ({ page }) => {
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
  await highlightSelection(page);
  const before = await offset(page);
  const box = (await (await frame.frameElement()).boundingBox())!;
  expect((box.x + point.x) / 390).toBeGreaterThan(0.82); // inside the forward zone
  await page.mouse.click(box.x + point.x, box.y + point.y);
  await expect(selectionBar(page).getByRole('button', { name: 'Remove', exact: true })).toBeVisible();
  await expect(page.locator('.highlight .quote')).toHaveCount(0); // the map stays closed
  expect(await offset(page)).toBe(before);
  await page.keyboard.press('Escape');
  await expect(selectionBar(page)).toHaveCount(0);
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
  await highlightSelection(page);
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
  await highlightSelection(page);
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
  await expect(selectionBar(page)).toBeVisible();
  const before = await offset(page);
  await tapAt(page, 0.97);
  await expect(selectionBar(page)).toHaveCount(0);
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

/** Counts writes to the reading-state store, so a test can tell when a change is saved. */
const countStateWrites = (page: Page) => page.addInitScript(() => {
  const w = window as unknown as { __stateWrites: number; __highlightChanges: number; __highlightSignature?: string; __stateFailures: number };
  w.__stateWrites = 0; w.__highlightChanges = 0; w.__stateFailures = 0;
  const put = IDBObjectStore.prototype.put;
  IDBObjectStore.prototype.put = function (this: IDBObjectStore, ...args: Parameters<IDBObjectStore['put']>) {
    if (this.name === 'states') {
      w.__stateWrites++;
      // A page turn also saves the reading position, so the commit of a change is told apart by the
      // highlight set it writes: one more write that differs from the previous one.
      const highlights = (args[0] as { highlights?: { id: string; cfi: string; note: string }[] }).highlights;
      const signature = JSON.stringify(highlights?.map(h => [h.id, h.cfi, h.note]) ?? null);
      if (signature !== w.__highlightSignature) { w.__highlightSignature = signature; w.__highlightChanges++; }
      // The next writes are refused, as a full disk or a locked store would refuse them.
      if (w.__stateFailures > 0) { w.__stateFailures--; throw new DOMException('refused by the test', 'AbortError'); }
    }
    return put.apply(this, args);
  };
});
const stateWrites = (page: Page) => page.evaluate(() => (window as unknown as { __stateWrites: number }).__stateWrites);

test('a removed highlight can be undone and is committed when the toast ends', async ({ page }) => {
  await countStateWrites(page);
  await open(page);
  const frame = await frameOf(page);
  await frame.evaluate(() => {
    const range = document.createRange();
    const text = document.querySelector('p')!.firstChild!;
    range.setStart(text, 0); range.setEnd(text, 30);
    document.getSelection()!.removeAllRanges(); document.getSelection()!.addRange(range);
  });
  await highlightSelection(page);
  const openMap = async () => {
    await page.getByRole('button', { name: 'Reading controls', exact: true }).press('Enter');
    await page.getByRole('button', { name: 'Highlights', exact: true }).click();
  };
  await openMap();
  const quote = page.locator('.highlight .quote');
  await page.getByLabel('Personal note').fill('keep me');
  await page.waitForTimeout(1000); // the highlight and its note are saved before the baseline is taken
  const baseline = await stateWrites(page);
  await page.getByRole('button', { name: 'Delete', exact: true }).click();
  await expect(quote).toHaveCount(0);
  expect(await stateWrites(page)).toBe(baseline); // the deletion waits for its toast
  await page.getByRole('button', { name: 'Undo', exact: true }).click();
  await expect(quote).toHaveCount(1);
  await expect(page.getByLabel('Personal note')).toHaveValue('keep me');
  await page.waitForTimeout(500);
  expect(await stateWrites(page)).toBe(baseline); // Undo costs no save
  // Left alone, the toast ends after 6 s and the deletion is saved.
  await page.getByRole('button', { name: 'Delete', exact: true }).click();
  await page.waitForTimeout(5000);
  await expect(page.getByRole('button', { name: 'Undo', exact: true })).toHaveCount(1);
  expect(await stateWrites(page)).toBe(baseline);
  await expect(page.getByRole('button', { name: 'Undo', exact: true })).toHaveCount(0, { timeout: 3000 });
  expect(await stateWrites(page)).toBe(baseline + 1);
  await page.reload();
  await page.getByRole('button', { name: /Input Fixture/ }).first().click();
  await frameOf(page);
  await openMap();
  await expect(page.getByText('No highlights yet.')).toBeVisible();
});

test('a second Delete while a toast is pending commits the first once and shows one toast', async ({ page }) => {
  await countStateWrites(page);
  await open(page);
  const frame = await frameOf(page);
  for (const index of [0, 1]) {
    await frame.evaluate((i) => {
      const range = document.createRange();
      const text = document.querySelectorAll('p')[i]!.firstChild!;
      range.setStart(text, 0); range.setEnd(text, 30);
      document.getSelection()!.removeAllRanges(); document.getSelection()!.addRange(range);
    }, index);
    await highlightSelection(page);
  }
  await page.getByRole('button', { name: 'Reading controls', exact: true }).press('Enter');
  await page.getByRole('button', { name: 'Highlights', exact: true }).click();
  await expect(page.locator('.highlight .quote')).toHaveCount(2);
  await page.waitForTimeout(1000);
  const baseline = await stateWrites(page);
  await page.getByRole('button', { name: 'Delete', exact: true }).first().click();
  await expect(page.locator('.highlight .quote')).toHaveCount(1);
  await page.getByRole('button', { name: 'Delete', exact: true }).click();
  await expect(page.locator('.highlight .quote')).toHaveCount(0);
  await expect(page.getByRole('status').filter({ hasText: 'Highlight removed' })).toHaveCount(1);
  await expect(undo(page)).toHaveCount(1);
  await expect.poll(() => stateWrites(page)).toBe(baseline + 1); // only the first deletion is saved
});

test.describe('the Selection bar (bible §6.4)', () => {
  const bar = selectionBar;
  const removedToast = (page: Page) => page.getByRole('status').filter({ hasText: 'Highlight removed' });

  test('a selection shows the bar with Highlight, H highlights it and the focus returns to the page without a toast', async ({ page }) => {
    await open(page);
    const frame = await frameOf(page);
    await selectRange(frame);
    await expect(bar(page)).toBeVisible();
    await expect(bar(page).getByRole('button')).toHaveCount(3);
    await expect(bar(page).getByRole('button', { name: 'Highlight', exact: true })).toBeVisible();
    await expect(bar(page).getByRole('button', { name: 'Add note', exact: true })).toBeVisible();
    await expect(bar(page).getByRole('button', { name: 'Export quote', exact: true })).toBeVisible();
    await page.keyboard.press('h');
    await expect(bar(page)).toHaveCount(0);
    await expect(page.locator('section.reader')).toBeFocused();
    await expect(page.getByRole('status').filter({ hasText: 'Highlight' })).toHaveCount(0);
  });

  test('a tap and a right-click on a highlight show the bar with Remove and the tap does not turn the page', async ({ page }) => {
    await open(page);
    const frame = await frameOf(page);
    await selectRange(frame);
    await highlightSelection(page);
    const before = await offset(page);
    await tapHighlight(page, frame);
    await expect(bar(page).getByRole('button')).toHaveCount(3);
    await expect(bar(page).getByRole('button', { name: 'Add note', exact: true })).toBeVisible();
    await expect(bar(page).getByRole('button', { name: 'Remove', exact: true })).toBeVisible();
    expect(await offset(page)).toBe(before);
    await tapAt(page, 0.5); // a tap on the page closes the bar and opens nothing
    await expect(bar(page)).toHaveCount(0);
    await expect(controls(page)).toHaveCount(0);
    await rightClickHighlight(page, frame);
    await expect(bar(page).getByRole('button', { name: 'Remove', exact: true })).toBeVisible();
  });

  test('a right-click on plain text shows no bar and leaves the browser menu alone', async ({ page }) => {
    await open(page);
    const frame = await frameOf(page);
    const prevented = await frame.evaluate(() => new Promise<boolean>(resolve => {
      document.addEventListener('contextmenu', e => queueMicrotask(() => resolve(e.defaultPrevented)), { once: true });
      document.querySelector('p')!.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 40, clientY: 40 }));
    }));
    expect(prevented).toBe(false);
    await expect(bar(page)).toHaveCount(0);
  });

  test('H closes the bar on a highlight; chords and a held H do nothing; Escape drops a selection without highlighting', async ({ page }) => {
    await open(page);
    const frame = await frameOf(page);
    await selectRange(frame);
    for (const chord of ['Control+h', 'Meta+h', 'Alt+h', 'Control+e', 'Meta+e', 'Alt+e']) await page.keyboard.press(chord);
    await expect(bar(page)).toBeVisible();
    await page.keyboard.down('h');
    await expect(bar(page)).toHaveCount(0);
    await selectRange(frame, { paragraph: 2 });
    await page.keyboard.down('h'); // still held: a key repeat is not a second command
    await expect(bar(page)).toBeVisible();
    await page.keyboard.up('h');
    await page.keyboard.press('Escape');
    await expect(bar(page)).toHaveCount(0);
    await tapHighlight(page, frame);
    await expect(bar(page).getByRole('button', { name: 'Remove', exact: true })).toBeVisible();
    await page.keyboard.press('h');
    await expect(bar(page)).toHaveCount(0);
    await selectRange(frame, { paragraph: 1 });
    await expect(bar(page)).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(bar(page)).toHaveCount(0);
    await page.getByRole('button', { name: 'Reading controls', exact: true }).press('Enter');
    await page.getByRole('button', { name: 'Highlights', exact: true }).click();
    await expect(page.locator('.highlight .quote')).toHaveCount(1); // Escape created nothing
  });

  test('Remove on the bar and Delete in the map raise the same toast with Undo', async ({ page }) => {
    await open(page);
    const frame = await frameOf(page);
    await selectRange(frame);
    await highlightSelection(page);
    await tapHighlight(page, frame);
    await bar(page).getByRole('button', { name: 'Remove', exact: true }).click();
    await expect(bar(page)).toHaveCount(0);
    await expect(removedToast(page)).toHaveCount(1);
    await undo(page).click();
    await expect(removedToast(page)).toHaveCount(0);
    await page.getByRole('button', { name: 'Reading controls', exact: true }).press('Enter');
    await page.getByRole('button', { name: 'Highlights', exact: true }).click();
    await remove(page);
    await expect(removedToast(page)).toHaveCount(1);
    await expect(undo(page)).toBeVisible();
  });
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

const unionText = ('Paragraph 1. ' + sentence).slice(0, 35).trim();
const toastOf = (page: Page) => page.locator('.annotation-toast');

test('a selection that overlaps a highlight merges, and Undo restores it without a save', async ({ page }) => {
  await countStateWrites(page);
  await open(page);
  const frame = await frameOf(page);
  await selectRange(frame, { start: 0, end: 20 });
  await highlightSelection(page);
  await page.waitForTimeout(1000); // the first highlight is saved before the baseline is taken
  const baseline = await stateWrites(page);
  await selectRange(frame, { start: 15, end: 35 });
  await highlightSelection(page);
  await expect(toastOf(page)).toContainText(annotationStrings.highlightsMerged);
  await expect(undo(page)).toBeVisible();
  expect(await stateWrites(page)).toBe(baseline);
  await page.getByRole('button', { name: 'Reading controls', exact: true }).press('Enter');
  await page.getByRole('button', { name: 'Highlights', exact: true }).click();
  await expect(page.locator('.highlight .quote')).toHaveCount(1);
  await expect(page.locator('.highlight .quote')).toHaveText(unionText);
  await undo(page).click();
  await expect(page.locator('.highlight .quote')).toHaveText(('Paragraph 1. ' + sentence).slice(0, 20).trim());
  await page.waitForTimeout(500);
  expect(await stateWrites(page)).toBe(baseline); // Undo costs no save
  await page.getByRole('button', { name: 'Close', exact: true }).click();
  await selectRange(frame, { start: 15, end: 35 });
  await highlightSelection(page);
  await expect(toastOf(page)).toContainText(annotationStrings.highlightsMerged);
  await expect(toastOf(page)).toHaveCount(0, { timeout: 8000 }); // the toast ends after 6 s
  expect(await stateWrites(page)).toBe(baseline + 1);
  await page.reload();
  await page.getByRole('button', { name: /Input Fixture/ }).first().click();
  await frameOf(page);
  await page.getByRole('button', { name: 'Reading controls', exact: true }).press('Enter');
  await page.getByRole('button', { name: 'Highlights', exact: true }).click();
  await expect(page.locator('.highlight .quote')).toHaveCount(1);
  await expect(page.locator('.highlight .quote')).toHaveText(unionText);
});

test('a selection inside or identical to a highlight creates nothing and shows no toast', async ({ page }) => {
  await open(page);
  const frame = await frameOf(page);
  await selectRange(frame, { start: 0, end: 20 });
  await highlightSelection(page);
  for (const [start, end] of [[5, 10], [0, 20]]) {
    await selectRange(frame, { start, end });
    await highlightSelection(page);
    await expect(toastOf(page)).toHaveCount(0);
  }
  await page.getByRole('button', { name: 'Reading controls', exact: true }).press('Enter');
  await page.getByRole('button', { name: 'Highlights', exact: true }).click();
  await expect(page.locator('.highlight .quote')).toHaveCount(1);
});

test('a merge whose note would pass 200000 characters is refused and changes nothing', async ({ page }) => {
  await countStateWrites(page);
  await open(page);
  const frame = await frameOf(page);
  await selectRange(frame, { start: 0, end: 20 });
  await highlightSelection(page);
  await selectRange(frame, { start: 30, end: 50 });
  await highlightSelection(page);
  await page.getByRole('button', { name: 'Reading controls', exact: true }).press('Enter');
  await page.getByRole('button', { name: 'Highlights', exact: true }).click();
  const notes = page.getByLabel('Personal note');
  await notes.nth(0).fill('a'.repeat(100000));
  await notes.nth(1).fill('b'.repeat(99999)); // 100000 + 2 + 99999 = 200001
  await page.waitForTimeout(1000);
  const baseline = await stateWrites(page);
  await page.getByRole('button', { name: 'Close', exact: true }).click();
  await selectRange(frame, { start: 15, end: 35 });
  await highlightSelection(page);
  await expect(toastOf(page)).toHaveText(annotationStrings.notMerged['note-too-long']);
  await expect(undo(page)).toHaveCount(0);
  await page.waitForTimeout(500);
  expect(await stateWrites(page)).toBe(baseline);
  // The controls the map was opened from may still be up: only press Enter when they are not.
  if (!(await page.getByRole('button', { name: 'Highlights', exact: true }).count())) await page.getByRole('button', { name: 'Reading controls', exact: true }).press('Enter');
  await page.getByRole('button', { name: 'Highlights', exact: true }).click();
  await expect(page.locator('.highlight .quote')).toHaveCount(2);
});


// ---------------------------------------------------------------------------------------------
// Remove and Undo through the Selection bar and the book map (spec 7.2, FR-19 to FR-22, FR-34).
//
// What these specs cannot prove: the native layer is mocked out and the app runs in the browser
// preview, so "saved" means a write to the preview's IndexedDB store, counted through a wrapper on
// IDBObjectStore.put. Native persistence (SQLite, the reader lease), the sync outbox and the journal
// are not exercised here; the save failure is injected at that same preview write, and what it
// shows is the ReaderSession retry path, not a native error. A green run says nothing about Rust.
// ---------------------------------------------------------------------------------------------
const writes = (page: Page) => page.evaluate(() => (window as unknown as { __highlightChanges: number }).__highlightChanges);
const failNextStateWrite = (page: Page) => page.evaluate(() => { (window as unknown as { __stateFailures: number }).__stateFailures = 1; });
type StoredHighlight = { id: string; cfi: string; note: string };
/** The highlights of the stored reading state: what a reload would show. */
const storedHighlights = (page: Page) => page.evaluate(() => new Promise<StoredHighlight[]>((resolve, reject) => {
  const open = indexedDB.open('minima-poc');
  open.onerror = () => reject(open.error);
  open.onsuccess = () => {
    const request = open.result.transaction('states').objectStore('states').getAll();
    request.onerror = () => reject(request.error);
    request.onsuccess = () => {
      const stored = (request.result as { highlights?: StoredHighlight[] }[]).flatMap(state => state.highlights ?? [])
        .map(({ id, cfi, note }) => ({ id, cfi, note }));
      open.result.close();
      resolve(stored);
    };
  };
}));
/** Waits until the saves queued so far have landed, then reads both counters. */
async function settled(page: Page) {
  let last = -1;
  await expect.poll(async () => { const now = await stateWrites(page); const quiet = now === last; last = now; return quiet; }, { intervals: [300] }).toBe(true);
  return { writes: last, changes: await writes(page) };
}
const first = { paragraph: 0, start: 0, end: 20 };
// The second highlight sits lower on the page: a toast covers the first line, and a tap there would land on it.
const second = { paragraph: 2, start: 30, end: 50 };
const noteSheet = (page: Page) => page.getByRole('dialog', { name: 'Note' });
/** Creates a highlight through the bar and gives it a note in the sheet. */
async function highlightWithNote(page: Page, frame: Frame, range: typeof first, note: string) {
  await selectRange(frame, range);
  await selectionBar(page).getByRole('button', { name: 'Add note', exact: true }).click();
  await page.getByRole('textbox', { name: 'Note', exact: true }).fill(note);
  await noteSheet(page).getByRole('button', { name: 'Done', exact: true }).click();
  await expect(noteSheet(page)).toHaveCount(0);
}
/** A book with highlights "keep me" and "other", saved, and the counters read after the saves landed. */
async function prepare(page: Page, { both = true, secondRange = second } = {}) {
  await countStateWrites(page);
  await open(page);
  const frame = await frameOf(page);
  await highlightWithNote(page, frame, first, 'keep me');
  if (both) await highlightWithNote(page, frame, secondRange, 'other');
  const baseline = await settled(page);
  const stored = await storedHighlights(page);
  expect(stored).toHaveLength(both ? 2 : 1);
  return { frame, baseline, stored };
}
async function removeWithBar(page: Page, frame: Frame, range = first) {
  await tapHighlight(page, frame, range);
  await selectionBar(page).getByRole('button', { name: 'Remove', exact: true }).click();
  await expect(selectionBar(page)).toHaveCount(0);
}
const removedToast = (page: Page) => page.getByRole('status').filter({ hasText: annotationStrings.highlightRemoved });
const openMap = async (page: Page) => {
  await page.getByRole('button', { name: 'Reading controls', exact: true }).press('Enter');
  await page.getByRole('button', { name: 'Highlights', exact: true }).click();
};
async function reopenBook(page: Page) {
  await page.reload();
  await page.getByRole('button', { name: /Input Fixture/ }).first().click();
  await frameOf(page);
}

test.describe('Remove and Undo (spec 7.2)', () => {
  test('bar Remove closes the bar, hides the highlight and the toast offers Undo while nothing is saved', async ({ page }) => {
    const { frame, baseline, stored } = await prepare(page, { both: false });
    await removeWithBar(page, frame);
    await expect(removedToast(page)).toHaveCount(1);
    await expect(undo(page)).toBeVisible();
    await openMap(page);
    await expect(page.getByText('No highlights yet.')).toBeVisible(); // the map and the page share what is shown
    expect(await stateWrites(page)).toBe(baseline.writes);
    expect(await storedHighlights(page)).toEqual(stored); // storage still holds it while the toast shows
  });

  test('the removal is saved when the toast ends after 6 s, Undo is gone then, and a reload shows no highlight', async ({ page }) => {
    const { frame, baseline } = await prepare(page, { both: false });
    await removeWithBar(page, frame);
    await page.waitForTimeout(5000);
    await expect(undo(page)).toHaveCount(1); // still within the 6 s
    expect((await settled(page)).changes).toBe(baseline.changes);
    await expect(undo(page)).toHaveCount(0, { timeout: 3000 });
    await expect.poll(() => writes(page)).toBe(baseline.changes + 1);
    expect(await storedHighlights(page)).toEqual([]);
    await reopenBook(page);
    await openMap(page);
    await expect(page.getByText('No highlights yet.')).toBeVisible();
  });

  test('Undo brings back the same highlight with its range and note, costs no save and holds after a reload', async ({ page }) => {
    const { frame, baseline, stored } = await prepare(page, { both: false });
    await removeWithBar(page, frame);
    await undo(page).click();
    await expect(removedToast(page)).toHaveCount(0);
    expect(await stateWrites(page)).toBe(baseline.writes);
    await tapHighlight(page, frame, first); // the mark is back: a tap on it targets it again
    await expect(selectionBar(page).getByRole('button', { name: 'Remove', exact: true })).toBeVisible();
    await page.keyboard.press('Escape');
    // A page turn saves the reading position with the highlights as they now are in memory.
    await turns(page, () => tapAt(page, 0.95), 'forward');
    await expect.poll(() => storedHighlights(page)).toEqual(stored); // same id, range and note
    await reopenBook(page);
    await openMap(page);
    await expect(page.locator('.highlight .quote')).toHaveCount(1);
    await expect(page.getByLabel('Personal note')).toHaveValue('keep me');
  });

  test('after the 6 s have passed Undo is no longer offered', async ({ page }) => {
    const { frame } = await prepare(page, { both: false });
    await removeWithBar(page, frame);
    await expect(removedToast(page)).toHaveCount(0, { timeout: 8000 });
    await expect(undo(page)).toHaveCount(0);
  });

  test('Undo from the bar toast returns the focus to the reader surface', async ({ page }) => {
    const { frame } = await prepare(page, { both: false });
    await removeWithBar(page, frame);
    await expect(undo(page)).toBeFocused();
    await undo(page).click();
    await expect(page.locator('section.reader')).toBeFocused();
  });

  const triggers: { name: string; act: (page: Page) => Promise<void> }[] = [
    { name: 'a page turn', act: page => turns(page, () => tapAt(page, 0.95), 'forward') },
    { name: 'the export action', act: async page => {
      await openMap(page);
      await page.getByRole('button', { name: 'Export', exact: true }).click();
      const download = page.waitForEvent('download');
      await page.getByRole('button', { name: 'Export Markdown' }).click();
      await download;
    } },
    { name: 'a second removal', act: async page => { await removeWithBar(page, await frameOf(page), second); } },
    { name: 'a merge', act: async page => {
      await selectRange(await frameOf(page), { paragraph: 2, start: 45, end: 60 }); // overlaps the second highlight
      await highlightSelection(page);
    } },
    { name: 'pagehide', act: page => page.evaluate(() => { window.dispatchEvent(new Event('pagehide')); }) },
    { name: 'closing the book', act: async page => {
      await page.getByRole('button', { name: 'Reading controls', exact: true }).press('Enter');
      await page.getByRole('button', { name: 'Library', exact: true }).click();
    } },
  ];
  for (const { name, act } of triggers) {
    test(name + ' commits the pending removal once, while its toast is showing', async ({ page }) => {
      const { frame, baseline, stored } = await prepare(page);
      await removeWithBar(page, frame);
      expect(await stateWrites(page)).toBe(baseline.writes);
      await act(page);
      await expect.poll(() => writes(page)).toBe(baseline.changes + 1);
      expect((await settled(page)).changes).toBe(baseline.changes + 1); // once, not again
      expect(await storedHighlights(page)).toEqual(stored.filter(h => h.note !== 'keep me'));
      await expect(removedToast(page)).toHaveCount(name === 'a second removal' ? 1 : 0); // one toast, for the second
    });
  }

  test('pagehide commits the removal and a reload shows it gone', async ({ page }) => {
    const { frame, stored } = await prepare(page);
    await removeWithBar(page, frame);
    await page.evaluate(() => { window.dispatchEvent(new Event('pagehide')); });
    await expect.poll(() => storedHighlights(page)).toEqual(stored.filter(h => h.note !== 'keep me'));
    await reopenBook(page);
    await openMap(page);
    await expect(page.locator('.highlight .quote')).toHaveCount(1);
    await expect(page.getByLabel('Personal note')).toHaveValue('other');
  });

  test('a merge pending when a removal starts is committed once and the removal toast replaces it', async ({ page }) => {
    const { frame, baseline } = await prepare(page);
    await selectRange(frame, { paragraph: 0, start: 15, end: 25 }); // overlaps the first highlight
    await highlightSelection(page);
    await expect(toastOf(page)).toContainText(annotationStrings.highlightsMerged);
    expect(await stateWrites(page)).toBe(baseline.writes);
    await removeWithBar(page, frame, second);
    await expect(removedToast(page)).toHaveCount(1);
    await expect(toastOf(page)).toHaveCount(1);
    await expect.poll(() => writes(page)).toBe(baseline.changes + 1); // the merge was saved once
    expect((await storedHighlights(page)).map(h => h.note)).toContain('other'); // the removal is still pending
  });

  for (const route of ['the bar Remove', 'the map Delete'] as const) {
    test(route + ' raises the same toast and Undo, hides and restores the card, and saves once at commit', async ({ page }) => {
      const { frame, baseline } = await prepare(page, { both: false });
      if (route === 'the bar Remove') { await removeWithBar(page, frame); await openMap(page); }
      else { await openMap(page); await remove(page); }
      await expect(removedToast(page)).toHaveText(new RegExp('^\\s*' + annotationStrings.highlightRemoved + '\\s*' + annotationStrings.undo + '\\s*$'));
      await expect(page.locator('.highlight .quote')).toHaveCount(0);
      expect(await stateWrites(page)).toBe(baseline.writes);
      await undo(page).click();
      await expect(page.locator('.highlight .quote')).toHaveCount(1);
      expect(await stateWrites(page)).toBe(baseline.writes); // Undo costs no save
      await remove(page);
      await expect(removedToast(page)).toHaveCount(0, { timeout: 8000 });
      await expect.poll(() => writes(page)).toBe(baseline.changes + 1);
      expect((await settled(page)).changes).toBe(baseline.changes + 1);
    });
  }

  test('a failed save of the commit shows the banner and Retry resubmits a snapshot without the removed highlight', async ({ page }) => {
    const { frame, stored } = await prepare(page);
    await removeWithBar(page, frame);
    await failNextStateWrite(page);
    await page.evaluate(() => { window.dispatchEvent(new Event('pagehide')); });
    const banner = page.getByRole('alert').filter({ hasText: 'Reading position could not be saved.' });
    await expect(banner).toBeVisible();
    expect(await storedHighlights(page)).toEqual(stored); // nothing reached the store
    await banner.getByRole('button', { name: 'Retry', exact: true }).click();
    await expect(banner).toHaveCount(0);
    await expect.poll(() => storedHighlights(page)).toEqual(stored.filter(h => h.note !== 'keep me'));
  });

  test('a failed save of a merge shows the banner and Retry resubmits the merged highlight', async ({ page }) => {
    const { frame } = await prepare(page, { secondRange: { paragraph: 0, start: 30, end: 50 } });
    await selectRange(frame, { paragraph: 0, start: 15, end: 35 }); // bridges both highlights
    await highlightSelection(page);
    await expect(toastOf(page)).toContainText(annotationStrings.highlightsMerged);
    await failNextStateWrite(page);
    await page.evaluate(() => { window.dispatchEvent(new Event('pagehide')); });
    const banner = page.getByRole('alert').filter({ hasText: 'Reading position could not be saved.' });
    await expect(banner).toBeVisible();
    expect(await storedHighlights(page)).toHaveLength(2);
    await banner.getByRole('button', { name: 'Retry', exact: true }).click();
    await expect(banner).toHaveCount(0);
    await expect.poll(async () => (await storedHighlights(page)).length).toBe(1);
  });
});
