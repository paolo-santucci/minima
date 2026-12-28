/* SPDX-License-Identifier: MPL-2.0 */
import { test, expect, type Locator, type Page } from '@playwright/test';
import { zipSync, strToU8 } from 'fflate';
import { PAGE_TOKENS, contrastRatio } from '../src/lib/appearance';
import { BOOK_ACTIONS, LIBRARY } from './support/names';
import { bookActionsSheet, confirmDialog, openBookActions, sheetRow } from './support/sync-ui';
import { importAndOpen } from './support/import';

/**
 * The book-actions sheet (bible §6.3.1, §6.6), its confirmations (§6.7) and the mark made by turning past
 * the last page. The sheet cases run over a fake `__TAURI_INTERNALS__` (frontend only); the past-the-end
 * cases run in the browser preview over IndexedDB.
 */

const sentence = '<p>A quiet page holds a few plain words.</p>';
const xhtml = (title: string) => '<html xmlns="http://www.w3.org/1999/xhtml"><head><title>' + title + '</title></head><body><h1>' + title + '</h1>' + sentence + '</body></html>';
/** Two one-page chapters, so "the last page" is one turn away and can also be jumped to. */
const FIXTURE = Buffer.from(zipSync({
  mimetype: [strToU8('application/epub+zip'), { level: 0 }],
  'META-INF/container.xml': strToU8('<container xmlns="urn:oasis:names:tc:opendocument:xmlns:container" version="1.0"><rootfiles><rootfile full-path="book.opf" media-type="application/oebps-package+xml"/></rootfiles></container>'),
  'book.opf': strToU8('<package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="id"><metadata xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:identifier id="id">urn:uuid:minima-actions</dc:identifier><dc:title>Alpha</dc:title><dc:language>en</dc:language><meta property="dcterms:modified">2026-01-01T00:00:00Z</meta></metadata><manifest><item id="nav" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav"/><item id="one" href="one.xhtml" media-type="application/xhtml+xml"/><item id="two" href="two.xhtml" media-type="application/xhtml+xml"/></manifest><spine><itemref idref="one"/><itemref idref="two"/></spine></package>'),
  'nav.xhtml': strToU8('<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops"><head><title>Contents</title></head><body><nav epub:type="toc"><ol><li><a href="one.xhtml">Chapter 1</a></li><li><a href="two.xhtml">Chapter 2</a></li></ol></nav></body></html>'),
  'one.xhtml': strToU8(xhtml('Chapter 1')),
  'two.xhtml': strToU8(xhtml('Chapter 2')),
}));

const id = (index: number) => String(index).padStart(64, '0');
const row = (bookId: string, title: string) => ({
  id: bookId, title, author: 'Test Author', filename: title + '.epub', titleSort: title,
  authors: [{ name: 'Test Author', sort: 'Author, Test' }], published: '2001-01-01', series: null, seriesIndex: null, language: 'en',
});
const highlight = (serial: number, note: string) => ({
  id: '10000000-0000-4000-8000-' + String(serial).padStart(12, '0'), cfi: 'epubcfi(/6/4!/4/2/' + serial * 2 + ')',
  section: 0, chapter: 'Chapter 1', offset: serial, text: 'passage ' + serial, note, createdAt: '2026-01-02T03:04:05.000Z',
});
const highlights = (count: number, notes: number) =>
  Array.from({ length: count }, (_, index) => highlight(index + 1, index < notes ? 'note' : ''));
/** Alpha is 42% read with two highlights; Bravo is finished. */
const BOOKS = [row(id(1), 'Alpha'), row(id(2), 'Bravo')];
const MARKS = [
  { bookId: id(1), positioned: true, fraction: 0.42, highlights: 2 },
  { bookId: id(2), positioned: true, fraction: 0.8, highlights: 0 },
];
const finishedOp = (serial: number, bookId: string) => ({
  kind: 'finished', id: '00000000-0000-4000-8000-' + String(serial).padStart(12, '0'),
  bookId, parents: [], value: { finishedAt: '2026-02-03T04:05:06.000Z' },
});

interface Mock {
  commands: string[];
  document: string;
  commits: number;
  lease: 'acquired' | 'deferred';
  rejectWrites: boolean;
  /** Local highlights by book id, as `read_reading_state_v2` returns them. */
  states: Record<string, any>;
  /** `held` keeps the write pending until `releaseClear`, then applies it. */
  clear: 'applied' | 'deferred' | 'rejected' | 'held';
  releaseClear(): void;
  cleared: any[];
  /** The inputs of `edit_book_metadata`, which changes the listed book unless `rejectWrites`. */
  edits: any[];
}
interface Setup {
  books?: ReturnType<typeof row>[];
  marks?: typeof MARKS;
  operations?: object[];
  highlights?: Record<string, ReturnType<typeof highlights>>;
  /** Alpha has a downloaded copy on this device, with or without a verified copy in the sync folder. */
  source?: { verified: boolean };
}
declare global { interface Window { __actions: Mock } }

