/* SPDX-License-Identifier: MPL-2.0 */
// End-to-end merge flows of the annotation bar (spec sp-20261224 §7.2, "Merge flows"): a highlight
// that overlaps or touches others becomes one, with a toast, an Undo and a save that waits for the
// toast. What these specs CANNOT prove: the app runs in the browser preview, so the store is
// IndexedDB and the native layer is not there. Native persistence (SQLite), the sync outbox and the
// journal capture are not exercised; "no sync operation" is checked through its proxy only, a counter
// on the preview store's write that records every save which changes the highlights. Conflicted
// highlights (two journal heads) and a combined range over the CFI cap cannot be produced in the
// preview and are covered by the unit tests of highlight-merge.
import { test, expect, type Page, type Frame } from '@playwright/test';
import { zipSync, strToU8 } from 'fflate';
import { annotationStrings } from '../src/lib/strings';
import { awaitCommitted, highlightSelection, selectionBar, tapHighlight, trackCommits, type TextRange } from './support/annotation';

test.use({ viewport: { width: 390, height: 844 } });

/** One section of short paragraphs, and a second section with the same first paragraph. */
// The spacer keeps the text off the top of the page. Without it a bar click leaves the mouse where the
// toast then appears, and a hovered toast waits instead of ending (the commit tests); and the reopened
// stale-CFI test raises a TypeError from chapter-time.ts (reported, not fixed here).
const SPACER = '<div style="height:380px"></div>';
const P0 = 'abcdef ghi jklmno pqrstu vwxyz.';
const fixture = () => Buffer.from(zipSync({
  mimetype: [strToU8('application/epub+zip'), { level: 0 }],
  'META-INF/container.xml': strToU8('<container xmlns="urn:oasis:names:tc:opendocument:xmlns:container" version="1.0"><rootfiles><rootfile full-path="book.opf" media-type="application/oebps-package+xml"/></rootfiles></container>'),
  'book.opf': strToU8('<package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="id"><metadata xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:identifier id="id">urn:uuid:minima-merge</dc:identifier><dc:title>Merge Fixture</dc:title><dc:language>en</dc:language></metadata><manifest><item id="one" href="one.xhtml" media-type="application/xhtml+xml"/><item id="two" href="two.xhtml" media-type="application/xhtml+xml"/></manifest><spine><itemref idref="one"/><itemref idref="two"/></spine></package>'),
  'one.xhtml': strToU8('<html xmlns="http://www.w3.org/1999/xhtml"><head><title>One</title></head><body><h1>Section one</h1>' + SPACER + '<p>' + P0 + '</p><p>one <em>two three</em> four five six.</p><p>Far away passage that stays alone.</p></body></html>'),
  'two.xhtml': strToU8('<html xmlns="http://www.w3.org/1999/xhtml"><head><title>Two</title></head><body><h1>Section two</h1>' + SPACER + '<p>' + P0 + '</p></body></html>'),
}));

// Character runs of the first paragraph (indices into P0).
const A: TextRange = { paragraph: 0, start: 0, end: 6 };    // abcdef
const B: TextRange = { paragraph: 0, start: 11, end: 17 };  // jklmno
const C: TextRange = { paragraph: 0, start: 18, end: 24 };  // pqrstu
const FAR: TextRange = { paragraph: 2, start: 0, end: 8 };  // Far away

interface Saved { id: string; cfi: string; text: string; note: string; section: number; createdAt: string }

async function frameOf(page: Page, title = 'Section one', timeout = 15000): Promise<Frame> {
  let found: Frame | undefined;
  await expect.poll(async () => {
    for (const frame of page.frames()) {
      if (frame === page.mainFrame()) continue;
      try { if (await frame.locator('h1', { hasText: title }).isVisible()) { found = frame; return true; } } catch { /* replaced */ }
    }
    return false;
  }, { timeout }).toBe(true);
  return found!;
}

/**
 * Turns to the section titled `title` with a key. The engine drops a turn asked for while the previous
 * one is still settling (the same contract reader-input.spec.ts notes), and a key pressed in that
 * window leaves the page where it was, so the press is repeated until the section shows. A dropped
 * press changes nothing; at either end of the book an extra press is a no-op.
 */
