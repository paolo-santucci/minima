/* SPDX-License-Identifier: MPL-2.0 */
// Wiring of the note sheet in App.svelte (spec 4.3 step 4): Add note, Edit note, the N key, saving
// without Done and saving on the way out. The fuller flows live in the annotation-bar spec.
import { test, expect, type Page, type Frame } from '@playwright/test';
import { zipSync, strToU8 } from 'fflate';
import { highlightSelection, readNote, selectionBar, selectRange, tapHighlight } from './support/annotation';

const sentence = 'The quiet reader turns another page and finds the story waiting exactly where it was left. ';
const fixture = () => Buffer.from(zipSync({
  mimetype: [strToU8('application/epub+zip'), { level: 0 }],
  'META-INF/container.xml': strToU8('<container xmlns="urn:oasis:names:tc:opendocument:xmlns:container" version="1.0"><rootfiles><rootfile full-path="book.opf" media-type="application/oebps-package+xml"/></rootfiles></container>'),
  'book.opf': strToU8('<package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="id"><metadata xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:identifier id="id">urn:uuid:minima-note-sheet</dc:identifier><dc:title>Note Fixture</dc:title><dc:language>en</dc:language></metadata><manifest><item id="one" href="one.xhtml" media-type="application/xhtml+xml"/></manifest><spine><itemref idref="one"/></spine></package>'),
  'one.xhtml': strToU8('<html xmlns="http://www.w3.org/1999/xhtml"><head><title>One</title></head><body>' +
    Array.from({ length: 20 }, (_, i) => '<p>Paragraph ' + (i + 1) + '. ' + sentence.repeat(3) + '</p>').join('') + '</body></html>'),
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
/** The notes of the newest saved state, in order. */
const savedNotes = (page: Page): Promise<string[]> => page.evaluate(() => {
  const find = (value: unknown): { note: string }[] | undefined => {
    if (!value || typeof value !== 'object') return undefined;
    const record = value as Record<string, unknown>;
    if (Array.isArray(record.highlights)) return record.highlights as { note: string }[];
    for (const inner of Object.values(record)) { const hit = find(inner); if (hit) return hit; }
    return undefined;
  };
  return (find((window as unknown as { __lastState: unknown }).__lastState) ?? []).map(h => h.note);
});

async function open(page: Page) {
  await recordStateWrites(page);
  await page.goto('/');
  await page.locator('input[type=file]').setInputFiles({ name: 'note.epub', mimeType: 'application/epub+zip', buffer: fixture() });
  await frameOf(page);
  await expect(page.getByRole('button', { name: /min left in chapter/ })).toBeVisible();
  await page.evaluate(() => document.fonts.ready);
}
const noteField = (page: Page) => page.getByRole('textbox', { name: 'Note', exact: true });
const sheet = (page: Page) => page.getByRole('dialog', { name: 'Note' });

async function addNote(page: Page) {
  await selectRange(await frameOf(page), { paragraph: 0, start: 0, end: 30 });
  await selectionBar(page).getByRole('button', { name: 'Add note', exact: true }).click();
  await expect(sheet(page)).toBeVisible();
}

test.describe('note sheet wiring', () => {
  test('Add note creates the highlight and opens a focused note field with Done', async ({ page }) => {
    await open(page);
    await addNote(page);
    await expect(noteField(page)).toBeFocused();
    await expect(sheet(page).getByRole('button', { name: 'Done', exact: true })).toBeVisible();
    await expect.poll(() => savedNotes(page)).toEqual(['']);
  });

  test('typing is saved after 500 ms without pressing Done', async ({ page }) => {
    await page.clock.install();
    await open(page);
    await addNote(page);
    await noteField(page).pressSequentially('abc');
    await page.clock.runFor(600);
    await expect.poll(() => savedNotes(page)).toEqual(['abc']);
    await expect(sheet(page)).toBeVisible();
  });

  test('Edit note opens prefilled and Done with no change saves nothing', async ({ page }) => {
    await open(page);
    await addNote(page);
    await noteField(page).fill('x');
    await sheet(page).getByRole('button', { name: 'Done', exact: true }).click();
    await expect.poll(() => savedNotes(page)).toEqual(['x']);
    const frame = await frameOf(page);
    await tapHighlight(page, frame, { paragraph: 0, start: 0, end: 30 });
    await selectionBar(page).getByRole('button', { name: 'Edit note', exact: true }).click();
    expect(await readNote(page)).toBe('x');
    const before = await stateWrites(page);
    await sheet(page).getByRole('button', { name: 'Done', exact: true }).click();
    await expect(sheet(page)).toHaveCount(0);
    expect(await stateWrites(page)).toBe(before);
  });

  test('a cleared or whitespace-only note is stored as empty and the highlight stays', async ({ page }) => {
    await open(page);
    await addNote(page);
    await noteField(page).fill(' \n  \n');
    await sheet(page).getByRole('button', { name: 'Done', exact: true }).click();
    await expect.poll(() => savedNotes(page)).toEqual(['']);
    // Still rendered: a tap on it targets it, and with no note the bar offers Add note.
    await tapHighlight(page, await frameOf(page), { paragraph: 0, start: 0, end: 30 });
    await expect(selectionBar(page).getByRole('button', { name: 'Add note', exact: true })).toBeVisible();
  });

  test('Escape closes the sheet first, saving the note, and the bar stays closed', async ({ page }) => {
    await open(page);
    await addNote(page);
    await noteField(page).fill('kept');
    await page.keyboard.press('Escape');
    await expect(sheet(page)).toHaveCount(0);
    await expect.poll(() => savedNotes(page)).toEqual(['kept']);
    await expect(selectionBar(page)).toHaveCount(0);
    await expect(page.locator('section.reader')).toBeFocused();
  });

  test('N on a selection opens the sheet and the letters h, n, e are typed, not acted on', async ({ page }) => {
    await open(page);
    await selectRange(await frameOf(page), { paragraph: 0, start: 0, end: 30 });
    await expect(selectionBar(page)).toBeVisible();
    await page.keyboard.press('n');
    await expect(sheet(page)).toBeVisible();
    await expect(noteField(page)).toBeFocused();
    await page.keyboard.type('hne');
    expect(await readNote(page)).toBe('hne');
    await expect(selectionBar(page)).toHaveCount(0);
  });

  test('pagehide saves an unsaved draft', async ({ page }) => {
    await open(page);
    await addNote(page);
    await noteField(page).fill('draft');
    await page.evaluate(() => window.dispatchEvent(new Event('pagehide')));
    await expect.poll(() => savedNotes(page)).toEqual(['draft']);
  });
});
