/* SPDX-License-Identifier: MPL-2.0 */
import { test, expect, type Frame, type Page, type Download } from '@playwright/test';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { zipSync, strToU8 } from 'fflate';
import { selectionBar, selectRange, tapHighlight } from './support/annotation';
import { EXPORT, SETTINGS } from './support/names';
import { settingsPage } from './support/sync-ui';
import { chooseFiles } from './support/import';

/**
 * Import and export outcomes at the UI boundary (spec M5 FR-01, FR-02, FR-03, FR-08, FR-09, NFR-03).
 * The browser-preview tests run against IndexedDB; the native tests inject a fake
 * __TAURI_INTERNALS__ whose default branch throws, so a command this file does not
 * model fails loudly instead of silently succeeding.
 */

const fixture = (marker: string) => Buffer.from(zipSync({
  mimetype: [strToU8('application/epub+zip'), { level: 0 }],
  'META-INF/container.xml': strToU8('<container xmlns="urn:oasis:names:tc:opendocument:xmlns:container" version="1.0"><rootfiles><rootfile full-path="book.opf" media-type="application/oebps-package+xml"/></rootfiles></container>'),
  'book.opf': strToU8('<package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="id"><metadata xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:identifier id="id">urn:uuid:' + marker + '</dc:identifier><dc:title>Minima Fixture</dc:title><dc:language>en</dc:language><dc:creator>Test Author</dc:creator><meta property="dcterms:modified">2026-01-01T00:00:00Z</meta></metadata><manifest><item id="nav" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav"/><item id="one" href="one.xhtml" media-type="application/xhtml+xml"/><item id="two" href="two.xhtml" media-type="application/xhtml+xml"/></manifest><spine><itemref idref="one"/><itemref idref="two"/></spine></package>'),
  'nav.xhtml': strToU8('<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops"><head><title>Contents</title></head><body><nav epub:type="toc"><ol><li><a href="one.xhtml">Chapter 1</a></li><li><a href="two.xhtml">Chapter 2</a></li></ol></nav></body></html>'),
  'one.xhtml': strToU8('<html xmlns="http://www.w3.org/1999/xhtml"><head><title>One</title></head><body><h1>Chapter 1</h1><p>Reading is the quiet beginning.</p></body></html>'),
  'two.xhtml': strToU8('<html xmlns="http://www.w3.org/1999/xhtml"><head><title>Two</title></head><body><h1>Chapter 2</h1><p>Another quiet page.</p></body></html>'),
}));

const FIXTURE = fixture('minima-files');
const FINGERPRINT = createHash('sha256').update(FIXTURE).digest('hex');
const METADATA = { title: 'Minima Fixture', author: 'Test Author', filename: 'fixture.epub' };
const LEASE = '00000000-0000-4000-8000-0000000000ee';
const HIGHLIGHT_TEXT = 'Reading is the quiet beginning.';
const SECRET_PATH = '/home/user/secret.md';
const STATUS_NAME = /(min left in chapter|End of chapter|Chapter time unavailable)/;

const readerStatus = (page: Page) => page.getByRole('button', { name: STATUS_NAME });
/** The keyboard way into the reading controls (bible §6.2); the status line itself switches time and pages. */
const openControls = (page: Page) => page.getByRole('button', { name: 'Reading controls', exact: true }).press('Enter');

const epubInput = (page: Page, name: string, buffer: Buffer) => chooseFiles(page, { name, buffer });
/** The passing notice of an import; the alert of a failed one is `.notice.error`. */
const toast = (page: Page) => page.locator('.notice[role="status"]');

/** Counts rows of the browser-preview store; the app has opened the database before the first call. */
async function storedBooks(page: Page): Promise<number> {
  return page.evaluate(() => new Promise<number>((resolve, reject) => {
    const request = indexedDB.open('minima-poc');
    request.onerror = () => reject(request.error);
    request.onsuccess = () => {
      const db = request.result;
      const count = db.transaction('books', 'readonly').objectStore('books').count();
      count.onsuccess = () => { db.close(); resolve(count.result); };
      count.onerror = () => reject(count.error);
    };
  }));
}

/** An import never leaves the library (LIB-017): the shelf is there and no reader opened. */
async function expectInLibrary(page: Page) {
  await expect(page.getByRole('button', { name: 'Import EPUB' })).toBeEnabled();
  await expect(page.getByRole('region', { name: 'Reader' })).toHaveCount(0);
}