async function installNative(page: Page, setup: Setup = {}) {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.addInitScript(({ books, marks, operations, local, source }) => {
    const states = Object.fromEntries(Object.entries(local).map(([id, items]) =>
      [id, { id, cfi: 'epubcfi(/6/4)', highlights: items, wordsPerMinute: 225, fraction: 0.42 }]));
    const mock: Window['__actions'] = {
      commands: [], commits: 0, lease: 'acquired', rejectWrites: false, states, clear: 'applied', cleared: [], edits: [], releaseClear: () => {},
      document: JSON.stringify({ version: 1, deviceId: '00000000-0000-4000-8000-000000000010', observed: {}, journal: { version: 2, operations } }),
    };
    let revision = 1;
    const destination = 'https://dav.example.test/books';
    const file = { path: 'alpha.epub', revision: 'r1' };
    const metadata = { title: 'Alpha', author: 'Test Author', filename: 'Alpha.epub' };
    const invoke = async (command: string, args: any = {}): Promise<unknown> => {
      mock.commands.push(command);
      switch (command) {
        case 'list_library': return books;
        case 'list_reading_marks': return { items: marks };
        case 'read_reading_state_v2': return mock.states[args.input.bookId] ?? null;
        case 'clear_book_highlights': {
          const { input } = args;
          mock.cleared.push(input);
          if (mock.clear === 'rejected') throw { code: 'storage-error' };
          if (mock.clear === 'deferred') return { outcome: 'deferred', reason: 'local-divergence' };
          if (mock.clear === 'held') await new Promise<void>(resolve => { mock.releaseClear = resolve; });
          if (mock.states[input.bookId]) mock.states[input.bookId] = { ...mock.states[input.bookId], highlights: [] };
          for (const item of marks) if (item.bookId === input.bookId) item.highlights = 0;
          mock.document = input.document;
          revision += 1;
          return { outcome: 'applied', revision };
        }
        case 'edit_book_metadata': {
          const { bookId, changes } = args.input;
          mock.edits.push(args.input);
          if (mock.rejectWrites) throw { code: 'storage-error' };
          const { authors, ...rest } = changes;
          Object.assign(books.find(book => book.id === bookId)!, rest, authors && {
            author: authors.join(', '), authors: authors.map((name: string) => ({ name, sort: name })),
          });
          return { outcome: 'applied' };
        }
        case 'backfill_catalog_metadata': return { updated: 0, remaining: 0, failed: 0 };
        case 'take_highlight_link': return null;
        case 'supports_obsidian_file_export': return false;
        case 'read_sync_settings': return { secureStorage: 'available', provider: source
          ? { kind: 'webdav', destination, verification: 'verified', active: true, appKey: null, webdavAuthMode: 'basic', credentialPresent: true }
          : null, consent: null, lastSuccess: null, admissionWatermark: '0' };
        case 'read_sync_snapshot': return { revision, pending: null, document: mock.document };
        case 'commit_sync_snapshot':
          if (mock.rejectWrites) throw { code: 'storage-error' };
          mock.document = String(args.document);
          mock.commits += 1;
          revision += 1;
          return true;
        case 'list_materialization_catalog': return { revision, pendingCapture: false, items: source ? [{
          metadata: { id: books[0].id, ...metadata },
          content: { kind: 'present', generation: 1, byteLength: 1024 },
          removed: false,
          recoverability: source.verified
            ? { kind: 'verified', evidenceId: '00000000-0000-4000-8000-0000000000aa' }
            : { kind: 'missing' },
        }] : [] };
        case 'read_cover_thumbnail':
        case 'write_cover_thumbnail': return null;
        case 'acquire_book_lease':
          return mock.lease === 'acquired'
            ? { kind: 'acquired', leaseId: '00000000-0000-4000-8000-0000000000ee' }
            : { kind: 'deferred', reason: 'contention' };
        case 'release_book_lease': return { released: true };
        // Object transfer and its cancel: nothing is on the remote in this spec.
        case 'upload_cover_object':
          return { status: 'no-thumbnail' };
        case 'download_cover_object':
          return { status: 'held' };
        case 'download_remote_object':
          return { status: 'missing' };
        case 'cancel_remote_download':
          return { status: 'not-running' };
        default: throw new Error('Unexpected native command: ' + command);
      }
    };
    Object.assign(window, { isTauri: true, __actions: mock, __TAURI_INTERNALS__: { invoke, transformCallback: () => 0 } });
  }, {
    books: setup.books ?? BOOKS, marks: setup.marks ?? MARKS,
    source: setup.source ?? null,
    operations: setup.operations ?? [finishedOp(1, id(2)), ...(setup.source ? [{
      kind: 'book', id: '00000000-0000-4000-8000-000000000099', bookId: id(1), parents: [],
      value: {
        title: 'Alpha', author: 'Test Author', filename: 'Alpha.epub', subtitle: null, titleSort: 'Alpha',
        authors: [{ name: 'Test Author', sort: 'Author, Test' }], published: null, series: null, seriesIndex: null,
        publisher: null, language: 'en', isbn10: null, isbn13: null, subjects: [], pages: null,
      },
    }] : [])],
    local: setup.highlights ?? { [id(1)]: highlights(2, 1) },
  });
  await page.goto('/');
  if (!setup.books) await expect(card(page, 'Alpha')).toHaveAccessibleName(/42% read/);
}

const card = (page: Page, title: string) =>
  page.locator('.library-row .book').filter({ has: page.locator('strong', { hasText: title }) });
const sheet = bookActionsSheet;
const item = sheetRow;
/** The action rows of the open sheet, in the order they are drawn; the divider is not a row. */
const rows = (page: Page) => sheet(page).locator('.sheet-row');
const status = (page: Page) => page.locator('[data-lifecycle-status]');
const openMenu = (page: Page, title: string) => openBookActions(page, card(page, title));
/** Commands that reach a provider or transfer content; marking must use none. */
const providerCalls = (page: Page) => page.evaluate(() => window.__actions.commands.filter(name => /provider|_http|publication|verify|dropbox|webdav/.test(name)));

const dialog = confirmDialog;
const button = (page: Page, name: string) => dialog(page).getByRole('button', { name, exact: true });
const closeIcon = (page: Page) => sheet(page).getByRole('button', { name: 'Close', exact: true });
const rgb = (hex: string) => 'rgb(' + [1, 3, 5].map(at => parseInt(hex.slice(at, at + 2), 16)).join(', ') + ')';
const clearCalls = (page: Page) => page.evaluate(() => window.__actions.cleared);
/** Opens the sheet of a card and chooses Clear, so the counted question is open over the sheet. */
async function askClear(page: Page, title = 'Alpha') {
  await openMenu(page, title);
  await item(page, BOOK_ACTIONS.clear).click();
  await expect(dialog(page)).toBeVisible();
}
/** The box of every control is read from the rendered page, not from the CSS that asks for it. */
async function expectTargets(controls: Locator, minimum: number) {
  const all = await controls.all();
  expect(all.length).toBeGreaterThan(0);
  for (const control of all) {
    const box = (await control.boundingBox())!;
    expect(box.width).toBeGreaterThanOrEqual(minimum);
    expect(box.height).toBeGreaterThanOrEqual(minimum);
  }
}

