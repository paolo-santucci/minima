/* SPDX-License-Identifier: MPL-2.0 */
import { test, expect, type Locator, type Page } from '@playwright/test';
import { zipSync, strToU8 } from 'fflate';
import { PAGE_TOKENS, contrastRatio } from '../src/lib/appearance';

/**
 * The book menu's finished rows and the mark made by turning past the last page (bible §6.6).
 * The menu cases run over a fake `__TAURI_INTERNALS__` (frontend only); the past-the-end cases
 * run in the browser preview over IndexedDB.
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
  clear: 'applied' | 'deferred' | 'rejected';
  cleared: any[];
}
interface Setup {
  books?: ReturnType<typeof row>[];
  marks?: typeof MARKS;
  operations?: object[];
  highlights?: Record<string, ReturnType<typeof highlights>>;
  /** Alpha has a source file in the sync folder and a downloaded copy on this device. */
  source?: { listed: boolean; verified: boolean };
}
declare global { interface Window { __actions: Mock } }

async function installNative(page: Page, setup: Setup = {}) {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.addInitScript(({ books, marks, operations, local, source }) => {
    const states = Object.fromEntries(Object.entries(local).map(([id, items]) =>
      [id, { id, cfi: 'epubcfi(/6/4)', highlights: items, wordsPerMinute: 225, fraction: 0.42 }]));
    const mock: Window['__actions'] = {
      commands: [], commits: 0, lease: 'acquired', rejectWrites: false, states, clear: 'applied', cleared: [],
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
          if (mock.states[input.bookId]) mock.states[input.bookId] = { ...mock.states[input.bookId], highlights: [] };
          for (const item of marks) if (item.bookId === input.bookId) item.highlights = 0;
          mock.document = input.document;
          revision += 1;
          return { outcome: 'applied', revision };
        }
        case 'backfill_catalog_metadata': return { updated: 0, remaining: 0, failed: 0 };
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
        // Shelf, object transfer and cancel commands: empty or not-current answers.
        case 'list_remote_shelf':
          return source
            ? { scope: 'current', rows: [], unread: 0, listingComplete: true }
            : { scope: 'not-current', rows: [], unread: 0, listingComplete: false };
        case 'read_remote_thumbnail':
        case 'record_remote_object':
          return null;
        case 'match_listed_sources':
          return (args as unknown as { books: { bookId: string }[] }).books.map(({ bookId }) =>
            (source?.listed
              ? { bookId, presence: 'listed', rows: [file], objectConfirmed: false }
              : { bookId, presence: source ? 'absent' : 'unknown', rows: [], objectConfirmed: false }));
        case 'download_remote_object':
          throw { code: 'remote-file-gone', message: 'The remote file is gone.' };
        case 'cancel_remote_download':
        case 'cancel_remote_discovery':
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
        sources: [{ path: 'alpha.epub', revision: 'r1', size: 1024 }],
      },
    }] : [])],
    local: setup.highlights ?? { [id(1)]: highlights(2, 1) },
  });
  await page.goto('/');
  if (!setup.books) await expect(card(page, 'Alpha')).toHaveAccessibleName(/42% read/);
}

const card = (page: Page, title: string) =>
  page.locator('.library-row .book').filter({ has: page.locator('strong', { hasText: title }) });
const menu = (page: Page) => page.locator('.book-menu');
const item = (page: Page, name: string) => menu(page).getByRole('button', { name, exact: true });
const status = (page: Page) => page.locator('[data-lifecycle-status]');
const openMenu = (page: Page, title: string) => card(page, title).click({ button: 'right' });
/** Commands that reach a provider or transfer content; marking must use none. */
const providerCalls = (page: Page) => page.evaluate(() => window.__actions.commands.filter(name => /provider|_http|publication|verify|dropbox|webdav/.test(name)));