test.describe('browser-preview import', () => {
  test('valid EPUB is imported; identical bytes under another name stay one record', async ({ page }) => {
    await page.goto('/');
    await expect(page.getByText('Nothing but the book')).toBeVisible();
    expect(await storedBooks(page)).toBe(0);

    await epubInput(page, 'fixture.epub', FIXTURE);
    await expect(toast(page)).toHaveText('1 book added to the library.');
    await expectInLibrary(page);
    await expect(page.getByRole('button', { name: 'Import EPUB' })).toBeFocused();
    await expect(page.getByRole('button', { name: /Minima Fixture/ })).toHaveCount(1);
    expect(await storedBooks(page)).toBe(1);

    await epubInput(page, 'renamed-copy.epub', FIXTURE);
    await expect(toast(page)).toHaveText('1 book was already in the library.');
    await expectInLibrary(page);
    await expect(page.getByRole('button', { name: /Minima Fixture/ })).toHaveCount(1);
    expect(await storedBooks(page)).toBe(1);
  });

  test('several files are imported together and the library lists them all', async ({ page }) => {
    await page.goto('/');
    await expect(page.locator('.library > input[type=file]')).toHaveAttribute('multiple', '');
    await chooseFiles(page, ...['one', 'two', 'three'].map(name => ({ name: name + '.epub', buffer: fixture(name) })));
    await expect(toast(page)).toHaveText('3 books added to the library.');
    await expectInLibrary(page);
    await expect(page.locator('.shelf .book')).toHaveCount(3);
    expect(await storedBooks(page)).toBe(3);
  });

  test('a bad file does not stop the others, and the notice names it with the reason', async ({ page }) => {
    await page.goto('/');
    await chooseFiles(page,
      { name: 'one.epub', buffer: fixture('one') },
      { name: 'not-a-book.epub', buffer: Buffer.from('plain text, not a zip archive') },
      { name: 'two.epub', buffer: fixture('two') });
    const alert = page.locator('.notice.error[role="alert"]');
    await expect(alert).toContainText('2 books added to the library.');
    await expect(alert).toContainText('1 file was not imported:');
    await expect(alert).toContainText('not-a-book.epub: This file could not be opened as an EPUB.');
    await expect(toast(page)).toHaveCount(0);
    await expect(page.locator('.shelf .book')).toHaveCount(2);
    await alert.getByRole('button', { name: 'Dismiss' }).click();
    await expect(alert).toHaveCount(0);
  });

  test('many failures scroll inside the notice and leave Dismiss in view', async ({ page }) => {
    await page.setViewportSize({ width: 360, height: 640 });
    await page.goto('/');
    await chooseFiles(page, ...Array.from({ length: 30 }, (_, n) => ({ name: 'a-rather-long-file-name-without-spaces-' + n + '.epub', buffer: Buffer.from('no book ' + n) })));
    const alert = page.locator('.notice.error[role="alert"]');
    await expect(alert).toContainText('30 files were not imported:');
    const box = (await alert.boundingBox())!;
    expect(box.y + box.height).toBeLessThan(640);
    expect(await alert.evaluate(element => element.scrollWidth <= element.clientWidth)).toBe(true);
    await expect(alert.getByRole('button', { name: 'Dismiss' })).toBeInViewport({ ratio: 1 });
  });

  test('a text file renamed .epub is refused with a category and stores nothing', async ({ page }) => {
    await page.goto('/');
    await expect(page.getByText('Nothing but the book')).toBeVisible();
    await epubInput(page, 'not-a-book.epub', Buffer.from('plain text, not a zip archive'));
    const alert = page.locator('.notice.error[role="alert"]');
    await expect(alert).toContainText('could not be opened as an EPUB');
    await expect(alert).toContainText('Nothing was added to the library');
    await expect(alert).not.toContainText('not-a-book');
    expect(await storedBooks(page)).toBe(0);
    await expect(page.getByRole('button', { name: 'Import EPUB' })).toBeEnabled();
    await expect(page.getByText('Opening book…')).toHaveCount(0);
  });

  /** A seeded library makes "unchanged" observable: one row and one record must survive the cancel. */
  async function seededLibrary(page: Page) {
    await page.goto('/');
    await epubInput(page, 'fixture.epub', FIXTURE);
    await expect(page.getByRole('button', { name: /Minima Fixture/ })).toBeEnabled();
    expect(await storedBooks(page)).toBe(1);
    // A reload takes the import's own toast away, so any later notice belongs to the cancelled choice.
    await page.reload();
    await expect(page.getByRole('button', { name: /Minima Fixture/ })).toBeEnabled();
  }
  async function expectUnchanged(page: Page) {
    await expect(page.getByRole('button', { name: /Minima Fixture/ })).toHaveCount(1);
    expect(await storedBooks(page)).toBe(1);
    await expect(page.getByRole('button', { name: 'Import EPUB' })).toBeEnabled();
    await expect(page.getByText('Opening book…')).toHaveCount(0);
    await expect(page.locator('.notice')).toHaveCount(0);
  }

  test('an empty FileList is the cancel path and leaves the library unchanged', async ({ page }) => {
    await seededLibrary(page);
    await page.locator('.library input[type=file]').setInputFiles([]);
    await expectUnchanged(page);
  });

  test('the file input cancel event leaves the library unchanged', async ({ page, browserName }) => {
    // OQ-19: WebKit does not reliably emit the chooser cancel event under Playwright.
    test.skip(browserName === 'webkit', 'WebKit asserts only the empty-FileList cancel path (OQ-19)');
    await seededLibrary(page);
    await page.locator('.library input[type=file]').evaluate(input => input.dispatchEvent(new Event('cancel')));
    await expectUnchanged(page);
  });
});

type Selection = { token: string; content: string | null; filename: string } | null;
type NativeOptions = {
  library?: { id: string; title: string; author: string; filename: string }[];
  importResult?: 'imported' | 'duplicate' | 'malformed';
  /** One entry per choose_obsidian_note call; the last one repeats. */
  selections?: Selection[];
  /** Error thrown by write_obsidian_note per token; a missing token succeeds. */
  writeErrors?: Record<string, unknown>;
  /** true: always; 'first': only the mount-time probe; false: never. */
  capability?: boolean | 'first';
  highlight?: boolean;
  /** The granted vault; without it none was chosen. */
  vault?: { name: string; lookup: Record<string, unknown> | { code: string }; reachable?: boolean };
  /** The folder the vault picker answers; without it the picker is cancelled. */
  picked?: string;
  /** Error thrown by create_vault_quote. */
  quoteError?: Record<string, unknown>;
  /** Stored setting values. */
  settings?: Record<string, string>;
};