test.describe('the finished rows', () => {
  test('Mark as finished draws the disc at once; Mark as unfinished restores the bar', async ({ page }) => {
    await installNative(page);
    await openMenu(page, 'Alpha');
    await item(page, BOOK_ACTIONS.finish).click();
    await expect(card(page, 'Alpha')).toHaveAccessibleName(/finished/);
    await expect(card(page, 'Alpha').locator('.read-disc')).toHaveCount(1);
    await expect(sheet(page)).toHaveCount(0);
    await expect(card(page, 'Alpha')).toBeFocused();
    // Marking asks nothing: neither the sheet nor a confirmation stays open.
    await expect(page.locator('dialog')).toHaveCount(0);
    await expect(status(page)).toHaveCount(0);

    await openMenu(page, 'Alpha');
    await item(page, BOOK_ACTIONS.unfinish).click();
    await expect(card(page, 'Alpha')).toHaveAccessibleName(/42% read/);
    await expect(card(page, 'Alpha').locator('.read-bar')).toHaveCount(1);
    expect(await page.evaluate(() => window.__actions.commits)).toBe(2);
    // Only the journal was written: no position or highlight command ran, so the reading position is unchanged.
    expect(await page.evaluate(() => window.__actions.commands.filter(name => /reading_state|highlight(?!_link)/.test(name)))).toEqual([]);
    expect(await providerCalls(page)).toEqual([]);
  });

  for (const failure of [
    { name: 'a busy book', title: 'Alpha', choose: BOOK_ACTIONS.finish, line: '“Alpha” is in use. Try again in a moment.', mark: /42% read/ },
    { name: 'a rejected write', title: 'Alpha', choose: BOOK_ACTIONS.finish, line: 'That didn’t work. Nothing was changed.', mark: /42% read/ },
    { name: 'a stale basis', title: 'Bravo', choose: BOOK_ACTIONS.unfinish, line: '“Bravo” changed. Nothing was changed. Try again.', mark: /finished/ },
  ]) {
    test(failure.name + ' announces its line once and leaves the marks', async ({ page }) => {
      await installNative(page);
      await openMenu(page, failure.title);
      await page.evaluate(([name, operation]) => {
        const mock = window.__actions;
        if (name === 'a busy book') mock.lease = 'deferred';
        else if (name === 'a rejected write') mock.rejectWrites = true;
        else {
          const document_ = JSON.parse(mock.document);
          document_.journal.operations.push(operation);
          mock.document = JSON.stringify(document_);
        }
      }, [failure.name, finishedOp(2, id(2))] as const);
      await item(page, failure.choose).click();
      await expect(status(page)).toHaveText(failure.line);
      await expect(page.getByRole('status').filter({ hasText: failure.line })).toHaveCount(1);
      await expect(sheet(page)).toHaveCount(0);
      await expect(card(page, failure.title)).toBeFocused();
      await expect(card(page, failure.title)).toHaveAccessibleName(failure.mark);
      expect(await page.evaluate(() => window.__actions.commits)).toBe(0);
      expect(await providerCalls(page)).toEqual([]);
    });
  }
});

test.describe('the book-actions sheet', () => {
  test('the header names the book, its author and where the book is', async ({ page }) => {
    await installNative(page);
    await openMenu(page, 'Alpha');
    await expect(sheet(page)).toHaveAccessibleName('Alpha');
    await expect(sheet(page).getByRole('heading', { level: 2 })).toHaveText('Alpha');
    await expect(sheet(page).locator('.sheet-subtitle')).toHaveText('Test Author · On this device · 2 highlights');
    await expect(sheet(page)).toHaveAccessibleDescription('Test Author · On this device · 2 highlights');
  });

  test('a long press selects no text, whose system menu would cover the sheet', async ({ page }) => {
    await installNative(page);
    const select = await card(page, 'Alpha').evaluate(element => {
      const style = getComputedStyle(element);
      return style.userSelect || style.webkitUserSelect;
    });
    expect(select).toBe('none');
  });

  test('the Book actions button opens it from the keyboard, takes the focus on Close and names the book it opens', async ({ page }) => {
    await installNative(page);
    const toggle = page.getByRole('button', { name: BOOK_ACTIONS.sheet, exact: true }).first();
    await expect(toggle).toHaveAttribute('aria-haspopup', 'dialog');
    await expect(toggle).toHaveAttribute('aria-expanded', 'false');
    await expect(toggle).toHaveAccessibleDescription('Alpha');
    await toggle.press('Enter');
    await expect(toggle).toHaveAttribute('aria-expanded', 'true');
    await expect(closeIcon(page)).toBeFocused();
    await expect(rows(page)).toHaveText([BOOK_ACTIONS.export, BOOK_ACTIONS.edit, BOOK_ACTIONS.finish, BOOK_ACTIONS.clear]);
    await item(page, BOOK_ACTIONS.finish).focus();
    await page.keyboard.press('Enter');
    await expect(card(page, 'Alpha')).toHaveAccessibleName(/finished/);
    await expect(toggle).toHaveAttribute('aria-expanded', 'false');
  });

  test('the rows follow the library order, start with Export and are never disabled', async ({ page }) => {
    await installNative(page, { source: { verified: true } });
    await openMenu(page, 'Alpha');
    await expect(rows(page)).toHaveText([BOOK_ACTIONS.export, BOOK_ACTIONS.edit, BOOK_ACTIONS.finish, BOOK_ACTIONS.evictText, BOOK_ACTIONS.clear, BOOK_ACTIONS.remove]);
    // The divider sits between the safe rows and the two that are hard to undo, in the order they are drawn.
    const layout = await sheet(page).locator('.sheet-rows').evaluate(group =>
      [...group.children].map(child => child.tagName === 'HR' ? 'divider' : child.textContent!.trim()));
    expect(layout).toEqual([BOOK_ACTIONS.export, BOOK_ACTIONS.edit, BOOK_ACTIONS.finish, BOOK_ACTIONS.evictText, 'divider', BOOK_ACTIONS.clear, BOOK_ACTIONS.remove]);
    for (const row of await rows(page).all()) {
      await expect(row).toBeEnabled();
      await expect(row).not.toHaveAttribute('aria-disabled', /.*/);
    }
  });

  test('a row is at least 56 px tall with a 24 px line icon and the label', async ({ page }) => {
    await installNative(page, { source: { verified: true } });
    await openMenu(page, 'Alpha');
    for (const row of await rows(page).all()) {
      const box = (await row.boundingBox())!;
      expect(box.height).toBeGreaterThanOrEqual(56);
      const icon = (await row.locator('svg').boundingBox())!;
      expect([icon.width, icon.height]).toEqual([24, 24]);
      expect((await row.innerText()).trim().length).toBeGreaterThan(0);
    }
  });

  test('Escape closes the sheet and returns the focus to the card that asked', async ({ page }) => {
    await installNative(page);
    await openMenu(page, 'Alpha');
    await page.keyboard.press('Escape');
    await expect(sheet(page)).toHaveCount(0);
    await expect(card(page, 'Alpha')).toBeFocused();
  });

  test('the Close icon closes the sheet and returns the focus to the card that asked', async ({ page }) => {
    await installNative(page);
    await openMenu(page, 'Alpha');
    await closeIcon(page).click();
    await expect(sheet(page)).toHaveCount(0);
    await expect(card(page, 'Alpha')).toBeFocused();
  });

  test('at 200% text on a 390 px screen no label is clipped and nothing overflows sideways', async ({ page }) => {
    await installNative(page, { source: { verified: true } });
    await page.addStyleTag({ content: 'html { font-size: 200% !important; }' });
    await openMenu(page, 'Alpha');
    const faults = await sheet(page).evaluate(root => {
      const found: string[] = [];
      if (root.scrollWidth > root.clientWidth) found.push('sheet scrolls sideways');
      for (const element of root.querySelectorAll<HTMLElement>('.sheet-row, h2, .sheet-subtitle')) {
        if (element.scrollWidth > element.clientWidth) found.push('clipped: ' + element.textContent!.trim());
      }
      return found;
    });
    expect(faults).toEqual([]);
    await expect(rows(page)).toHaveCount(6);
    for (const row of await rows(page).all()) expect((await row.boundingBox())!.height).toBeGreaterThanOrEqual(56);
  });
});