test.describe('the finished rows', () => {
  test('Mark as finished draws the disc at once; Mark as unfinished restores the bar', async ({ page }) => {
    await installNative(page);
    await openMenu(page, 'Alpha');
    await item(page, 'Mark as finished').click();
    await expect(card(page, 'Alpha')).toHaveAccessibleName(/finished/);
    await expect(card(page, 'Alpha').locator('.read-disc')).toHaveCount(1);
    await expect(menu(page)).toHaveCount(0);
    await expect(card(page, 'Alpha')).toBeFocused();
    await expect(page.locator('dialog, [data-lifecycle-confirmation]')).toHaveCount(0);
    await expect(status(page)).toHaveCount(0);

    await openMenu(page, 'Alpha');
    await item(page, 'Mark as unfinished').click();
    await expect(card(page, 'Alpha')).toHaveAccessibleName(/42% read/);
    await expect(card(page, 'Alpha').locator('.read-bar')).toHaveCount(1);
    expect(await page.evaluate(() => window.__actions.commits)).toBe(2);
    // Only the journal was written: no position or highlight command ran.
    expect(await page.evaluate(() => window.__actions.commands.filter(name => /reading_state|highlight/.test(name)))).toEqual([]);
    expect(await providerCalls(page)).toEqual([]);
  });

  for (const failure of [
    { name: 'a busy book', title: 'Alpha', choose: 'Mark as finished', line: '“Alpha” is in use. Try again in a moment.', mark: /42% read/ },
    { name: 'a rejected write', title: 'Alpha', choose: 'Mark as finished', line: 'That didn’t work. Nothing was changed.', mark: /42% read/ },
    { name: 'a stale basis', title: 'Bravo', choose: 'Mark as unfinished', line: '“Bravo” changed. Nothing was changed. Try again.', mark: /finished/ },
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
      await expect(menu(page)).toHaveCount(0);
      await expect(card(page, failure.title)).toBeFocused();
      await expect(card(page, failure.title)).toHaveAccessibleName(failure.mark);
      expect(await page.evaluate(() => window.__actions.commits)).toBe(0);
      expect(await providerCalls(page)).toEqual([]);
    });
  }

  test('the rows are 48 px targets and work from the keyboard', async ({ page }) => {
    await installNative(page);
    const toggle = page.getByRole('button', { name: 'Book actions', exact: true }).first();
    await toggle.press('Enter');
    await expect(item(page, 'Mark as finished')).toBeFocused();
    await expect(menu(page).getByRole('button')).toHaveText(['Mark as finished', 'Clear highlights and notes', 'Cancel']);
    for (const button of await menu(page).getByRole('button').all()) {
      const box = (await button.boundingBox())!;
      expect(box.width).toBeGreaterThanOrEqual(48);
      expect(box.height).toBeGreaterThanOrEqual(48);
    }
    await page.keyboard.press('Enter');
    await expect(card(page, 'Alpha')).toHaveAccessibleName(/finished/);
  });
});

const dialog = (page: Page) => page.locator('dialog.confirm-dialog');
const button = (page: Page, name: string) => dialog(page).getByRole('button', { name, exact: true });
async function askClear(page: Page, title = 'Alpha') {
  await openMenu(page, title);
  await item(page, 'Clear highlights and notes').click();
  await expect(dialog(page)).toBeVisible();
}
const clearCalls = (page: Page) => page.evaluate(() => window.__actions.cleared);

test.describe('a book backed by a listed source', () => {
  for (const [name, source, offered] of [
    ['whose source is gone', { listed: false, verified: false }, 1],
    ['listed and without a verified copy', { listed: true, verified: false }, 0],
    ['listed with a verified copy', { listed: true, verified: true }, 1],
  ] as const) {
    test(`Remove downloaded copy for a book ${name}: ${offered ? 'offered' : 'left out'}`, async ({ page }) => {
      await installNative(page, { source });
      await expect.poll(() => page.evaluate(() => window.__actions.commands.includes('match_listed_sources'))).toBe(true);
      await openMenu(page, 'Alpha');
      await expect(item(page, 'Remove from library')).toBeVisible();
      await expect(item(page, 'Remove downloaded copy')).toHaveCount(offered);
    });
  }
});