async function installNativeMock(page: Page, options: NativeOptions) {
  await page.addInitScript(({ options, fixtureBase64, lease, highlightText }) => {
    const calls: { command: string; args: Record<string, any> }[] = [];
    const library = [...(options.library ?? [])];
    let state: unknown = options.highlight ? {
      id: library[0]?.id ?? '', cfi: null, wordsPerMinute: 225,
      highlights: [{ id: '00000000-0000-4000-8000-000000000040', cfi: 'epubcfi(/6/2!/4/4,/1:0,/1:31)', section: 0,
        chapter: 'Chapter 1', offset: 0, text: highlightText, note: '', createdAt: '2026-01-01T00:00:00.000Z' }],
    } : null;
    let probes = 0;
    let chosen = 0;
    const settings = { secureStorage: 'available', provider: null };
    const stored: Record<string, string> = { ...options.settings };
    const vaultView = (name: string | null, reachable = name !== null) => ({ supported: true, name, reachable, folderPicker: reachable });
    let vault = vaultView(options.vault?.name ?? null, options.vault ? options.vault.reachable !== false : false);
    Object.assign(window, {
      isTauri: true,
      __calls: calls,
      __TAURI_INTERNALS__: {
        transformCallback: () => 0,
        invoke: async (command: string, args: Record<string, any> = {}) => {
          calls.push({ command, args });
          switch (command) {
            case 'list_reading_marks': return { items: [] };
            case 'list_library': return library;
            case 'read_sync_settings': return settings;
            case 'take_highlight_link': return null;
            case 'supports_obsidian_file_export': {
              probes += 1;
              return options.capability === 'first' ? probes === 1 : options.capability !== false;
            }
            case 'import_local_publication':
              if (options.importResult === 'malformed') throw { code: 'malformed' };
              if (options.importResult === 'duplicate') return { status: 'duplicate' };
              library.push({ ...args.book });
              return { status: 'imported' };
            case 'acquire_book_lease': return { kind: 'acquired', leaseId: lease };
            case 'release_book_lease': return { released: true };
            case 'read_reading_state_v2': return state;
            case 'write_leased_reading_state': state = args.input.state; return { saved: true };
            case 'read_publication_v2': return Uint8Array.from(atob(fixtureBase64), c => c.charCodeAt(0)).buffer;
            case 'settings_load':
              return Object.entries(stored).map(([key, value]) => ({ key, value: JSON.stringify(value) }));
            case 'settings_save': stored[args.key] = JSON.parse(args.value); return null;
            case 'read_vault': return vault;
            case 'choose_vault_folder':
              if (!options.picked) return null;
              return vault = vaultView(options.picked);
            case 'list_vault_folders': return [];
            case 'read_book_details':
              return { subtitle: null, authors: null, published: '1813', publisher: null, language: 'en', series: null, seriesIndex: null,
                isbn10: null, isbn13: null, subjects: ['Fiction'], pages: 320 };
            case 'find_vault_note': {
              const lookup = options.vault?.lookup ?? { status: 'missing' };
              if ('code' in lookup) throw lookup;
              return lookup;
            }
            case 'create_vault_quote':
              if (options.quoteError) throw options.quoteError;
              return args.quote.stem + '.md';
            case 'share_note': return null;
            case 'create_vault_note': return args.note.stem + (args.note.kind === 'canvas' ? '.canvas' : '.md');
            case 'choose_obsidian_note': {
              const list = options.selections ?? [null];
              const selection = list[Math.min(chosen, list.length - 1)];
              chosen += 1;
              return selection;
            }
            case 'write_obsidian_note': {
              const failure = (options.writeErrors ?? {})[args.token];
              if (failure !== undefined) throw failure;
              return null;
            }
            // The catalog metadata backfill has nothing to do in this fixture.
            case 'backfill_catalog_metadata': return { updated: 0, remaining: 0, failed: 0 };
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
        },
      },
    });
  }, { options, fixtureBase64: FIXTURE.toString('base64'), lease: LEASE, highlightText: HIGHLIGHT_TEXT });
}

const callsOf = (page: Page, command: string) => page.evaluate(name =>
  (window as unknown as { __calls: { command: string; args: Record<string, any> }[] }).__calls
    .filter(call => call.command === name).map(call => call.args), command);

test.describe('native-mocked import', () => {
  test('the native file picker gets no type filter, which the portal shows as invalid text', async ({ page }) => {
    await installNativeMock(page, {});
    await page.goto('/');
    await expect(page.getByText('Nothing but the book')).toBeVisible();
    await expect(page.locator('input[type=file]')).not.toHaveAttribute('accept');
  });

  test('an imported book is listed and not opened', async ({ page }) => {
    await installNativeMock(page, { importResult: 'imported' });
    await page.goto('/');
    await expect(page.getByText('Nothing but the book')).toBeVisible();
    await epubInput(page, 'fixture.epub', FIXTURE);
    await expect(page.getByRole('button', { name: /Minima Fixture/ })).toBeEnabled();
    await expectInLibrary(page);
    const imports = await callsOf(page, 'import_local_publication');
    expect(imports).toHaveLength(1);
    expect(imports[0].book).toMatchObject({ id: FINGERPRINT, title: 'Minima Fixture', filename: 'fixture.epub' });
    expect(await callsOf(page, 'acquire_book_lease')).toHaveLength(0);
  });

  test('a duplicate says so and adds no second row', async ({ page }) => {
    await installNativeMock(page, { importResult: 'duplicate', library: [{ id: FINGERPRINT, ...METADATA }] });
    await page.goto('/');
    await expect(page.getByRole('button', { name: /Minima Fixture/ })).toHaveCount(1);
    await epubInput(page, 'another-name.epub', FIXTURE);
    await expect(toast(page)).toHaveText('1 book was already in the library.');
    await expectInLibrary(page);
    expect(await callsOf(page, 'import_local_publication')).toHaveLength(1);
    await expect(page.getByRole('button', { name: /Minima Fixture/ })).toHaveCount(1);
  });

  test('a malformed refusal shows its category and leaves zero rows', async ({ page }) => {
    await installNativeMock(page, { importResult: 'malformed' });
    await page.goto('/');
    await expect(page.getByText('Nothing but the book')).toBeVisible();
    await epubInput(page, 'broken.epub', FIXTURE);
    const alert = page.locator('.notice.error[role="alert"]');
    await expect(alert).toContainText('damaged or malformed');
    await expect(alert).toContainText('Nothing was added to the library');
    expect(await callsOf(page, 'import_local_publication')).toHaveLength(1);
    expect(await callsOf(page, 'acquire_book_lease')).toHaveLength(0);
    await expect(page.getByText('Nothing but the book')).toBeVisible();
    await expect(page.getByRole('button', { name: /Minima Fixture/ })).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'Import EPUB' })).toBeEnabled();
  });

  test('the fake IPC still rejects commands it does not model', async ({ page }) => {
    await installNativeMock(page, {});
    await page.goto('/');
    const message = await page.evaluate(async () => {
      try {
        await (window as unknown as { __TAURI_INTERNALS__: { invoke(c: string): Promise<unknown> } }).__TAURI_INTERNALS__.invoke('not_a_command');
        return 'resolved';
      } catch (error) { return error instanceof Error ? error.message : String(error); }
    });
    expect(message).toBe('Unexpected native command: not_a_command');
  });
});