test.describe('the book-actions sheet in every appearance', () => {
  for (const appearance of ['paper', 'night', 'eink'] as const) {
    test(appearance + ': the danger rows are chrome.danger after a page.rule divider, the other rows are ink', async ({ page }) => {
      const tokens = PAGE_TOKENS[appearance];
      await page.addInitScript(name => localStorage.setItem('minima.appearance.v1', JSON.stringify({ appearance: name, followSystem: false })), appearance);
      await installNative(page, { source: { verified: true } });
      await openMenu(page, 'Alpha');
      await page.mouse.move(0, 0);
      const colour = (name: string) => item(page, name).evaluate(element => getComputedStyle(element).color);
      for (const name of [BOOK_ACTIONS.clear, BOOK_ACTIONS.remove]) expect(await colour(name)).toBe(rgb(tokens.danger));
      for (const name of [BOOK_ACTIONS.export, BOOK_ACTIONS.edit, BOOK_ACTIONS.finish, BOOK_ACTIONS.evict]) expect(await colour(name)).toBe(rgb(tokens.ink));
      const divider = sheet(page).locator('hr.sheet-divider');
      await expect(divider).toHaveCount(1);
      expect(await divider.evaluate(element => getComputedStyle(element).borderTopColor)).toBe(rgb(tokens.rule));
      expect(await sheet(page).evaluate(element => getComputedStyle(element).backgroundColor)).toBe(rgb(tokens.card));
      // State is never colour alone: the danger rows keep their words, and E-ink sets them bold.
      if (appearance === 'eink') expect(await item(page, BOOK_ACTIONS.remove).evaluate(element => getComputedStyle(element).fontWeight)).toBe('700');
      if (appearance === 'eink') {
        const motion = await sheet(page).evaluate(element => getComputedStyle(element).transitionDuration + '/' + getComputedStyle(element).animationName);
        expect(motion).toBe('0s/none');
      }
    });
  }
});

test.describe('a downloaded book', () => {
  for (const [name, source] of [
    ['without a verified copy', { verified: false }],
    ['with a verified copy', { verified: true }],
  ] as const) {
    test('offers Remove downloaded copy and Remove from library ' + name, async ({ page }) => {
      await installNative(page, { source });
      await expect.poll(() => page.evaluate(() => window.__actions.commands.includes('list_materialization_catalog'))).toBe(true);
      await openMenu(page, 'Alpha');
      await expect(item(page, BOOK_ACTIONS.remove)).toBeVisible();
      await expect(item(page, BOOK_ACTIONS.evict)).toHaveCount(1);
    });
  }

  test('Remove from library asks by name with Cancel first and focused, and Cancel writes nothing', async ({ page }) => {
    await installNative(page, { source: { verified: true } });
    await openMenu(page, 'Alpha');
    await item(page, BOOK_ACTIONS.remove).click();
    await expect(dialog(page)).toHaveAccessibleName('Remove “Alpha” from the library on all devices?');
    await expect(dialog(page)).toHaveAccessibleDescription('Your highlights and notes stay. You can restore it in Settings → Synchronization.');
    await expect(dialog(page).getByRole('button')).toHaveText([BOOK_ACTIONS.cancel, BOOK_ACTIONS.removeConfirm]);
    await expect(button(page, BOOK_ACTIONS.cancel)).toBeFocused();
    await expect(sheet(page)).toBeVisible();
    await page.keyboard.press('Enter');
    await expect(dialog(page)).toHaveCount(0);
    // The sheet stays open under the question and takes the focus back on the row that asked.
    await expect(sheet(page)).toBeVisible();
    await expect(item(page, BOOK_ACTIONS.remove)).toBeFocused();
    expect(await page.evaluate(() => window.__actions.commands.filter(name => /remove|evict|snapshot/.test(name) && name !== 'read_sync_snapshot'))).toEqual([]);
  });
});