async function turnTo(page: Page, key: 'ArrowLeft' | 'ArrowRight', title: string) {
  await expect(async () => {
    await page.keyboard.press(key);
    await frameOf(page, title, 1500);
  }).toPass({ timeout: 15000 });
}

/**
 * Records every write to the preview's reading-state store that changes the highlights, and the
 * newest highlights written. The last written value survives a reload through localStorage so that a
 * reload does not count its own first write as a change.
 */
const recordWrites = (page: Page) => page.addInitScript(() => {
  const w = window as unknown as { __hlWrites: number; __saved: unknown };
  w.__hlWrites = 0; w.__saved = null;
  let last = localStorage.getItem('__hl') ?? '[]';
  const find = (value: unknown): unknown[] | undefined => {
    if (!value || typeof value !== 'object') return undefined;
    const record = value as Record<string, unknown>;
    if (Array.isArray(record.highlights)) return record.highlights;
    for (const inner of Object.values(record)) { const hit = find(inner); if (hit) return hit; }
    return undefined;
  };
  const put = IDBObjectStore.prototype.put;
  IDBObjectStore.prototype.put = function (this: IDBObjectStore, ...args: Parameters<IDBObjectStore['put']>) {
    if (this.name === 'states') {
      const items = find(args[0]) ?? [];
      const json = JSON.stringify(items);
      if (json !== last) { w.__hlWrites++; last = json; localStorage.setItem('__hl', json); }
      w.__saved = structuredClone(items);
    }
    return put.apply(this, args);
  };
});
const writes = (page: Page) => page.evaluate(() => (window as unknown as { __hlWrites: number }).__hlWrites);
const saved = (page: Page) => page.evaluate(() => (window as unknown as { __saved: Saved[] | null }).__saved) as Promise<Saved[] | null>;
const savedAs = async (page: Page, text: string) => (await saved(page))?.find(h => h.text === text);

async function open(page: Page) {
  await recordWrites(page);
  await trackCommits(page);
  await page.goto('/');
  await page.locator('input[type=file]').setInputFiles({ name: 'merge.epub', mimeType: 'application/epub+zip', buffer: fixture() });
  await frameOf(page);
  await expect(page.getByRole('button', { name: /min left in chapter|End of chapter|Chapter time unavailable/ })).toBeVisible();
  await page.evaluate(() => document.fonts.ready);
}

/** Selects a run of characters of a paragraph's text, across inline elements; `backward` drags from the end. */
async function select(frame: Frame, { paragraph = 0, start = 0, end = 6 }: TextRange, backward = false) {
  await frame.evaluate(({ paragraph, start, end, backward }) => {
    const nodes: Text[] = [];
    const walker = document.createTreeWalker(document.querySelectorAll('p')[paragraph]!, NodeFilter.SHOW_TEXT);
    for (let n = walker.nextNode(); n; n = walker.nextNode()) nodes.push(n as Text);
    // A start on a node boundary belongs to the node that follows, an end to the node that precedes.
    const point = (at: number, isStart: boolean): [Text, number] => {
      let before = 0;
      for (const node of nodes) {
        const length = node.length;
        if (isStart ? at < before + length : at <= before + length) return [node, at - before];
        before += length;
      }
      throw new Error('offset beyond the paragraph');
    };
    const [startNode, startOffset] = point(start, true);
    const [endNode, endOffset] = point(end, false);
    const selection = document.getSelection()!;
    selection.removeAllRanges();
    if (backward) selection.setBaseAndExtent(endNode, endOffset, startNode, startOffset);
    else selection.setBaseAndExtent(startNode, startOffset, endNode, endOffset);
    document.dispatchEvent(new Event('selectionchange'));
  }, { paragraph, start, end, backward });
  await expect(selectionBar(frame.page())).toBeVisible();
}

const noteField = (page: Page) => page.getByRole('textbox', { name: 'Note', exact: true });
const sheet = (page: Page) => page.getByRole('dialog', { name: 'Note' });
const done = (page: Page) => sheet(page).getByRole('button', { name: 'Done', exact: true });
const toast = (page: Page) => page.locator('.annotation-toast');
const undo = (page: Page) => page.getByRole('button', { name: 'Undo', exact: true });