async function openReaderWithControls(page: Page) {
  await page.goto('/');
  await page.getByRole('button', { name: /Minima Fixture/ }).click();
  await expect(readerStatus(page)).toBeVisible({ timeout: 20000 });
  await openControls(page);
  await page.getByRole('button', { name: 'Contents', exact: true }).click();
  await page.getByRole('button', { name: 'Export', exact: true }).click();
}
/** Opens the same sheet from the book's actions in the library; the book itself, which takes the focus back. */
async function openLibraryExport(page: Page) {
  await page.goto('/');
  const card = page.locator('button.book').filter({ hasText: 'Minima Fixture' });
  await card.click({ button: 'right' });
  await page.getByRole('button', { name: 'Export…', exact: true }).click();
  return card;
}
const nativeExportOptions = (extra: NativeOptions): NativeOptions =>
  ({ library: [{ id: FINGERPRINT, ...METADATA }], highlight: true, capability: true, ...extra });
const exportNotice = (page: Page) => page.locator('.notice').filter({ hasNotText: 'Opening book' });
const saveToVault = (page: Page) => page.getByRole('button', { name: 'Save to vault' });
/** The save dialog, whatever vault is chosen. */
const saveWithDialog = (page: Page) => page.getByRole('button', { name: 'Export Markdown…' });
async function readDownload(download: Download) {
  const path = await download.path();
  if (!path) throw new Error('Missing downloaded Markdown');
  return readFile(path, 'utf8');
}

test('from the library the export sheet is a card under the book', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 900 }); // room for all its rows under the book
  await installNativeMock(page, nativeExportOptions({}));
  const card = await openLibraryExport(page);
  const sheet = page.getByRole('dialog', { name: 'Export', exact: true });
  await expect(saveToVault(page)).toBeVisible();
  const [book, box] = [(await card.boundingBox())!, (await sheet.boundingBox())!];
  expect(Math.round(box.y - book.y - book.height)).toBe(8);
  expect(Math.round(box.x)).toBe(Math.round(Math.max(book.x, 16)));
});