test.describe('clear highlights and notes', () => {
  test('the dialog counts, names the book and focuses Cancel; Cancel and Escape change nothing', async ({ page }) => {
    await installNative(page, { highlights: { [id(1)]: highlights(42, 7) } });
    await askClear(page);
    await expect(dialog(page)).toHaveAccessibleName('Clear 42 highlights and 7 notes?');
    await expect(dialog(page).locator('p')).toHaveText('They are removed from “Alpha” on all your devices. This can’t be undone. Your reading position stays.');
    await expect(dialog(page).getByRole('button')).toHaveText([BOOK_ACTIONS.cancel, BOOK_ACTIONS.clearConfirm]);
    await expect(button(page, BOOK_ACTIONS.cancel)).toBeFocused();
    await expectTargets(dialog(page).getByRole('button'), 48);
    // The question is a layer above the sheet, which stays open under it.
    await expect(sheet(page)).toBeVisible();
    await page.keyboard.press('Enter');
    await expect(dialog(page)).toHaveCount(0);
    await expect(sheet(page)).toBeVisible();
    await expect(item(page, BOOK_ACTIONS.clear)).toBeFocused();

    await item(page, BOOK_ACTIONS.clear).click();
    await expect(dialog(page)).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(dialog(page)).toHaveCount(0);
    await expect(sheet(page)).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(sheet(page)).toHaveCount(0);
    await expect(card(page, 'Alpha')).toBeFocused();
    expect(await clearCalls(page)).toEqual([]);
    await expect(status(page)).toHaveCount(0);
  });

  test('one highlight without notes is counted in the singular', async ({ page }) => {
    await installNative(page, { highlights: { [id(1)]: highlights(1, 0) } });
    await askClear(page);
    await expect(dialog(page)).toHaveAccessibleName('Clear 1 highlight?');
    await expect(dialog(page).locator('p')).toContainText('It is removed from “Alpha”');
  });

  test('one highlight with one note names both in the singular', async ({ page }) => {
    await installNative(page, { highlights: { [id(1)]: highlights(1, 1) } });
    await askClear(page);
    await expect(dialog(page)).toHaveAccessibleName('Clear 1 highlight and 1 note?');
  });

  test('the row is absent without highlights and present for journal-only ones', async ({ page }) => {
    const journalOnly = highlight(9, '');
    await installNative(page, {
      highlights: {}, marks: [{ ...MARKS[0], highlights: 0 }, MARKS[1]],
      operations: [finishedOp(1, id(2)), {
        kind: 'highlight', id: '00000000-0000-4000-8000-000000000009', bookId: id(1), highlightId: journalOnly.id, parents: [], value: journalOnly,
      }],
    });
    await openMenu(page, 'Bravo');
    await expect(rows(page)).toHaveText([BOOK_ACTIONS.export, BOOK_ACTIONS.edit, BOOK_ACTIONS.unfinish]);
    await expect(sheet(page).locator('hr')).toHaveCount(0);
    await page.keyboard.press('Escape');
    await askClear(page);
    await expect(dialog(page)).toHaveAccessibleName('Clear 1 highlight?');
  });

  test('a clear with nothing left to count asks nothing, writes nothing and closes the sheet', async ({ page }) => {
    // The marks still say Alpha has highlights, but the stored state and the journal hold none.
    await installNative(page, { highlights: {} });
    await openMenu(page, 'Alpha');
    await item(page, BOOK_ACTIONS.clear).click();
    await expect(sheet(page)).toHaveCount(0);
    await expect(dialog(page)).toHaveCount(0);
    await expect(card(page, 'Alpha')).toBeFocused();
    expect(await clearCalls(page)).toEqual([]);
    expect(await page.evaluate(() => window.__actions.commits)).toBe(0);
  });

  test('Clear removes the counted highlights and keeps position, finished state and other books', async ({ page }) => {
    await installNative(page, {
      highlights: { [id(1)]: highlights(2, 1), [id(2)]: highlights(3, 0) },
      marks: [MARKS[0], { ...MARKS[1], highlights: 3 }],
    });
    await askClear(page);
    await button(page, BOOK_ACTIONS.clearConfirm).click();
    await expect(dialog(page)).toHaveCount(0);
    await expect(sheet(page)).toHaveCount(0);
    await expect(card(page, 'Alpha')).toBeFocused();
    await expect(card(page, 'Alpha')).toHaveAccessibleName(/42% read/);
    await expect(card(page, 'Bravo')).toHaveAccessibleName(/finished/);
    const [input, ...more] = await clearCalls(page);
    expect(more).toEqual([]);
    expect(input).toMatchObject({ bookId: id(1), leaseId: '00000000-0000-4000-8000-0000000000ee' });
    expect(input.expected).toMatchObject({ cfi: 'epubcfi(/6/4)', fraction: 0.42 });
    await openMenu(page, 'Alpha');
    await expect(rows(page)).toHaveText([BOOK_ACTIONS.export, BOOK_ACTIONS.edit, BOOK_ACTIONS.finish]);
    await page.keyboard.press('Escape');
    await askClear(page, 'Bravo');
    await expect(dialog(page)).toHaveAccessibleName('Clear 3 highlights?');
    await expect(status(page)).toHaveCount(0);
    expect(await providerCalls(page)).toEqual([]);
  });

  test('while the clear is pending Escape, Cancel and a second Clear do nothing and the focus stays in the dialog', async ({ page }) => {
    await installNative(page);
    await page.evaluate(() => { window.__actions.clear = 'held'; });
    await askClear(page);
    await button(page, BOOK_ACTIONS.clearConfirm).click();
    await expect.poll(() => clearCalls(page).then(calls => calls.length)).toBe(1);
    await expect(button(page, BOOK_ACTIONS.clearConfirm)).toHaveAttribute('aria-disabled', 'true');
    await expect(button(page, BOOK_ACTIONS.cancel)).toHaveAttribute('aria-disabled', 'true');
    await page.keyboard.press('Escape');
    // An aria-disabled button is held, not removed, so a click that reaches it must still change nothing.
    await button(page, BOOK_ACTIONS.cancel).dispatchEvent('click');
    await button(page, BOOK_ACTIONS.clearConfirm).dispatchEvent('click');
    await expect(dialog(page)).toBeVisible();
    await expect(dialog(page).locator(':focus')).toHaveCount(1);
    expect(await clearCalls(page)).toHaveLength(1);

    await page.evaluate(() => window.__actions.releaseClear());
    await expect(dialog(page)).toHaveCount(0);
    await expect(sheet(page)).toHaveCount(0);
    await expect(card(page, 'Alpha')).toBeFocused();
    expect(await clearCalls(page)).toHaveLength(1);
  });

  for (const failure of [
    { name: 'a busy book', line: '“Alpha” is in use. Try again in a moment.' },
    { name: 'a deferred clear', line: '“Alpha” changed. Nothing was changed. Try again.' },
    { name: 'a rejected clear', line: 'That didn’t work. Nothing was changed.' },
  ]) {
    test(failure.name + ' announces its line once after Clear', async ({ page }) => {
      await installNative(page);
      await askClear(page);
      await page.evaluate(name => {
        const mock = window.__actions;
        if (name === 'a busy book') mock.lease = 'deferred';
        else mock.clear = name === 'a deferred clear' ? 'deferred' : 'rejected';
      }, failure.name);
      await button(page, BOOK_ACTIONS.clearConfirm).click();
      await expect(status(page)).toHaveText(failure.line);
      await expect(page.getByRole('status').filter({ hasText: failure.line })).toHaveCount(1);
      await expect(dialog(page)).toHaveCount(0);
      await expect(sheet(page)).toHaveCount(0);
      await expect(card(page, 'Alpha')).toBeFocused();
      expect(await page.evaluate(() => window.__actions.states['1'.padStart(64, '0')].highlights.length)).toBe(2);
    });
  }

  test('Escape inside a series folder closes the dialog, then the sheet, then the folder, one layer each', async ({ page }) => {
    const series = BOOKS.map((book, index) => ({ ...book, series: 'Saga', seriesIndex: index + 1 }));
    await installNative(page, { books: series as any });
    await page.locator('.series-card').click();
    await expect(card(page, 'Alpha')).toBeVisible();
    await askClear(page);
    await page.keyboard.press('Escape');
    await expect(dialog(page)).toHaveCount(0);
    await expect(sheet(page)).toBeVisible();
    await expect(page.locator('dialog.series-folder')).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(sheet(page)).toHaveCount(0);
    await expect(page.locator('dialog.series-folder')).toBeVisible();
    await expect(card(page, 'Alpha')).toBeFocused();
    await page.keyboard.press('Escape');
    await expect(page.locator('dialog.series-folder')).toHaveCount(0);
  });

  test('a title with markup is shown as text', async ({ page }) => {
    const title = '<img src=x onerror="window.__pwned=1">';
    await installNative(page, { books: [row(id(1), title)] });
    await askClear(page, title);
    await expect(dialog(page).locator('p')).toContainText('“' + title + '”');
    await expect(dialog(page).locator('img')).toHaveCount(0);
    await expect(sheet(page).locator('img')).toHaveCount(0);
  });
});