/** Highlights a run through the bar, optionally with a note typed in the sheet, and waits for the save. */
async function mark(page: Page, range: TextRange, note = '', section = 'Section one') {
  const frame = await frameOf(page, section);
  const before = (await saved(page))?.length ?? 0;
  await select(frame, range);
  if (!note) await highlightSelection(page);
  else {
    await selectionBar(page).getByRole('button', { name: 'Add note', exact: true }).click();
    await noteField(page).fill(note);
    await done(page).click();
    await expect(sheet(page)).toHaveCount(0);
  }
  await expect.poll(async () => (await saved(page))?.length ?? 0).toBe(before + 1);
  if (note) await expect.poll(async () => (await saved(page))?.some(h => h.note === note)).toBe(true);
}

/** Reads the highlight cards of the book map: their quotes and notes. The map is closed again. */
async function cards(page: Page): Promise<{ quotes: string[]; notes: string[] }> {
  const entry = page.getByRole('button', { name: 'Highlights', exact: true });
  // Closing the map can leave the controls menu open; pressing Enter again would close it.
  if (!(await entry.isVisible())) await page.getByRole('button', { name: 'Reading controls', exact: true }).press('Enter');
  await entry.click();
  await expect(page.locator('.highlight .quote, :text("No highlights yet.")').first()).toBeVisible();
  const quotes = (await page.locator('.highlight .passage').allTextContents()).map(q => q.replace(/[“”"]/g, '').trim());
  const notes = await page.locator('.highlight').evaluateAll(all => all.map(card => card.querySelector('.note')?.textContent ?? ''));
  await page.keyboard.press('Escape');
  await expect(page.locator('.highlight .quote, :text("No highlights yet.")')).toHaveCount(0);
  return { quotes, notes };
}

/** Leaves the book, rewrites the stored highlights by their text, and opens the book again. */
async function reopen(page: Page, patches: Record<string, Partial<Saved>> = {}) {
  await awaitCommitted(page); // a hook on put sees the write issued, and leaving the page would drop it before it commits
  await page.goto('/');
  await expect(page.getByRole('button', { name: /Merge Fixture/ }).first()).toBeVisible();
  await page.evaluate(patches => new Promise<void>((resolve, reject) => {
    const request = indexedDB.open('minima-poc');
    request.onerror = () => reject(request.error);
    request.onsuccess = () => {
      const transaction = request.result.transaction('states', 'readwrite');
      const store = transaction.objectStore('states');
      const all = store.getAll();
      all.onsuccess = () => {
        const state = all.result[0];
        state.highlights = state.highlights.map((h: Saved) => ({ ...h, ...patches[h.text] }));
        localStorage.setItem('__hl', JSON.stringify(state.highlights));
        store.put(state);
      };
      transaction.oncomplete = () => { request.result.close(); resolve(); };
    };
  }), patches);
  await page.reload();
  await page.getByRole('button', { name: /Merge Fixture/ }).first().click();
  await frameOf(page);
  await expect(page.getByRole('button', { name: /min left in chapter|End of chapter|Chapter time unavailable/ })).toBeVisible();
}

/** Merges by selecting `range` over the existing highlights; the toast and its Undo then wait. */
async function highlightOver(page: Page, range: TextRange, backward = false, section = 'Section one') {
  await select(await frameOf(page, section), range, backward);
  await highlightSelection(page);
}

test.describe('overlap, touch and gap', () => {
  test('a selection overlapping a highlight leaves one highlight, one card and the merged toast', async ({ page }) => {
    await open(page);
    await mark(page, A);
    await highlightOver(page, { paragraph: 0, start: 3, end: 10 });
    await expect(toast(page).getByText(annotationStrings.highlightsMerged)).toBeVisible();
    await expect(undo(page)).toBeVisible();
    expect((await cards(page)).quotes).toEqual(['abcdef ghi']);
  });

  test('a merge saves nothing while its toast shows', async ({ page }) => {
    await open(page);
    await mark(page, A);
    const before = await writes(page);
    await highlightOver(page, { paragraph: 0, start: 3, end: 10 });
    await expect(undo(page)).toBeVisible();
    expect(await writes(page)).toBe(before);
  });

  test('a highlight ending exactly where the selection starts is merged with it', async ({ page }) => {
    await open(page);
    await mark(page, A);
    await highlightOver(page, { paragraph: 0, start: 6, end: 10 });
    expect((await cards(page)).quotes).toEqual(['abcdef ghi']);
  });

  test('a highlight one character before the selection is not merged', async ({ page }) => {
    await open(page);
    await mark(page, A);
    await mark(page, { paragraph: 0, start: 7, end: 10 });
    await expect(toast(page)).toHaveCount(0);
    expect((await cards(page)).quotes).toEqual(['abcdef', 'ghi']);
  });

  test('a highlight ending an inline element is merged with a selection starting right after it', async ({ page }) => {
    await open(page);
    await mark(page, { paragraph: 1, start: 0, end: 13 }); // "one two three", the end of the <em>
    await highlightOver(page, { paragraph: 1, start: 13, end: 18 });
    await expect(toast(page).getByText(annotationStrings.highlightsMerged)).toBeVisible();
    expect((await cards(page)).quotes).toEqual(['one two three four']);
  });

  test('a backward drag over a highlight merges like the forward one', async ({ page }) => {
    await open(page);
    await mark(page, A);
    await highlightOver(page, { paragraph: 0, start: 3, end: 10 }, true);
    expect((await cards(page)).quotes).toEqual(['abcdef ghi']);
  });
});

test.describe('inside and equal', () => {
  test('a selection inside a highlight creates nothing, shows no toast and changes no save', async ({ page }) => {
    await open(page);
    await mark(page, { paragraph: 0, start: 0, end: 10 });
    const before = await writes(page);
    await highlightOver(page, { paragraph: 0, start: 3, end: 6 });
    await expect(toast(page)).toHaveCount(0);
    expect((await cards(page)).quotes).toEqual(['abcdef ghi']);
    expect(await writes(page)).toBe(before);
  });

  test('the identical range keeps the highlight, its id and its note', async ({ page }) => {
    await open(page);
    await mark(page, A, 'keep');
    const original = (await saved(page))![0];
    await highlightOver(page, A);
    await expect(toast(page)).toHaveCount(0);
    expect((await saved(page))).toEqual([original]);
  });
});

test.describe('merging several highlights', () => {
  test('a selection bridging two highlights merges all three into one', async ({ page }) => {
    await open(page);
    await mark(page, A);
    await mark(page, B);
    await highlightOver(page, { paragraph: 0, start: 5, end: 12 });
    await expect(toast(page).getByText(annotationStrings.highlightsMerged)).toBeVisible();
    expect((await cards(page)).quotes).toEqual(['abcdef ghi jklmno']);
  });

  test('Undo of a three-way merge brings back every highlight with its id and note, and saves nothing', async ({ page }) => {
    await open(page);
    await mark(page, A, 'a');
    await mark(page, B, 'b');
    await mark(page, C, 'c');
    const originals = await saved(page);
    const before = await writes(page);
    await highlightOver(page, { paragraph: 0, start: 4, end: 20 });
    await expect(undo(page)).toBeVisible();
    expect((await cards(page)).quotes).toEqual(['abcdef ghi jklmno pqrstu']);
    await undo(page).click();
    await expect(toast(page)).toHaveCount(0);
    expect(await cards(page)).toEqual({ quotes: ['abcdef', 'jklmno', 'pqrstu'], notes: ['a', 'b', 'c'] });
    expect(await writes(page)).toBe(before);
    expect(await saved(page)).toEqual(originals);
  });

  test('after Undo the originals persist across a reload', async ({ page }) => {
    await open(page);
    await mark(page, A);
    await highlightOver(page, { paragraph: 0, start: 3, end: 10 });
    await undo(page).click();
    await reopen(page);
    expect((await cards(page)).quotes).toEqual(['abcdef']);
  });

  test('after Undo the original mark is on the page again', async ({ page }) => {
    await open(page);
    await mark(page, A);
    await highlightOver(page, { paragraph: 0, start: 3, end: 10 });
    await undo(page).click();
    await tapHighlight(page, await frameOf(page), A);
    await expect(selectionBar(page).getByRole('button', { name: 'Remove', exact: true })).toBeVisible();
  });
});

test.describe('the merged note', () => {
  test('notes are joined in document order and the earliest-created highlight survives', async ({ page }) => {
    await open(page);
    await mark(page, B, 'B'); // created first, later in the text
    await mark(page, A, 'A');
    const survivor = (await savedAs(page, 'jklmno'))!.id;
    await highlightOver(page, { paragraph: 0, start: 5, end: 12 });
    expect((await cards(page)).notes).toEqual(['A\n\nB']);
    await page.evaluate(() => window.dispatchEvent(new Event('pagehide')));
    await expect.poll(async () => (await saved(page))?.map(h => [h.id, h.note])).toEqual([[survivor, 'A\n\nB']]);
  });

  test('a highlight without a note adds nothing to the merged note', async ({ page }) => {
    await open(page);
    await mark(page, A, 'A');
    await mark(page, B);
    await highlightOver(page, { paragraph: 0, start: 5, end: 12 });
    expect((await cards(page)).notes).toEqual(['A']);
  });

  test('markup in two notes is shown as text and runs nothing', async ({ page }) => {
    await open(page);
    await mark(page, A, 'plain');
    await mark(page, B, 'plain');
    await reopen(page, { abcdef: { note: '<b>x</b>' }, jklmno: { note: '<img src=x onerror="window.__x=1">' } });
    await highlightOver(page, { paragraph: 0, start: 5, end: 12 });
    expect((await cards(page)).notes).toEqual(['<b>x</b>\n\n<img src=x onerror="window.__x=1">']);
    expect(await page.evaluate(() => (window as unknown as { __x?: number }).__x)).toBeUndefined();
  });
});

/** Two highlights whose notes, seeded through the stored state, join to exactly `length` characters. */
async function seedNotesJoiningTo(page: Page, length: number) {
  await mark(page, A, 'x');
  await mark(page, B, 'y');
  const half = Math.floor((length - 2) / 2); // the joined note carries a two-character separator
  await reopen(page, { abcdef: { note: 'a'.repeat(half) }, jklmno: { note: 'b'.repeat(length - 2 - half) } });
}
const refusalToast = (page: Page, reason: keyof typeof annotationStrings.notMerged) =>
  toast(page).getByText(annotationStrings.notMerged[reason], { exact: true });

test.describe('commit', () => {
  test('the merge is saved once when the toast ends, with the survivor id and the joined note', async ({ page }) => {
    await page.clock.install();
    await open(page);
    await mark(page, B, 'B');
    await mark(page, A, 'A');
    const survivor = (await savedAs(page, 'jklmno'))!.id;
    const before = await writes(page);
    await highlightOver(page, { paragraph: 0, start: 5, end: 12 });
    expect(await writes(page)).toBe(before);
    await page.clock.runFor(6100);
    await expect(toast(page)).toHaveCount(0);
    await expect.poll(() => writes(page)).toBe(before + 1);
    expect((await saved(page))!.map(h => [h.id, h.text, h.note])).toEqual([[survivor, 'abcdef ghi jklmno', 'A\n\nB']]);
  });

  test('the committed merge is still one highlight after a reload', async ({ page }) => {
    await page.clock.install();
    await open(page);
    await mark(page, A);
    await highlightOver(page, { paragraph: 0, start: 3, end: 10 });
    await page.clock.runFor(6100);
    await expect.poll(async () => (await saved(page))?.map(h => h.text)).toEqual(['abcdef ghi']);
    await reopen(page);
    expect((await cards(page)).quotes).toEqual(['abcdef ghi']);
  });

  test('pagehide during the toast commits the merge once', async ({ page }) => {
    await page.clock.install();
    await open(page);
    await mark(page, A);
    const before = await writes(page);
    await highlightOver(page, { paragraph: 0, start: 3, end: 10 });
    await page.evaluate(() => window.dispatchEvent(new Event('pagehide')));
    await expect.poll(() => writes(page)).toBe(before + 1);
    await page.clock.runFor(6100);
    expect(await writes(page)).toBe(before + 1);
  });

  test('a merge made while a removal toast shows commits the removal once and replaces the toast', async ({ page }) => {
    await open(page);
    await mark(page, A);
    await mark(page, FAR);
    await tapHighlight(page, await frameOf(page), FAR);
    await selectionBar(page).getByRole('button', { name: 'Remove', exact: true }).click();
    await expect(toast(page).getByText(annotationStrings.highlightRemoved)).toBeVisible();
    const before = await writes(page);
    await highlightOver(page, { paragraph: 0, start: 3, end: 10 });
    await expect(toast(page).getByText(annotationStrings.highlightsMerged)).toBeVisible();
    await expect.poll(() => writes(page)).toBe(before + 1);
    expect((await saved(page))!.map(h => h.text)).toEqual(['abcdef']);
  });

  test('a selection that only creates a highlight leaves the pending removal pending', async ({ page }) => {
    await open(page);
    await mark(page, FAR);
    await tapHighlight(page, await frameOf(page), FAR);
    await selectionBar(page).getByRole('button', { name: 'Remove', exact: true }).click();
    await mark(page, { paragraph: 1, start: 0, end: 3 });
    await expect(toast(page).getByText(annotationStrings.highlightRemoved)).toBeVisible();
    expect((await saved(page))!.map(h => h.text)).toContain('Far away');
  });
});

test.describe('the note sheet over a merge', () => {
  test('N on an overlapping selection merges, opens the sheet on the joined note and keeps Undo after Done', async ({ page }) => {
    await open(page);
    await mark(page, A, 'A');
    const before = await writes(page);
    await select(await frameOf(page), { paragraph: 0, start: 3, end: 10 });
    await page.keyboard.press('n');
    await expect(sheet(page)).toBeVisible();
    await expect(noteField(page)).toHaveValue('A');
    await done(page).click();
    await expect(sheet(page)).toHaveCount(0);
    await expect(toast(page).getByText(annotationStrings.highlightsMerged)).toBeVisible();
    await expect(undo(page)).toBeVisible();
    expect(await writes(page)).toBe(before);
  });

  test('the first saved note change commits the merge and Undo is no longer offered', async ({ page }) => {
    await page.clock.install();
    await open(page);
    await mark(page, A, 'A');
    await select(await frameOf(page), { paragraph: 0, start: 3, end: 10 });
    await selectionBar(page).getByRole('button', { name: 'Add note', exact: true }).click();
    await noteField(page).fill('A more');
    await page.clock.runFor(600);
    await expect.poll(async () => (await saved(page))?.map(h => [h.text, h.note])).toEqual([['abcdef ghi', 'A more']]);
    await expect(undo(page)).toHaveCount(0);
  });

  test('Remove on a pending survivor commits the merge first and then shows the removal toast', async ({ page }) => {
    await open(page);
    await mark(page, A);
    const before = await writes(page);
    await highlightOver(page, { paragraph: 0, start: 3, end: 10 });
    await tapHighlight(page, await frameOf(page), { paragraph: 0, start: 0, end: 10 });
    await selectionBar(page).getByRole('button', { name: 'Remove', exact: true }).click();
    await expect(toast(page).getByText(annotationStrings.highlightRemoved)).toBeVisible();
    await expect.poll(() => writes(page)).toBe(before + 1);
    expect((await saved(page))!.map(h => h.text)).toEqual(['abcdef ghi']);
  });
});

test.describe('refusals', () => {
  test('a joined note over 200000 characters refuses the merge: nothing changes and the toast has no action', async ({ page }) => {
    await open(page);
    await seedNotesJoiningTo(page, 200001);
    await highlightOver(page, { paragraph: 0, start: 5, end: 12 });
    await expect(refusalToast(page, 'note-too-long')).toBeVisible();
    await expect(toast(page).getByRole('button')).toHaveCount(0);
    expect((await cards(page)).quotes).toEqual(['abcdef', 'jklmno']);
    expect(await writes(page)).toBe(0);
  });

  test('a joined note of exactly 200000 characters is merged', async ({ page }) => {
    await open(page);
    await seedNotesJoiningTo(page, 200000);
    await highlightOver(page, { paragraph: 0, start: 5, end: 12 });
    await expect(toast(page).getByText(annotationStrings.highlightsMerged)).toBeVisible();
    expect((await cards(page)).quotes).toEqual(['abcdef ghi jklmno']);
  });

  test('a refusal ends with a tap elsewhere on the page', async ({ page }) => {
    await open(page);
    await seedNotesJoiningTo(page, 200001);
    await highlightOver(page, { paragraph: 0, start: 5, end: 12 });
    await expect(refusalToast(page, 'note-too-long')).toBeVisible();
    await page.mouse.click(195, 520);
    await expect(toast(page)).toHaveCount(0);
  });

  test('a refusal ends with a page turn', async ({ page }) => {
    await open(page);
    await seedNotesJoiningTo(page, 200001);
    await highlightOver(page, { paragraph: 0, start: 5, end: 12 });
    await expect(refusalToast(page, 'note-too-long')).toBeVisible();
    await page.keyboard.press('ArrowRight');
    await expect(toast(page)).toHaveCount(0);
  });

  test('a refusal ends after 6 seconds', async ({ page }) => {
    await page.clock.install();
    await open(page);
    await seedNotesJoiningTo(page, 200001);
    await highlightOver(page, { paragraph: 0, start: 5, end: 12 });
    await expect(refusalToast(page, 'note-too-long')).toBeVisible();
    await page.clock.runFor(6100);
    await expect(toast(page)).toHaveCount(0);
  });

  test('a combined passage over 200000 characters refuses the merge with the passage copy', async ({ page }) => {
    const word = 'word '.repeat(40200); // 201000 characters in one paragraph
    const big = Buffer.from(zipSync({
      mimetype: [strToU8('application/epub+zip'), { level: 0 }],
      'META-INF/container.xml': strToU8('<container xmlns="urn:oasis:names:tc:opendocument:xmlns:container" version="1.0"><rootfiles><rootfile full-path="book.opf" media-type="application/oebps-package+xml"/></rootfiles></container>'),
      'book.opf': strToU8('<package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="id"><metadata xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:identifier id="id">urn:uuid:minima-merge-big</dc:identifier><dc:title>Big Fixture</dc:title><dc:language>en</dc:language></metadata><manifest><item id="one" href="one.xhtml" media-type="application/xhtml+xml"/></manifest><spine><itemref idref="one"/></spine></package>'),
      'one.xhtml': strToU8('<html xmlns="http://www.w3.org/1999/xhtml"><head><title>One</title></head><body><h1>Section one</h1>' + SPACER + '<p>' + word + '</p></body></html>'),
    }));
    await recordWrites(page);
    await page.goto('/');
    await page.locator('input[type=file]').setInputFiles({ name: 'big.epub', mimeType: 'application/epub+zip', buffer: big });
    await frameOf(page);
    await mark(page, { paragraph: 0, start: 0, end: 100500 });
    const before = await writes(page);
    await highlightOver(page, { paragraph: 0, start: 100000, end: 201000 });
    await expect(refusalToast(page, 'text-too-long')).toBeVisible();
    expect((await saved(page))!.length).toBe(1);
    expect(await writes(page)).toBe(before);
  });
});

test.describe('highlights that are not candidates', () => {
  test('a highlight in another section is never merged or changed', async ({ page }) => {
    await open(page);
    await mark(page, A);
    await turnTo(page, 'ArrowRight', 'Section two');
    await mark(page, A, '', 'Section two');
    const other = (await saved(page))!.find(h => h.section === 1)!;
    await turnTo(page, 'ArrowLeft', 'Section one');
    await highlightOver(page, { paragraph: 0, start: 3, end: 10 });
    await expect(toast(page).getByText(annotationStrings.highlightsMerged)).toBeVisible();
    await page.evaluate(() => window.dispatchEvent(new Event('pagehide')));
    await expect.poll(async () => (await saved(page))?.length).toBe(2);
    expect((await saved(page))!.find(h => h.section === 1)).toEqual(other);
  });

  test('a stored highlight whose CFI no longer resolves stays untouched and the passage is highlighted anew', async ({ page }) => {
    await open(page);
    await mark(page, B);
    await reopen(page, { jklmno: { cfi: 'epubcfi(/6/2!/4/99/1:0)' } });
    await highlightOver(page, B);
    await expect(toast(page)).toHaveCount(0);
    await expect.poll(async () => (await saved(page))?.length).toBe(2);
    const untouched = (await saved(page))!.find(h => h.cfi === 'epubcfi(/6/2!/4/99/1:0)');
    expect(untouched?.text).toBe('jklmno');
  });
});