test.describe('export outcomes', () => {
  test('cancelled shows non-success text and never "Saved"', async ({ page }) => {
    await installNativeMock(page, nativeExportOptions({ selections: [null] }));
    await openReaderWithControls(page);
    await saveWithDialog(page).click();
    const notice = exportNotice(page);
    await expect(notice).toHaveAttribute('role', 'alert');
    await expect(notice).toContainText('Export cancelled. Nothing was written.');
    await expect(notice).not.toContainText(/saved/i);
    expect(await callsOf(page, 'write_obsidian_note')).toHaveLength(0);
  });

  test('denied offers a copy that downloads the merged note; the destination is not written', async ({ page }) => {
    const token = 'token-denied';
    await installNativeMock(page, nativeExportOptions({
      selections: [{ token, content: null, filename: 'vault-note.md' }],
      writeErrors: { [token]: { code: 'denied', message: SECRET_PATH } },
    }));
    await openReaderWithControls(page);
    await saveWithDialog(page).click();
    const notice = exportNotice(page);
    await expect(notice).toHaveAttribute('role', 'alert');
    await expect(notice).toContainText('not allowed to write');
    await expect(notice).not.toContainText(/saved/i);
    await expect(notice).not.toContainText(SECRET_PATH);
    expect(await callsOf(page, 'write_obsidian_note')).toHaveLength(1);

    const downloaded = page.waitForEvent('download');
    await notice.getByRole('button', { name: 'Download a copy' }).click();
    const download = await downloaded;
    expect(download.suggestedFilename()).toBe('vault-note.md');
    const copy = await readDownload(download);
    expect(copy).toContain('> ' + HIGHLIGHT_TEXT);
    expect(copy).toContain('<!-- minima-begin:v1:');
    await expect(exportNotice(page)).toContainText('A copy of the note was downloaded.');
    // The copy path never writes again: the destination stays as the denied write left it.
    expect(await callsOf(page, 'write_obsidian_note')).toHaveLength(1);
  });

  test('refused shows the reason without path or note content and offers no copy', async ({ page }) => {
    const token = 'token-changed';
    const consoleText: string[] = [];
    page.on('console', message => consoleText.push(message.text()));
    await installNativeMock(page, nativeExportOptions({
      selections: [{ token, content: null, filename: 'vault-note.md' }],
      writeErrors: { [token]: { code: 'changed', message: SECRET_PATH + ' ' + HIGHLIGHT_TEXT + ' Authorization: Bearer x' } },
    }));
    await openReaderWithControls(page);
    await saveWithDialog(page).click();
    const notice = exportNotice(page);
    await expect(notice).toHaveAttribute('role', 'alert');
    await expect(notice).toContainText('The note changed after you chose it');
    await expect(notice).not.toContainText(/saved\b/i);
    for (const forbidden of [SECRET_PATH, HIGHLIGHT_TEXT, 'Bearer', '/home']) {
      await expect(notice).not.toContainText(forbidden);
      expect(consoleText.join('\n')).not.toContain(forbidden);
    }
    await expect(notice.getByRole('button', { name: 'Download a copy' })).toHaveCount(0);
  });

  test('saved reports success from the single write', async ({ page }) => {
    await installNativeMock(page, nativeExportOptions({ selections: [{ token: 'token-ok', content: null, filename: 'vault-note.md' }] }));
    await openReaderWithControls(page);
    await saveWithDialog(page).click();
    const notice = exportNotice(page);
    await expect(notice).toHaveAttribute('role', 'status');
    await expect(notice).toContainText('Note saved.');
    const writes = await callsOf(page, 'write_obsidian_note');
    expect(writes).toHaveLength(1);
    expect(writes[0].token).toBe('token-ok');
    expect(writes[0].content).toContain('> ' + HIGHLIGHT_TEXT);
  });

  test('a book is exported from the library actions with its stored highlights, and the focus returns to it', async ({ page }) => {
    await installNativeMock(page, nativeExportOptions({ selections: [{ token: 'token-library', content: null, filename: 'vault-note.md' }] }));
    const card = await openLibraryExport(page);
    await saveWithDialog(page).click();
    await expect(exportNotice(page)).toContainText('Note saved.');
    const writes = await callsOf(page, 'write_obsidian_note');
    expect(writes).toHaveLength(1);
    expect(writes[0].content).toContain('> ' + HIGHLIGHT_TEXT);
    await page.keyboard.press('Escape');
    await expect(page.getByRole('dialog')).toHaveCount(0);
    await expect(card).toBeFocused();
  });

  test('capability probe false after mount gives a download copy and zero write calls', async ({ page }) => {
    await installNativeMock(page, nativeExportOptions({ capability: 'first' }));
    await openReaderWithControls(page);
    await saveWithDialog(page).click();
    const notice = exportNotice(page);
    await expect(notice).toContainText('not available here');
    await expect(notice).not.toContainText(/saved/i);
    const downloaded = page.waitForEvent('download');
    await notice.getByRole('button', { name: 'Download a copy' }).click();
    expect(await readDownload(await downloaded)).toContain('> ' + HIGHLIGHT_TEXT);
    expect(await callsOf(page, 'choose_obsidian_note')).toHaveLength(0);
    expect(await callsOf(page, 'write_obsidian_note')).toHaveLength(0);
  });

  test('on mobile the note is shared, and written to the vault once there is one', async ({ page }) => {
    const share = page.getByRole('button', { name: 'Share note… As text and a Markdown file', exact: true });
    await installNativeMock(page, nativeExportOptions({ capability: false }));
    await openReaderWithControls(page);
    await share.click();
    await expect.poll(async () => (await callsOf(page, 'share_note')).length).toBe(1);
    const [{ note }] = await callsOf(page, 'share_note');
    expect(note.stem).toBe('Minima Fixture - Test Author');
    expect(note.content).toContain('> ' + HIGHLIGHT_TEXT);
    await expect(exportNotice(page)).toHaveCount(0);

    await installNativeMock(page, nativeExportOptions({ capability: false, vault: { name: 'Reading', lookup: { status: 'missing' } } }));
    await openReaderWithControls(page);
    await expect(page.locator('.sheet-row')).toHaveCount(3);
    await expect(share).toBeVisible();
    await saveToVault(page).click();
    await expect(exportNotice(page)).toContainText('Note saved.');
    expect(await callsOf(page, 'create_vault_note')).toHaveLength(1);
    expect(await callsOf(page, 'choose_obsidian_note')).toHaveLength(0);
  });

  test('with native export the download-only Markdown actions are not offered', async ({ page }) => {
    await installNativeMock(page, nativeExportOptions({}));
    await openReaderWithControls(page);
    await expect(saveWithDialog(page)).toBeVisible();
    await expect(page.getByRole('button', { name: 'Export Markdown', exact: true })).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'Update Markdown copy' })).toHaveCount(0);
  });

  test('a vault gets the note directly, in its folder and from the templates, with no dialog', async ({ page }) => {
    await installNativeMock(page, nativeExportOptions({
      vault: { name: 'Reading', lookup: { status: 'missing' } },
      settings: { 'obsidian.notesFolder': 'Books/Notes', 'obsidian.noteTitleTemplate': '{{year}} {{title}}', 'obsidian.noteTemplate': 'Pages: {{pages}}\n{{highlights}}', 'obsidian.highlightTemplate': '> [!quote] Citazione\n> {{highlight}}' },
    }));
    await openReaderWithControls(page);
    const row = page.getByRole('button', { name: 'Save to vault Books/Notes', exact: true });
    await expect(page.getByText('Vault: Reading. Folders and templates are in Settings.')).toBeVisible();
    await row.click();
    await expect(exportNotice(page)).toContainText('Note saved.');
    const [created] = await callsOf(page, 'create_vault_note');
    expect(created.note).toMatchObject({ bookId: FINGERPRINT, stem: '1813 Minima Fixture' });
    expect(created.note.content).toContain(`---\nminima_id: "${FINGERPRINT}"\n---\n\nPages: 320\n<!-- minima-begin:v1:`);
    expect(created.note.content).toContain('> [!quote] Citazione\n> ' + HIGHLIGHT_TEXT);
    expect(await callsOf(page, 'choose_obsidian_note')).toHaveLength(0);
  });

  test('Export map writes the map of the open book, or of a library book, as a canvas', async ({ page }) => {
    const row = page.getByRole('button', { name: 'Export map Canvas · Books/Maps', exact: true });
    for (const openSheet of [openReaderWithControls, openLibraryExport]) {
      await installNativeMock(page, nativeExportOptions({
        vault: { name: 'Reading', lookup: { status: 'missing' } }, settings: { 'map.canvasFolder': 'Books/Maps' },
      }));
      await openSheet(page);
      await row.click();
      await expect(exportNotice(page)).toContainText('Map saved');
      expect(await callsOf(page, 'find_vault_note')).toEqual([{ kind: 'canvas', bookId: FINGERPRINT }]);
      const [{ note }] = await callsOf(page, 'create_vault_note');
      expect(note).toMatchObject({ kind: 'canvas', bookId: FINGERPRINT, stem: 'Minima Fixture - Map' });
      const canvas = JSON.parse(note.content);
      const texts = canvas.nodes.map((node: { text: string }) => node.text);
      expect(texts).toHaveLength(4);
      expect(texts[0]).toContain('# Minima Fixture');
      expect(texts[2]).toContain(HIGHLIGHT_TEXT);
      expect(texts[3]).toBe('**Chapter 2**'); // a chapter without highlights is on the map too
      // The chapter comes from the publication's own contents.
      expect(canvas.nodes[1].id).toMatch(/^minima:toc:[^ ]+:[0-9a-f]{16}$/);
      expect(canvas.edges).toHaveLength(3);
    }
  });

  test('a map that cannot be read is refused and left alone', async ({ page }) => {
    await installNativeMock(page, nativeExportOptions({
      vault: { name: 'Reading', lookup: { status: 'found', token: 't', filename: 'm.canvas', content: '{' } }, settings: { 'map.canvasFolder': 'Maps' },
    }));
    await openReaderWithControls(page);
    await page.getByRole('button', { name: 'Export map Canvas · Maps', exact: true }).click();
    await expect(exportNotice(page)).toContainText('minima can’t update the map of this book.');
    expect(await callsOf(page, 'write_obsidian_note')).toHaveLength(0);
  });

  test('a vault keeps the dialog as a second choice', async ({ page }) => {
    await installNativeMock(page, nativeExportOptions({
      vault: { name: 'Reading', lookup: { status: 'missing' } }, selections: [{ token: 't', content: null, filename: 'n.md' }],
    }));
    await openReaderWithControls(page);
    await page.getByRole('button', { name: 'Export Markdown… Choose where to save the note', exact: true }).click();
    await expect(exportNotice(page)).toContainText('Note saved.');
    expect(await callsOf(page, 'choose_obsidian_note')).toEqual([{ filename: 'Minima Fixture - ' + METADATA.author + '.md' }]);
    expect(await callsOf(page, 'find_vault_note')).toHaveLength(0);
  });

  test('a vault that is gone, or holds two notes of the book, is reported and nothing is written', async ({ page }) => {
    for (const [lookup, text] of [
      [{ code: 'denied', message: SECRET_PATH }, 'minima can’t write to the vault folder. Choose it again in Settings.'],
      [{ status: 'ambiguous' }, 'Two notes claim this book. Keep one and export again.'],
    ] as const) {
      await installNativeMock(page, nativeExportOptions({ vault: { name: 'Reading', lookup } }));
      await openReaderWithControls(page);
      await saveToVault(page).click();
      await expect(exportNotice(page)).toContainText(text);
      await expect(exportNotice(page)).not.toContainText(SECRET_PATH);
      for (const command of ['create_vault_note', 'write_obsidian_note', 'choose_obsidian_note']) {
        expect(await callsOf(page, command)).toHaveLength(0);
      }
    }
  });

  test.describe('an export that is not set up', () => {
    const unset = (page: Page, name: string) => page.getByRole('button', { name: name + ' ' + EXPORT.setUpInSettings, exact: true });
    const setUpNote = (page: Page) => unset(page, EXPORT.saveToVault);
    const setUpMap = (page: Page) => unset(page, EXPORT.exportMap);
    const heading = (page: Page, name: string) => settingsPage(page).getByRole('heading', { name, exact: true });
    const exportSheet = (page: Page) => page.getByRole('dialog', { name: EXPORT.sheetTitle, exact: true });
    const backButton = (page: Page) => settingsPage(page).getByRole('button', { name: SETTINGS.back, exact: true });
    const leaveSettings = (page: Page) => backButton(page).click();
    const reading = { name: 'Reading', lookup: { status: 'missing' } };

    for (const [place, openSheet] of [['the open book', openReaderWithControls], ['a library book', openLibraryExport]] as const) {
      test(`the note of ${place} goes to the vault while the map asks for its folder in Settings`, async ({ page }) => {
        await installNativeMock(page, nativeExportOptions({ vault: reading }));
        await openSheet(page);
        await saveToVault(page).click();
        await expect(exportNotice(page)).toContainText('Note saved.');
        const place = async () => { const box = (await exportSheet(page).boundingBox())!; return [box.x, box.y].map(Math.round); };
        const before = await place();
        await setUpMap(page).click();
        await expect(heading(page, EXPORT.mapSection)).toBeInViewport();
        await expect(backButton(page)).toBeFocused();
        await expect(exportSheet(page)).toHaveCount(0);
        await settingsPage(page).getByRole('combobox', { name: EXPORT.canvasFolder, exact: true }).fill('Maps');
        await leaveSettings(page); // the menu of the map
        await leaveSettings(page);
        await expect(page.getByRole('button', { name: 'Export map Canvas · Maps', exact: true })).toBeVisible();
        expect(await place()).toEqual(before); // still the card under what opened it
        await page.getByRole('button', { name: 'Export map Canvas · Maps', exact: true }).click();
        await expect(exportNotice(page)).toContainText('Map saved');
        expect((await callsOf(page, 'create_vault_note')).map(({ note }) => note.kind)).toEqual(['note', 'canvas']);
      });
    }

    for (const capability of [true, false]) {
      test(`without a vault both open the Export section, ${capability ? 'on a computer' : 'on a phone'}`, async ({ page }) => {
        await installNativeMock(page, nativeExportOptions({ capability, picked: 'Reading' }));
        const card = await openLibraryExport(page);
        await expect(page.locator('.sheet-row')).toHaveCount(3);
        await setUpMap(page).click();
        await expect(heading(page, EXPORT.section)).toBeFocused();
        await page.keyboard.press('Escape');
        await setUpNote(page).click();
        await expect(heading(page, EXPORT.section)).toBeFocused();
        await settingsPage(page).getByRole('button', { name: EXPORT.chooseFor(EXPORT.vaultFolder), exact: true }).click();
        await leaveSettings(page);
        await page.getByRole('button', { name: 'Save to vault Reading', exact: true }).click();
        await expect(exportNotice(page)).toContainText('Note saved.');
        await expect(setUpMap(page)).toBeVisible();
        expect(await callsOf(page, 'choose_obsidian_note')).toHaveLength(0);
        await page.keyboard.press('Escape');
        await expect(card).toBeFocused();
      });
    }

    test('a vault that is gone is chosen again there', async ({ page }) => {
      await installNativeMock(page, nativeExportOptions({ vault: { ...reading, reachable: false } }));
      await openReaderWithControls(page);
      await setUpNote(page).click();
      await expect(settingsPage(page).getByRole('alert')).toHaveText(EXPORT.vaultUnreachable);
      expect(await callsOf(page, 'find_vault_note')).toHaveLength(0);
    });

    test('over an open book Escape leaves Settings for the sheet, and the keys never reach the book', async ({ page }) => {
      await installNativeMock(page, nativeExportOptions({}));
      await openReaderWithControls(page);
      await setUpNote(page).click();
      await expect(heading(page, EXPORT.section)).toBeFocused();
      const saves = (await callsOf(page, 'write_leased_reading_state')).length;
      for (const key of ['PageDown', 'ArrowRight', ' ']) await page.keyboard.press(key);
      await expect(settingsPage(page)).toBeVisible();
      await page.keyboard.press('Escape');
      await expect(settingsPage(page)).toHaveCount(0);
      await expect(exportSheet(page)).toBeVisible();
      expect(await callsOf(page, 'write_leased_reading_state')).toHaveLength(saves);
      await page.keyboard.press('Escape');
      await expect(page.locator('.book-map .trailing')).toBeFocused();
    });

    test('Settings opened by its own button starts at the top and closes to the library', async ({ page }) => {
      await installNativeMock(page, nativeExportOptions({}));
      await openLibraryExport(page);
      await setUpNote(page).click();
      await leaveSettings(page);
      await expect(exportSheet(page)).toBeVisible();
      await page.keyboard.press('Escape');
      const gear = page.getByRole('button', { name: SETTINGS.settings, exact: true });
      await gear.click();
      await expect(settingsPage(page).getByRole('textbox', { name: EXPORT.vaultFolder, exact: true })).toBeVisible();
      await expect(heading(page, EXPORT.section)).not.toBeFocused();
      await leaveSettings(page);
      await expect(exportSheet(page)).toHaveCount(0);
      await expect(gear).toBeFocused();
    });
  });

  test('two exports in a row write only with the second selection token', async ({ page }) => {
    await installNativeMock(page, nativeExportOptions({
      selections: [null, { token: 'token-second', content: null, filename: 'vault-note.md' }],
    }));
    await openReaderWithControls(page);
    await saveWithDialog(page).click();
    await expect(exportNotice(page)).toContainText('Export cancelled');
    await saveWithDialog(page).click();
    await expect(exportNotice(page)).toContainText('Note saved.');
    expect((await callsOf(page, 'write_obsidian_note')).map(args => args.token)).toEqual(['token-second']);
    expect(await callsOf(page, 'choose_obsidian_note')).toHaveLength(2);
  });
});