test.describe('the clear dialog in E-ink', () => {
  test('E-ink draws a black filled Clear and 1.5 px black edges', async ({ page }) => {
    await page.addInitScript(() => localStorage.setItem('minima.appearance.v1', JSON.stringify({ appearance: 'eink', followSystem: false })));
    await installNative(page);
    await askClear(page);
    const style = (target: ReturnType<typeof dialog>) => target.evaluate(element => {
      const { color, backgroundColor, borderTopColor } = getComputedStyle(element);
      // Chromium computes a 1.5 px border as 1 px, so the width is read from the edge token.
      return { color, backgroundColor, borderTopColor, edge: getComputedStyle(element).getPropertyValue('--page-edge') };
    });
    const black = 'rgb(0, 0, 0)';
    const white = 'rgb(255, 255, 255)';
    await page.mouse.move(0, 0);
    expect(await style(dialog(page))).toEqual({ color: black, backgroundColor: white, borderTopColor: black, edge: '1.5px solid #000000' });
    expect(await style(button(page, 'Cancel'))).toMatchObject({ color: black, borderTopColor: black });
    expect(await style(button(page, 'Clear'))).toMatchObject({ color: white, backgroundColor: black });
  });
});

test.describe('clearing in the browser preview', () => {
  test.use({ viewport: { width: 390, height: 844 } });

  test('the local dialog text, no removal rows, and the clear survives a reload', async ({ page }) => {
    await page.goto('/');
    await importAndOpen(page, 'alpha.epub', FIXTURE);
    await expect(page.locator('section.reader')).toBeVisible();
    await page.waitForTimeout(700);
    // The reader is closed by the reload; its stored state then gets two highlights.
    await page.goto('/');
    await expect(card(page, 'Alpha')).toBeVisible();
    await page.evaluate(items => new Promise<void>((resolve, reject) => {
      const open = indexedDB.open('minima-poc');
      open.onerror = () => reject(open.error);
      open.onsuccess = () => {
        const transaction = open.result.transaction('states', 'readwrite');
        const store = transaction.objectStore('states');
        const all = store.getAll();
        all.onsuccess = () => store.put({ ...all.result[0], highlights: items });
        transaction.oncomplete = () => { open.result.close(); resolve(); };
      };
    }), highlights(2, 1));
    await page.reload();
    await askClear(page);
    await expect(dialog(page)).toHaveAccessibleName('Clear 2 highlights and 1 note?');
    await expect(dialog(page).locator('p')).toHaveText('They are removed from “Alpha”. This can’t be undone. Your reading position stays.');
    await button(page, 'Clear').click();
    await expect(dialog(page)).toHaveCount(0);
    // The row leaves with the reloaded marks, so the write is done before the page reloads.
    await openMenu(page, 'Alpha');
    await expect(rows(page)).toHaveText([BOOK_ACTIONS.export, BOOK_ACTIONS.finish]);
    await page.reload();
    await openMenu(page, 'Alpha');
    await expect(rows(page)).toHaveText([BOOK_ACTIONS.export, BOOK_ACTIONS.finish]);
  });
});

test.describe('turning past the last page', () => {
  test.use({ viewport: { width: 390, height: 844 } });

  const reader = (page: Page) => page.locator('section.reader');
  /** The reader saves each location; a short wait lets the turn and its save finish. */
  const settle = (page: Page) => page.waitForTimeout(700);
  const marks = (page: Page) => page.evaluate(() => new Promise<{ finishedAt: string | null }[]>((resolve, reject) => {
    const open = indexedDB.open('minima-poc');
    open.onerror = () => reject(open.error);
    open.onsuccess = () => {
      const request = open.result.transaction('marks').objectStore('marks').getAll();
      request.onsuccess = () => { open.result.close(); resolve(request.result); };
    };
  }));

  async function importBook(page: Page) {
    await page.goto('/');
    await importAndOpen(page, 'alpha.epub', FIXTURE);
    await expect(reader(page)).toBeVisible();
    await expect.poll(() => page.frames().length).toBeGreaterThan(1);
    await settle(page);
  }
  async function toLibrary(page: Page) {
    await page.getByRole('button', { name: 'Reading controls' }).focus();
    await page.keyboard.press('Enter');
    await page.getByRole('button', { name: 'Library', exact: true }).click();
    await expect(card(page, 'Alpha')).toBeVisible();
  }
  const key = (page: Page, name = 'ArrowRight') => page.keyboard.press(name);
  const tap = (page: Page) => page.mouse.click(370, 420);
  /** A one-finger swipe towards the start edge, dispatched inside the page on screen. */
  async function swipe(page: Page) {
    for (const frame of page.frames().slice(1)) {
      await frame.evaluate(() => {
        const send = (type: string, x: number, down: boolean) => {
          const touch = { screenX: window.parent.screenX + x, screenY: 300, clientX: x, clientY: 300 };
          const event = new Event(type, { bubbles: true, cancelable: true });
          Object.defineProperties(event, { touches: { value: down ? [touch] : [] }, changedTouches: { value: [touch] } });
          document.body.dispatchEvent(event);
        };
        send('touchstart', 300, true);
        send('touchend', 80, false);
      });
    }
  }

  for (const [name, turn] of [['key', key], ['tap', tap], ['swipe', swipe]] as const) {
    test('a ' + name + ' past the end shows the disc on return, without a reading-view notice', async ({ page }) => {
      await importBook(page);
      await key(page);
      await settle(page);
      await turn(page);
      await expect.poll(async () => (await marks(page)).length).toBe(1);
      await expect(reader(page).getByRole('status')).toHaveCount(0);
      await expect(page.locator('dialog')).toHaveCount(0);
      await toLibrary(page);
      await expect(card(page, 'Alpha')).toHaveAccessibleName(/finished/);
      await expect(card(page, 'Alpha').locator('.read-disc')).toHaveCount(1);
    });
  }

  test('reaching the last page, jumping to it and turning back mark nothing', async ({ page }) => {
    await importBook(page);
    await key(page);
    await settle(page);
    await key(page, 'ArrowLeft');
    await settle(page);
    await page.getByRole('button', { name: 'Reading controls' }).focus();
    await page.keyboard.press('Enter');
    await page.getByRole('button', { name: 'Contents', exact: true }).click();
    await page.getByRole('button', { name: /Chapter 2/ }).click();
    await settle(page);
    expect(await marks(page)).toEqual([]);
    await toLibrary(page);
    await expect(card(page, 'Alpha')).not.toHaveAccessibleName(/finished/);
  });

  test('repeated turns write once', async ({ page }) => {
    await importBook(page);
    await key(page);
    await settle(page);
    await key(page);
    await expect.poll(async () => (await marks(page)).length).toBe(1);
    const first = await marks(page);
    await settle(page);
    await key(page);
    await settle(page);
    expect(await marks(page)).toEqual(first);
  });
});