test.describe('clear highlights and notes', () => {
  test('the dialog counts, names the book and focuses Cancel; Cancel and Escape change nothing', async ({ page }) => {
    await installNative(page, { highlights: { [id(1)]: highlights(42, 7) } });
    await askClear(page);
    await expect(dialog(page)).toHaveAccessibleName('Clear 42 highlights and 7 notes?');
    await expect(dialog(page).locator('p')).toHaveText('They are removed from “Alpha” on all your devices. This can’t be undone. Your reading position stays.');
    await expect(button(page, 'Cancel')).toBeFocused();
    await expect(menu(page)).toHaveCount(0);
    for (const control of await dialog(page).getByRole('button').all()) {
      const box = (await control.boundingBox())!;
      expect(box.width).toBeGreaterThanOrEqual(48);
      expect(box.height).toBeGreaterThanOrEqual(48);
    }
    await page.keyboard.press('Enter');
    await expect(dialog(page)).toHaveCount(0);
    await expect(card(page, 'Alpha')).toBeFocused();
    await askClear(page);
    await page.keyboard.press('Escape');
    await expect(dialog(page)).toHaveCount(0);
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

  test('the row is absent without highlights and present for journal-only ones', async ({ page }) => {
    const journalOnly = highlight(9, '');
    await installNative(page, {
      highlights: {}, marks: [{ ...MARKS[0], highlights: 0 }, MARKS[1]],
      operations: [finishedOp(1, id(2)), {
        kind: 'highlight', id: '00000000-0000-4000-8000-000000000009', bookId: id(1), highlightId: journalOnly.id, parents: [], value: journalOnly,
      }],
    });
    await openMenu(page, 'Bravo');
    await expect(menu(page).getByRole('button')).toHaveText(['Mark as unfinished', 'Cancel']);
    await page.keyboard.press('Escape');
    await askClear(page);
    await expect(dialog(page)).toHaveAccessibleName('Clear 1 highlight?');
  });

  test('Clear removes the counted highlights and keeps position, finished state and other books', async ({ page }) => {
    await installNative(page, {
      highlights: { [id(1)]: highlights(2, 1), [id(2)]: highlights(3, 0) },
      marks: [MARKS[0], { ...MARKS[1], highlights: 3 }],
    });
    await askClear(page);
    await button(page, 'Clear').click();
    await expect(dialog(page)).toHaveCount(0);
    await expect(card(page, 'Alpha')).toBeFocused();
    await expect(card(page, 'Alpha')).toHaveAccessibleName(/42% read/);
    await expect(card(page, 'Bravo')).toHaveAccessibleName(/finished/);
    const [input, ...more] = await clearCalls(page);
    expect(more).toEqual([]);
    expect(input).toMatchObject({ bookId: id(1), leaseId: '00000000-0000-4000-8000-0000000000ee' });
    expect(input.expected).toMatchObject({ cfi: 'epubcfi(/6/4)', fraction: 0.42 });
    await openMenu(page, 'Alpha');
    await expect(menu(page).getByRole('button')).toHaveText(['Mark as finished', 'Cancel']);
    await page.keyboard.press('Escape');
    await askClear(page, 'Bravo');
    await expect(dialog(page)).toHaveAccessibleName('Clear 3 highlights?');
    await expect(status(page)).toHaveCount(0);
    expect(await providerCalls(page)).toEqual([]);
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
      await button(page, 'Clear').click();
      await expect(status(page)).toHaveText(failure.line);
      await expect(page.getByRole('status').filter({ hasText: failure.line })).toHaveCount(1);
      await expect(dialog(page)).toHaveCount(0);
      await expect(card(page, 'Alpha')).toBeFocused();
      expect(await page.evaluate(() => window.__actions.states['1'.padStart(64, '0')].highlights.length)).toBe(2);
    });
  }

  test('Escape inside a series folder closes only the dialog', async ({ page }) => {
    const series = BOOKS.map((book, index) => ({ ...book, series: 'Saga', seriesIndex: index + 1 }));
    await installNative(page, { books: series as any });
    await page.locator('.series-card').click();
    await expect(card(page, 'Alpha')).toBeVisible();
    await askClear(page);
    await page.keyboard.press('Escape');
    await expect(dialog(page)).toHaveCount(0);
    await expect(page.locator('dialog.series-folder')).toBeVisible();
    await expect(card(page, 'Alpha')).toBeFocused();
  });

  test('a title with markup is shown as text', async ({ page }) => {
    const title = '<img src=x onerror="window.__pwned=1">';
    await installNative(page, { books: [row(id(1), title)] });
    await askClear(page, title);
    await expect(dialog(page).locator('p')).toContainText('“' + title + '”');
    await expect(dialog(page).locator('img')).toHaveCount(0);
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
    await page.locator('input[type=file]').first().setInputFiles({ name: 'alpha.epub', mimeType: 'application/epub+zip', buffer: FIXTURE });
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
    await expect(menu(page).getByRole('button')).toHaveText(['Mark as finished', 'Cancel']);
    await page.reload();
    await openMenu(page, 'Alpha');
    await expect(menu(page).getByRole('button')).toHaveText(['Mark as finished', 'Cancel']);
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
    await page.locator('input[type=file]').first().setInputFiles({ name: 'alpha.epub', mimeType: 'application/epub+zip', buffer: FIXTURE });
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
  const rgb = (hex: string) => 'rgb(' + [1, 3, 5].map(at => parseInt(hex.slice(at, at + 2), 16)).join(', ') + ')';
  const hexOf = (value: string) => '#' + value.match(/\d+/g)!.slice(0, 3).map(part => Number(part).toString(16).padStart(2, '0')).join('');
  /** The colours an element paints: text, fill and edge, and those of its drawn pseudo-element. */
  const painted = (target: Locator) => target.evaluateAll(elements => elements.flatMap(element =>
    [getComputedStyle(element), getComputedStyle(element, '::before')].flatMap((style, pseudo) => {
      if (pseudo && style.content === 'none') return [];
      const colours = [style.color, style.backgroundColor];
      if (parseFloat(style.borderTopWidth) > 0) colours.push(style.borderTopColor);
      return colours.filter(colour => colour !== 'rgba(0, 0, 0, 0)');
    })));
  async function expectTargets(controls: Locator) {
    for (const control of await controls.all()) {
      const box = (await control.boundingBox())!;
      expect(Math.min(box.width, box.height)).toBeGreaterThanOrEqual(48);
    }
  }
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
      await page.locator('input[type=file]').first().setInputFiles({ name: 'alpha.epub', mimeType: 'application/epub+zip', buffer: FIXTURE });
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
      await expect(menu(page).getByRole('button')).toHaveText(['Mark as finished', 'Clear highlights and notes', 'Cancel']);
      await page.mouse.move(0, 0);
      await expectBibleColours(page.locator('.book-menu, .book-menu button, .book-menu hr'));
      await expectTargets(menu(page).getByRole('button'));
      await item(page, 'Mark as finished').click();
      const disc = card(page, 'Alpha').locator('.read-disc');
      await expect(disc).toHaveCount(1);
      await expectBibleColours(disc);
      const check = await disc.evaluate(element => getComputedStyle(element).color);
      expect(contrastRatio(hexOf(check), hexOf(await background(disc)))).toBeGreaterThanOrEqual(3);
      await page.reload();
      await expect(card(page, 'Alpha')).toHaveAccessibleName(/finished/);

      await openMenu(page, 'Alpha');
      await item(page, 'Mark as unfinished').click();
      await expect(card(page, 'Alpha')).toHaveAccessibleName(/42% read/);
      await page.reload();
      await expect(card(page, 'Alpha')).toHaveAccessibleName(/42% read/);

      await askClear(page);
      await page.mouse.move(0, 0);
      await expectBibleColours(page.locator('dialog.confirm-dialog, dialog.confirm-dialog :is(h2, p, button)'));
      await expectTargets(dialog(page).getByRole('button'));
      await button(page, 'Clear').click();
      await expect(dialog(page)).toHaveCount(0);
      await openMenu(page, 'Alpha');
      await expect(menu(page).getByRole('button')).toHaveText(['Mark as finished', 'Cancel']);
      await page.reload();
      await openMenu(page, 'Alpha');
      await expect(menu(page).getByRole('button')).toHaveText(['Mark as finished', 'Cancel']);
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