async function publicationFrame(page: Page, text: string): Promise<Frame> {
  let found: Frame | undefined;
  await expect.poll(async () => {
    for (const candidate of page.frames()) {
      if (candidate === page.mainFrame()) continue;
      try {
        if (await candidate.getByText(text, { exact: true }).isVisible()) {
          found = candidate;
          return true;
        }
      } catch { /* a paginator frame may have been replaced */ }
    }
    return false;
  }, { message: 'Find publication text: ' + text, timeout: 15000 }).toBe(true);
  if (!found) throw new Error('Publication frame missing');
  return found;
}

test.describe('quote export (OBS-014)', () => {
  const bar = selectionBar;
  const vault = { name: 'Reading', lookup: { status: 'missing' } };
  async function openPage(page: Page, options: NativeOptions) {
    await installNativeMock(page, nativeExportOptions(options));
    await page.goto('/');
    await page.getByRole('button', { name: /Minima Fixture/ }).click();
    await expect(readerStatus(page)).toBeVisible({ timeout: 20000 });
    return publicationFrame(page, HIGHLIGHT_TEXT);
  }

  test('E on a selection highlights it and writes one note to the vault, with no dialog', async ({ page }) => {
    const frame = await openPage(page, { vault, highlight: false });
    await selectRange(frame);
    await expect(bar(page)).toBeVisible();
    await page.keyboard.press('e');
    await expect(exportNotice(page)).toContainText('Quote saved');
    await expect(bar(page)).toHaveCount(0);
    const [{ quote }] = await callsOf(page, 'create_vault_quote');
    expect(quote.stem).toMatch(/^Minima Fixture - \d{4}-\d\d-\d\d$/);
    expect(quote.content).toContain('minima_id: "' + FINGERPRINT + '"');
    expect(quote.content).toContain('\n' + HIGHLIGHT_TEXT.slice(0, 30));
    const saved = (await callsOf(page, 'write_leased_reading_state')).at(-1)!.input.state.highlights;
    expect(saved).toHaveLength(1);
    expect(quote.content).toContain('minima_highlight: "' + saved[0].id + '"');
    expect(await callsOf(page, 'choose_obsidian_note')).toHaveLength(0);
  });

  test('the bar beside a highlight exports that highlight and creates no other', async ({ page }) => {
    const frame = await openPage(page, { vault });
    await tapHighlight(page, frame);
    await expect(bar(page).getByRole('button')).toHaveCount(3);
    await bar(page).getByRole('button', { name: 'Export quote', exact: true }).click();
    await expect(exportNotice(page)).toContainText('Quote saved');
    const [{ quote }] = await callsOf(page, 'create_vault_quote');
    expect(quote.content).toContain('minima_highlight: "00000000-0000-4000-8000-000000000040"');
    for (const { input } of await callsOf(page, 'write_leased_reading_state')) expect(input.state.highlights).toHaveLength(1);
  });

  test('without a vault the dialog opens, and cancelling it says nothing', async ({ page }) => {
    const frame = await openPage(page, { selections: [null, { token: 't', content: null, filename: 'mine.md' }] });
    await tapHighlight(page, frame);
    await page.keyboard.press('e');
    await expect.poll(async () => (await callsOf(page, 'choose_obsidian_note')).length).toBe(1);
    await tapHighlight(page, frame);
    await expect(bar(page)).toBeVisible();
    await expect(exportNotice(page)).toHaveCount(0);
    await page.keyboard.press('e');
    await expect(exportNotice(page)).toContainText('Quote saved');
    expect(await callsOf(page, 'write_obsidian_note')).toHaveLength(1);
  });

  test('a vault that is gone is reported', async ({ page }) => {
    const frame = await openPage(page, { vault, quoteError: { code: 'denied', message: SECRET_PATH } });
    await tapHighlight(page, frame);
    await page.keyboard.press('e');
    await expect(exportNotice(page)).toContainText('Choose it again in Settings.');
    await expect(exportNotice(page)).not.toContainText(SECRET_PATH);
  });

  test('on mobile the share sheet opens, whatever vault is chosen, and nothing is said', async ({ page }) => {
    const frame = await openPage(page, { capability: false, vault });
    await tapHighlight(page, frame);
    await bar(page).getByRole('button', { name: 'Export quote', exact: true }).click();
    await expect.poll(async () => (await callsOf(page, 'share_note')).length).toBe(1);
    const [{ note }] = await callsOf(page, 'share_note');
    expect(note.stem).toMatch(/^Minima Fixture - \d{4}-\d\d-\d\d$/);
    expect(note.content).toContain('minima_highlight: "00000000-0000-4000-8000-000000000040"');
    await expect(bar(page)).toHaveCount(0);
    await expect(exportNotice(page)).toHaveCount(0);
    expect(await callsOf(page, 'create_vault_quote')).toHaveLength(0);
  });
});