test.describe('the browser preview in every appearance', () => {
  test.use({ viewport: { width: 390, height: 844 } });

  const BLACK_AND_WHITE = ['rgb(0, 0, 0)', 'rgb(255, 255, 255)'];
  const hexOf = (value: string) => '#' + value.match(/\d+/g)!.slice(0, 3).map(part => Number(part).toString(16).padStart(2, '0')).join('');
  /** The colours an element paints: text, fill and edge, and those of its drawn pseudo-element. */
  const painted = (target: Locator) => target.evaluateAll(elements => elements.flatMap(element =>
    [getComputedStyle(element), getComputedStyle(element, '::before')].flatMap((style, pseudo) => {
      if (pseudo && style.content === 'none') return [];
      const colours = [style.color, style.backgroundColor];
      if (parseFloat(style.borderTopWidth) > 0) colours.push(style.borderTopColor);
      return colours.filter(colour => colour !== 'rgba(0, 0, 0, 0)');
    })));
  /** Gives the one stored book a partly read position and two highlights, one with a note. */
  const seed = (page: Page) => page.evaluate(items => new Promise<void>((resolve, reject) => {
    const open = indexedDB.open('minima-poc');
    open.onerror = () => reject(open.error);
    open.onsuccess = () => {
      const transaction = open.result.transaction('states', 'readwrite');
      const store = transaction.objectStore('states');
      const all = store.getAll();
      all.onsuccess = () => store.put({ ...all.result[0], fraction: 0.42, highlights: items });
      transaction.oncomplete = () => { open.result.close(); resolve(); };
    };
  }), highlights(2, 1));

  for (const appearance of ['paper', 'night', 'eink'] as const) {
    test(appearance + ': mark, unmark and clear persist, use bible colours and reach no network', async ({ page, baseURL }) => {
      const tokens = PAGE_TOKENS[appearance];
      const allowed = appearance === 'eink' ? BLACK_AND_WHITE : Object.values(tokens).filter(value => typeof value === 'string').map(rgb);
      const expectBibleColours = async (target: Locator) => {
        const colours = await painted(target);
        expect(colours.length).toBeGreaterThan(0);
        expect(colours.filter(colour => !allowed.includes(colour))).toEqual([]);
      };
      const remote: string[] = [];
      page.on('request', request => {
        const url = request.url();
        const local = url.startsWith(new URL(baseURL!).origin + '/') || url.startsWith('blob:') || url.startsWith('data:');
        if (!local || request.method() !== 'GET') remote.push(request.method() + ' ' + url);
      });
      await page.addInitScript(name => localStorage.setItem('minima.appearance.v1', JSON.stringify({ appearance: name, followSystem: false })), appearance);
      await page.goto('/');
      await importAndOpen(page, 'alpha.epub', FIXTURE);
      await expect(page.locator('section.reader')).toBeVisible();
      await page.waitForTimeout(700);
      await page.goto('/');
      await expect(card(page, 'Alpha')).toBeVisible();
      await seed(page);
      await page.reload();

      const bar = card(page, 'Alpha').locator('.read-bar');
      await expect(card(page, 'Alpha')).toHaveAccessibleName(/42% read/);
      await expectBibleColours(card(page, 'Alpha').locator('.read-bar, .read-bar > i'));
      const background = (target: Locator) => target.evaluate(element => getComputedStyle(element).backgroundColor);
      expect(contrastRatio(hexOf(await background(bar.locator('i'))), tokens.sheet)).toBeGreaterThanOrEqual(3);

      await openMenu(page, 'Alpha');
      // The preview offers only what it can do: mark and clear, and no row that needs the sync folder.
      await expect(rows(page)).toHaveText([BOOK_ACTIONS.export, BOOK_ACTIONS.finish, BOOK_ACTIONS.clear]);
      await page.mouse.move(0, 0);
      await expectBibleColours(page.locator('dialog.sheet, dialog.sheet :is(h2, .sheet-subtitle, .sheet-row, .grab-handle)'));
      await expectTargets(rows(page), 56);
      await item(page, BOOK_ACTIONS.finish).click();
      const disc = card(page, 'Alpha').locator('.read-disc');
      await expect(disc).toHaveCount(1);
      await expectBibleColours(disc);
      const check = await disc.evaluate(element => getComputedStyle(element).color);
      expect(contrastRatio(hexOf(check), hexOf(await background(disc)))).toBeGreaterThanOrEqual(3);
      await page.reload();
      await expect(card(page, 'Alpha')).toHaveAccessibleName(/finished/);

      await openMenu(page, 'Alpha');
      await item(page, BOOK_ACTIONS.unfinish).click();
      await expect(card(page, 'Alpha')).toHaveAccessibleName(/42% read/);
      await page.reload();
      await expect(card(page, 'Alpha')).toHaveAccessibleName(/42% read/);

      await askClear(page);
      await page.mouse.move(0, 0);
      await expectBibleColours(page.locator('dialog.confirm-dialog, dialog.confirm-dialog :is(h2, p, button)'));
      await expectTargets(dialog(page).getByRole('button'), 48);
      await button(page, 'Clear').click();
      await expect(dialog(page)).toHaveCount(0);
      await openMenu(page, 'Alpha');
      await expect(rows(page)).toHaveText([BOOK_ACTIONS.export, BOOK_ACTIONS.finish]);
      await page.reload();
      await openMenu(page, 'Alpha');
      await expect(rows(page)).toHaveText([BOOK_ACTIONS.export, BOOK_ACTIONS.finish]);
      expect(remote).toEqual([]);
    });
  }
});

/** Bible §6.7: the result of an action is seen where the reader acted, not at the end of a long shelf. */
for (const appearance of ['paper', 'eink']) {
  test('a failed clear is reported inside the viewport on a long shelf, on page.card, ' + appearance, async ({ page }) => {
    await page.addInitScript(value => localStorage.setItem('minima.appearance.v1', JSON.stringify({ appearance: value })), appearance);
    const books = [...BOOKS, ...Array.from({ length: 12 }, (_, index) => row(id(index + 3), 'Later ' + (index + 10)))];
    await installNative(page, { books });
    await expect(card(page, 'Alpha')).toHaveAccessibleName(/42% read/);
    await page.evaluate(() => { window.__actions.clear = 'rejected'; });
    await openMenu(page, 'Alpha');
    await item(page, 'Clear highlights and notes').click();
    await page.getByRole('button', { name: 'Clear', exact: true }).click();
    await expect(status(page)).toHaveText(/Nothing was changed/);
    await expect(status(page)).toBeInViewport({ ratio: 1 });
    const background = await status(page).evaluate(element => getComputedStyle(element).backgroundColor);
    expect(background).toBe(appearance === 'eink' ? 'rgb(255, 255, 255)' : 'rgb(243, 239, 230)');
  });
}

test.describe('editing the details of a book (LIB-021)', () => {
  const form = (page: Page) => page.getByRole('dialog', { name: LIBRARY.editHeading, exact: true });
  const field = (page: Page, name: keyof typeof LIBRARY.editFields) => form(page).getByRole('textbox', { name: LIBRARY.editFields[name], exact: true });
  const save = (page: Page) => form(page).getByRole('button', { name: LIBRARY.editSave, exact: true });
  const edits = (page: Page) => page.evaluate(() => window.__actions.edits);
  async function openForm(page: Page, setup?: Setup) {
    await installNative(page, setup);
    await openMenu(page, 'Alpha');
    await item(page, BOOK_ACTIONS.edit).click();
    await expect(form(page)).toBeVisible();
    await expect(sheet(page)).toHaveCount(0);
  }

  test('shows what the book says, writes only what changed and returns to the book', async ({ page }) => {
    await openForm(page);
    await expect(field(page, 'title')).toHaveValue('Alpha');
    await expect(field(page, 'authors')).toHaveValue('Test Author');
    await expect(field(page, 'year')).toHaveValue('2001');
    await expect(field(page, 'series')).toHaveValue('');
    await expect(field(page, 'number')).toBeDisabled();

    await field(page, 'title').fill('Omega');
    await field(page, 'authors').fill('Ada Rossi & Smith && Sons');
    await field(page, 'series').fill('Saga');
    await field(page, 'number').fill('1,5');
    await field(page, 'number').press('Enter');

    await expect(form(page)).toHaveCount(0);
    await expect(card(page, 'Omega')).toBeFocused();
    expect(await edits(page)).toEqual([{
      leaseId: '00000000-0000-4000-8000-0000000000ee', bookId: id(1),
      changes: { title: 'Omega', authors: ['Ada Rossi', 'Smith & Sons'], series: 'Saga', seriesIndex: 1.5 },
    }]);
    expect(await providerCalls(page)).toEqual([]);

    // The form reads back what was written, in the same notation.
    await openMenu(page, 'Omega');
    await item(page, BOOK_ACTIONS.edit).click();
    await expect(field(page, 'authors')).toHaveValue('Ada Rossi & Smith && Sons');
    await expect(field(page, 'number')).toHaveValue('1.5');
  });

  test('a refused value says why, takes the focus and writes nothing', async ({ page }) => {
    await openForm(page);
    await field(page, 'year').fill('84');
    await save(page).click();
    await expect(field(page, 'year')).toBeFocused();
    await expect(field(page, 'year')).toHaveAttribute('aria-invalid', 'true');
    await expect(form(page).getByRole('alert')).toHaveText(LIBRARY.editProblems['not-a-year']);
    await field(page, 'year').fill('1984');
    await expect(form(page).getByRole('alert')).toHaveCount(0);
    expect(await edits(page)).toEqual([]);
  });

  for (const [name, line] of [['a rejected write', LIBRARY.actionFailed], ['a busy book', LIBRARY.actionBusy('Alpha')]] as const) {
    test(name + ' keeps the form and what was typed', async ({ page }) => {
      await openForm(page);
      await page.evaluate(busy => { if (busy) window.__actions.lease = 'deferred'; else window.__actions.rejectWrites = true; }, name === 'a busy book');
      await field(page, 'title').fill('Omega');
      await save(page).click();
      await expect(form(page).getByRole('alert')).toHaveText(line);
      await expect(field(page, 'title')).toHaveValue('Omega');
      await expect(save(page)).toBeEnabled();
    });
  }

  test('Escape discards what was typed; Save without a change writes nothing', async ({ page }) => {
    await openForm(page);
    await field(page, 'title').fill('Omega');
    await page.keyboard.press('Escape');
    await expect(form(page)).toHaveCount(0);
    await expect(card(page, 'Alpha')).toBeFocused();
    await openMenu(page, 'Alpha');
    await item(page, BOOK_ACTIONS.edit).click();
    await expect(field(page, 'title')).toHaveValue('Alpha');
    await save(page).click();
    await expect(form(page)).toHaveCount(0);
    expect(await edits(page)).toEqual([]);
  });

  test('every control is a 48 px target and nothing overflows at 200% text', async ({ page }) => {
    await openForm(page);
    await expectTargets(form(page).locator('input, button'), 48);
    await page.addStyleTag({ content: 'html { font-size: 200% !important; }' });
    expect(await form(page).evaluate(root => root.scrollWidth <= root.clientWidth)).toBe(true);
  });
});
