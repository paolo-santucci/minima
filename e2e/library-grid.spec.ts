/* SPDX-License-Identifier: MPL-2.0 */
import { test, expect, type Locator, type Page } from '@playwright/test';
import { bookActionsSheet, choiceRows, closeSyncPanel, confirmButton, confirmDialog, confirmDisconnect, loadCatalog, openBookActions, openSyncPanel, sheetRow, syncDetails, syncNow } from './support/sync-ui';
import { BOOK_ACTIONS, REVIEWS } from './support/names';
import { createHash } from 'node:crypto';
import { zipSync, strToU8 } from 'fflate';
import { chooseFiles } from './support/import';

/**
 * Library grid on the native surface (LIB-003, bible §6.6). The native side is a fake
 * `__TAURI_INTERNALS__`: it proves the frontend behaviour only, never the Rust one.
 */

const ids = (index: number) => String(index).padStart(64, '0');

/** Nine rows, three full rows on a phone; the last one carries a right-to-left title. */
const BOOKS = ['Alpha', 'Bravo', 'Charlie', 'Delta', 'Echo', 'Foxtrot', 'Golf', 'Hotel', 'مقدمة ابن خلدون'].map((title, index) => ({
  id: ids(index + 1),
  title,
  author: 'Test Author',
  filename: 'book-' + (index + 1) + '.epub',
  titleSort: title,
  authors: [{ name: 'Test Author', sort: 'Author, Test' }],
  published: '2001-01-01',
  series: null,
  seriesIndex: null,
  language: index === 8 ? 'ar' : 'en',
}));

type Held = 'list_library' | 'backfill_catalog_metadata' | 'acquire_book_lease' | 'remove_sync_publication'
  | 'download_remote_object';

interface Mock {
  commands: string[];
  unknown: string[];
  /** The highest number of backfill calls that were unresolved at the same time. */
  maxBackfills: number;
  hold(command: string): void;
  unhold(command: string): void;
  /** Calls of a held command that still wait for an answer. */
  pending(command: string): number;
  /** The book leaves the store, so the next list reply no longer has it. */
  drop(id: string): void;
  release(command: string, index?: number): void;
  reject(command: string, index?: number): void;
  /** One progress message of the latest download's channel. */
  progress(received: number, total: number | null): void;
}

declare global {
  interface Window { __mock: Mock }
}

type Book = Omit<typeof BOOKS[number], 'language' | 'titleSort' | 'authors' | 'published' | 'series' | 'seriesIndex'> & {
  language: string | null;
  titleSort: string | null;
  authors: { name: string; sort: string }[] | null;
  published: string | null;
  series: string | null;
  seriesIndex: number | null;
  unfilled?: boolean;
  /** The metadata a backfill writes into an unfilled book. */
  fill?: Partial<Book>;
};

interface MockOptions {
  books?: Book[];
  held?: Held[];
  /** Scripted answers of the first backfill calls; after them a call fills every unfilled book. */
  backfill?: ('partial' | 'fail')[];
  /** The first book carries two competing journal values. */
  conflict?: boolean;
  /** A synchronization provider is set up, and this remote-only book can be fetched. */
  remote?: boolean;
  /** Another device read the first book further, so opening it asks where to continue. */
  resume?: boolean;
  /** A connected provider with books that are not on this device. */
  cloud?: Cloud;
}

interface Cloud {
  /** Books only the journal knows. */
  journal?: { id: string; value: Record<string, unknown>; fraction?: number; finished?: boolean }[];
  /** The provider is set up but not active: synchronization is off. */
  inactive?: boolean;
  /** The provider holds the cover of every journal book (LIB-016): a run stores them. */
  covers?: boolean;
}

const LEASE = '00000000-0000-4000-8000-0000000000ee';
const RUN = '00000000-0000-4000-8000-0000000000ff';
const DESTINATION = 'https://dav.example.test/books';

const FIXTURE = Buffer.from(zipSync({
  mimetype: [strToU8('application/epub+zip'), { level: 0 }],
  'META-INF/container.xml': strToU8('<container xmlns="urn:oasis:names:tc:opendocument:xmlns:container" version="1.0"><rootfiles><rootfile full-path="book.opf" media-type="application/oebps-package+xml"/></rootfiles></container>'),
  'book.opf': strToU8('<package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="id"><metadata xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:identifier id="id">urn:uuid:minima-grid</dc:identifier><dc:title>Imported Book</dc:title><dc:language>en</dc:language><meta property="dcterms:modified">2026-01-01T00:00:00Z</meta></metadata><manifest><item id="nav" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav"/><item id="one" href="one.xhtml" media-type="application/xhtml+xml"/></manifest><spine><itemref idref="one"/></spine></package>'),
  'nav.xhtml': strToU8('<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops"><head><title>Contents</title></head><body><nav epub:type="toc"><ol><li><a href="one.xhtml">Chapter 1</a></li></ol></nav></body></html>'),
  'one.xhtml': strToU8('<html xmlns="http://www.w3.org/1999/xhtml"><head><title>One</title></head><body><h1>Chapter 1</h1><p>A quiet page.</p></body></html>'),
}));
const FINGERPRINT = createHash('sha256').update(FIXTURE).digest('hex');
const REMOTE: Book = { ...BOOKS[0], id: FINGERPRINT, title: 'Remote Book', titleSort: 'Remote Book', filename: 'remote.epub', unfilled: true };

/**
 * Installs the native mock. A held command keeps every call waiting until it is released or
 * rejected one by one; a held `list_library` answers with the rows as they were when it was
 * sent. Every command is recorded and an unknown one throws.
 */
async function installNativeMock(page: Page, options: MockOptions = {}) {
  await page.addInitScript(({ options, remoteBook, fixtureBase64, lease, run, destination }) => {
    let books: Book[] = options.books!;
    const held = new Set<string>(options.held ?? []);
    const waiting = new Map<string, { release(): void; reject(code?: string): void }[]>();
    const script = [...(options.backfill ?? [])];
    const leases = new Set<string>();
    // A 2 x 3 opaque PNG, the thumbnail a downloaded cover leaves in the store.
    const COVER_PNG = 'iVBORw0KGgoAAAANSUhEUgAAAAIAAAADCAIAAAA2iEnWAAAAFElEQVR4nGNU8UplYGBgYmBgQFAAD7wA2SjTgH4AAAAASUVORK5CYII=';
    const storedCovers = new Set<string>();
    let backfills = 0;
    let revision = 7;
    const localCfi = 'epubcfi(/6/2!/4/4/1:0)';
    const operationId = (index: number) => '00000000-0000-4000-8000-' + String(index + 1).padStart(12, '0');
    const value = ({ title, author, filename }: Book) => ({ title, author, filename });
    // A version 2 journal value carries every enrichment field.
    const complete = (known: Record<string, unknown>) => ({
      subtitle: null, titleSort: known.title, authors: [{ name: known.author, sort: known.author }], published: null, series: null,
      seriesIndex: null, publisher: null, language: null, isbn10: null, isbn13: null, subjects: [], pages: null, ...known,
    });
    const bringRemote = () => { if (!books.some(book => book.id === remoteBook.id)) books = [...books, remoteBook]; };
    const operations: unknown[] = books.map((book, index) => ({ kind: 'book', id: operationId(index), bookId: book.id, parents: [], value: value(book) }));
    const observed = Object.fromEntries(books.map((book, index) => [book.id + '/book', operationId(index)]));
    if (options.conflict) {
      operations.push(
        { kind: 'book', id: operationId(100), bookId: books[0].id, parents: [operationId(0)], value: { ...value(books[0]), title: 'Reviewed title' } },
        { kind: 'book', id: operationId(101), bookId: books[0].id, parents: [operationId(0)], value: null },
      );
    }
    if (options.remote) {
      operations.push({ kind: 'book', id: operationId(200), bookId: remoteBook.id, parents: [], value: value(remoteBook) });
    }
    if (options.resume) {
      for (const [at, device, cfi] of [[300, '10', localCfi], [301, '20', 'epubcfi(/6/2!/4/4/1:2)']] as const) {
        operations.push({ kind: 'progress', id: operationId(at), bookId: books[0].id, parents: [], deviceId: '00000000-0000-4000-8000-0000000000' + device,
          value: { cfi, wordsPerMinute: 225, readAt: '2026-02-03T04:05:06.000Z' } });
      }
    }
    const cloud = options.cloud;
    for (const [index, { id, value: known, fraction, finished }] of (cloud?.journal ?? []).entries()) {
      operations.push({ kind: 'book', id: operationId(400 + index), bookId: id, parents: [], value: complete(known) });
      if (fraction !== undefined) {
        operations.push({ kind: 'progress', id: operationId(500 + index), bookId: id, parents: [], deviceId: '00000000-0000-4000-8000-000000000020',
          value: { cfi: localCfi, wordsPerMinute: 225, readAt: '2026-02-03T04:05:06.000Z', fraction } });
      }
      if (finished) {
        operations.push({ kind: 'finished', id: operationId(600 + index), bookId: id, parents: [], value: { finishedAt: '2026-02-03T04:05:06.000Z' } });
      }
    }
    const version = cloud ? 2 : 1;
    let connected = !cloud?.inactive;
    let channel: { onmessage(message: unknown): void } | undefined;
    const download = () => ({ status: 'downloaded', size: bytes().byteLength, sha256: remoteBook.id, bytes: fixtureBase64 });
    const cloudSettings = () => ({
      secureStorage: 'available',
      consent: { destination, disclosureVersion: 4, categories: ['library-metadata', 'highlights-and-notes', 'per-device-progress', 'referenced-epub-files', 'book-covers'] },
      provider: { kind: 'webdav', destination, verification: 'verified', active: connected, appKey: null, webdavAuthMode: 'bearer', credentialPresent: connected },
    });
    /** The arrangement fields the native capture puts in a held book's journal value. */
    const enrichment = (bookId: string) => {
      const book = books.find(held => held.id === bookId);
      return book ? { titleSort: book.titleSort, authors: book.authors, published: book.published,
        series: book.series, seriesIndex: book.seriesIndex, language: book.language } : {};
    };
    let journalDocument = JSON.stringify({
      version: 1,
      deviceId: '00000000-0000-4000-8000-000000000010',
      observed,
      journal: { version, operations: cloud ? (operations as { kind: string; bookId: string; value: Record<string, unknown> | null }[])
        .map(op => op.kind === 'book' && op.value ? { ...op, value: complete({ ...enrichment(op.bookId), ...op.value }) } : op) : operations },
    });
    // A removal reaches the journal as a tombstone, as the native store writes it.
    let tombstones = 0;
    const tombstone = (bookId: string) => {
      const held = JSON.parse(journalDocument);
      const parents = held.journal.operations.filter((op: any) => op.kind === 'book' && op.bookId === bookId).map((op: any) => op.id);
      held.journal.operations.push({ kind: 'book', id: operationId(700 + tombstones++), bookId, parents, value: null });
      journalDocument = JSON.stringify(held);
      revision += 1;
    };
    const bytes = () => Uint8Array.from(atob(fixtureBase64), char => char.charCodeAt(0)).buffer;
    const answer = async (command: string, args: any): Promise<unknown> => {
      switch (command) {
        case 'list_reading_marks': return { items: [] };
        case 'list_library': return books.map(({ unfilled, fill, ...row }) => row);
        case 'backfill_catalog_metadata': {
          const scripted = script.shift();
          if (scripted === 'fail') throw { code: 'storage-error' };
          const eligible = books.filter(book => book.unfilled && !leases.has(book.id));
          const filled = scripted === 'partial' ? eligible.slice(0, 1) : eligible;
          books = books.map(book => filled.includes(book) ? { ...book, title: book.title + ' (filled)', ...book.fill, unfilled: false } : book);
          return { updated: filled.length, remaining: eligible.length - filled.length, failed: 0 };
        }
        case 'take_highlight_link': return null;
        case 'supports_obsidian_file_export': return false;
        // The Obsidian section of the Settings page reads its values and the vault.
        case 'settings_load': return [];
        case 'read_vault': return { supported: false, name: null, reachable: false, folderPicker: false };
        case 'disconnect_sync_provider':
          connected = false;
          return cloudSettings();
        case 'read_sync_settings': return cloud ? cloudSettings() : options.remote
          ? {
              secureStorage: 'available',
              consent: { destination, disclosureVersion: 4, categories: ['library-metadata', 'highlights-and-notes', 'per-device-progress', 'referenced-epub-files', 'book-covers'] },
              provider: { kind: 'webdav', destination, verification: 'verified', active: true, appKey: null, webdavAuthMode: 'bearer', credentialPresent: true },
            }
          : { secureStorage: 'available', provider: null };
        case 'read_sync_snapshot': return { revision, pending: null, document: journalDocument };
        case 'commit_sync_snapshot':
          journalDocument = String(args.document);
          revision += 1;
          return true;
        case 'resolve_sync_book_conflict':
          books = books.map((book, index) => index === 0 ? { ...book, title: 'Reviewed title' } : book);
          journalDocument = String(args.document);
          revision += 1;
          return true;
        case 'list_materialization_catalog': return {
          revision,
          pendingCapture: false,
          items: books.map(book => ({
            metadata: { id: book.id, ...value(book) },
            content: { kind: 'present', generation: 1, byteLength: 1 },
            removed: false,
            recoverability: { kind: 'verified', evidenceId: lease },
          })),
        };
        case 'read_cover_thumbnail': return storedCovers.has(args.bookId) ? { mime: 'image/png', encoded: COVER_PNG } : null;
        case 'write_cover_thumbnail': return null;
        case 'read_reading_state_v2':
          return options.resume ? { id: args.bookId ?? args.input?.bookId ?? books[0].id, cfi: localCfi, wordsPerMinute: 225, highlights: [] } : null;
        case 'adopt_sync_resume': return { kind: 'applied', revision: revision + 1 };
        case 'acquire_book_lease':
          leases.add(args.input.bookId);
          return { kind: 'acquired', leaseId: lease };
        case 'release_book_lease':
          leases.clear();
          return { released: true };
        case 'read_publication':
        case 'read_publication_v2': return bytes();
        case 'write_leased_reading_state': return { saved: true };
        case 'import_local_publication':
          books = [...books, { ...args.book, titleSort: null, authors: null, published: null, series: null, seriesIndex: null, language: 'en', unfilled: true }];
          return { status: 'imported' };
        case 'evict_sync_content':
        case 'remove_sync_publication':
          // An eviction only drops the bytes: the journal keeps the book.
          if (command === 'remove_sync_publication') tombstone(args.input.bookId);
          books = books.filter(book => book.id !== args.input.bookId);
          return { kind: 'applied', revision: revision + 1 };
        case 'acquire_sync_session': return {
          requestId: args.input.requestId,
          runId: run,
          provider: { kind: 'webdav', session: 1, destination },
          scope: { configurationId: 'configuration-1', kind: 'webdav', destination },
          lastSuccess: null,
        };
        // The remote journal already holds every operation, so a run has nothing to publish.
        case 'sync_provider_request': return {
          status: 200,
          headers: { etag: '"1"' },
          // A connected cloud library holds its version 2 journal remotely too.
          body: JSON.stringify(cloud ? JSON.parse(journalDocument).journal : { version: 1, operations }),
        };
        case 'sync_provider_binary': return { status: 200, encoded: fixtureBase64 };
        case 'finish_sync_run':
          // A reconciled run brought one book to this device; a released download ticket did not.
          if (args.input.terminal === 'reconciled') bringRemote();
          return args.input.terminal === 'reconciled'
            ? { terminal: 'reconciled', lastSuccess: { scope: { configurationId: 'configuration-1', kind: 'webdav', destination }, completedAt: '2026-01-02T03:04:05Z' } }
            : { terminal: args.input.terminal };
        case 'install_sync_content':
          bringRemote();
          return { kind: 'applied', revision: revision + 1 };
        // Shelf, object transfer and cancel commands: empty or not-current answers.
        case 'upload_cover_object':
          return { status: 'no-thumbnail' };
        // With `cloud.covers`, the provider holds the cover of every book this device lacks.
        case 'download_cover_object':
          if (!options.cloud?.covers || books.some(book => book.id === args.bookId)) return { status: 'held' };
          storedCovers.add(args.bookId);
          return { status: 'stored' };
        case 'download_remote_object':
          if (args.bookId === remoteBook.id) return download();
          throw { code: 'provider-request-failed', message: 'The request failed.' };
        case 'cancel_remote_download': {
          // As native does: the waiting read ends as cancelled.
          waiting.get('download_remote_object')?.splice(0).forEach(call => call.reject('cancelled'));
          return { status: 'cancelling' };
        }
        // Android Back: the application listens only while it has something to close.
        case 'plugin:app|register_listener':
          Object.assign(mock, { back: (args as { handler: { onmessage(message: unknown): void } }).handler });
          return null;
        case 'plugin:app|remove_listener':
          Object.assign(mock, { back: undefined });
          return null;
        // The iOS status bar follows the reading page (e2e/immersive-reading.spec.ts).
        case 'set_status_bar_hidden': return null;
        default:
          mock.unknown.push(command);
          throw new Error('Unexpected native command: ' + command);
      }
    };
    const mock: Window['__mock'] = {
      commands: [],
      unknown: [],
      maxBackfills: 0,
      hold: command => { held.add(command); },
      unhold: command => { held.delete(command); },
      pending: command => waiting.get(command)?.length ?? 0,
      drop: id => { tombstone(id); books = books.filter(book => book.id !== id); },
      progress: (received, total) => channel?.onmessage({ received, total }),
      release: (command, index = 0) => waiting.get(command)?.splice(index, 1)[0]?.release(),
      reject: (command, index = 0) => waiting.get(command)?.splice(index, 1)[0]?.reject(),
    };
    const invoke = async (command: string, args: unknown = {}) => {
      mock.commands.push(command);
      channel = (args as { progress?: typeof channel }).progress ?? channel;
      const gate = held.has(command) ? new Promise<void>((release, fail) => {
        const queue = waiting.get(command) ?? [];
        queue.push({ release, reject: (code = 'storage-error') => fail({ code, message: 'The request failed.' }) });
        waiting.set(command, queue);
      }) : undefined;
      const backfill = command === 'backfill_catalog_metadata';
      if (backfill) mock.maxBackfills = Math.max(mock.maxBackfills, ++backfills);
      // A list reply is what the store held when the command was sent; a backfill works while it waits.
      const early = command === 'list_library' ? await answer(command, args) : undefined;
      try {
        await gate;
        return early ?? await answer(command, args);
      } finally {
        if (backfill) backfills -= 1;
      }
    };
    Object.assign(window, { isTauri: true, __mock: mock, __TAURI_INTERNALS__: { invoke, transformCallback: () => 0 } });
  }, { options: { ...options, books: options.books ?? BOOKS }, remoteBook: REMOTE, fixtureBase64: FIXTURE.toString('base64'), lease: LEASE, run: RUN, destination: DESTINATION });
}

const shelf = (page: Page) => page.getByRole('list', { name: 'Library' });
const cover = (page: Page, index: number) => shelf(page).locator('.book').nth(index);
const actionsSheet = bookActionsSheet;
/** The action rows of the open book-actions sheet; the divider is not a row. */
const actionRows = (page: Page) => actionsSheet(page).locator('.sheet-row');
const closeIcon = (page: Page) => actionsSheet(page).getByRole('button', { name: 'Close', exact: true });
const actionsToggle = (page: Page, index: number) => shelf(page).locator('.book-actions').nth(index);
/** Opening a book is observable as the first command of the open flow. */
const opened = (page: Page) => page.evaluate(() => window.__mock.commands.filter(name => name === 'read_reading_state_v2' || name === 'acquire_book_lease').length);

/** The row actions come from the local catalog, which is read again when the sync details open. */
async function openLibrary(page: Page) {
  await page.goto('/');
  await expect(shelf(page).locator('.book')).toHaveCount(BOOKS.length);
  await loadCatalog(page);
  await expect(shelf(page).locator('.book-actions')).toHaveCount(BOOKS.length);
}

/** Holds the pointer past the long press, then releases over the sheet that opened under it. */
async function mouseLongPress(page: Page, target: Locator) {
  await target.scrollIntoViewIfNeeded();
  const box = (await target.boundingBox())!;
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.down();
  await expect(actionsSheet(page)).toBeVisible();
  const over = (await closeIcon(page).boundingBox())!;
  await page.mouse.move(over.x + over.width / 2, over.y + over.height / 2);
  await page.mouse.up();
}

test.afterEach(async ({ page }) => {
  expect(await page.evaluate(() => window.__mock.unknown)).toEqual([]);
});

test.describe('Android Back (bible §2)', () => {
  test.use({ userAgent: 'Mozilla/5.0 (Linux; Android 15) AppleWebKit/537.36 Mobile' });
  type Backed = { back?: { onmessage(message: unknown): void } };
  const listening = (page: Page) => page.evaluate(() => !!(window.__mock as unknown as Backed).back);
  const back = async (page: Page) => {
    await expect.poll(() => listening(page)).toBe(true);
    await page.evaluate(() => (window.__mock as unknown as Backed).back!.onmessage({}));
  };

  test('closes one layer at a time and leaves the empty library to the system', async ({ page }) => {
    await installNativeMock(page);
    await page.goto('/');
    await expect(shelf(page).locator('.book')).toHaveCount(BOOKS.length);
    expect(await listening(page)).toBe(false);

    await page.getByRole('button', { name: 'View', exact: true }).click();
    await back(page);
    await expect(page.getByRole('dialog', { name: 'View' })).toHaveCount(0);
    await expect.poll(() => listening(page)).toBe(false);

    await cover(page, 0).click({ button: 'right' });
    await expect(actionsSheet(page)).toBeVisible();
    await back(page);
    await expect(actionsSheet(page)).toHaveCount(0);
    await expect.poll(() => listening(page)).toBe(false);
  });
});

/** A press on the card, as the pointer makes it: the pointer moves onto the card and goes down. */
async function pressCard(page: Page, target: Locator) {
  await target.scrollIntoViewIfNeeded();
  const box = (await target.boundingBox())!;
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.down();
}

/** The page clock is paused once the library is drawn, so a press is held for exactly the time a test runs it. */
async function openLibraryOnClock(page: Page) {
  await page.clock.install();
  await installNativeMock(page);
  await openLibrary(page);
  await page.clock.pauseAt(new Date(Date.now() + 10_000));
}

test.describe('the book-actions sheet gestures', () => {
  test('a press held for 500 ms opens the sheet and its release opens no book', async ({ page }) => {
    await openLibraryOnClock(page);
    const before = await opened(page);
    await pressCard(page, cover(page, 0));
    await page.clock.runFor(499);
    await expect(actionsSheet(page)).toHaveCount(0);
    await page.clock.runFor(1);
    await expect(actionsSheet(page)).toBeVisible();
    await page.mouse.up();
    await expect(actionsSheet(page)).toBeVisible();
    expect(await opened(page)).toBe(before);
  });

  for (const [drift, opens] of [[12, false], [4, true]] as const) {
    test('a press that drifts ' + drift + ' px ' + (opens ? 'still opens the sheet' : 'is a scroll and opens no sheet'), async ({ page }) => {
      await openLibraryOnClock(page);
      const box = (await cover(page, 0).boundingBox())!;
      await pressCard(page, cover(page, 0));
      await page.mouse.move(box.x + box.width / 2 + drift, box.y + box.height / 2);
      await page.clock.runFor(600);
      await expect(actionsSheet(page)).toHaveCount(opens ? 1 : 0);
    });
  }

  test('a press that is cancelled opens no sheet', async ({ page }) => {
    await openLibraryOnClock(page);
    await cover(page, 0).dispatchEvent('pointerdown', { pointerType: 'touch', isPrimary: true, button: 0 });
    await page.clock.runFor(300);
    await cover(page, 0).dispatchEvent('pointercancel', { pointerType: 'touch', isPrimary: true });
    await page.clock.runFor(600);
    await expect(actionsSheet(page)).toHaveCount(0);
  });

  test('a mouse long press released over the sheet does not swallow the next click', async ({ page }) => {
    await installNativeMock(page);
    await openLibrary(page);
    await mouseLongPress(page, cover(page, 0));
    await closeIcon(page).click();
    const before = await opened(page);
    await cover(page, 1).click();
    await expect.poll(() => opened(page)).toBeGreaterThan(before);
  });

  test.describe('with touch', () => {
    test.use({ hasTouch: true });

    test('a touch long press with a swallowed release does not swallow the next tap', async ({ page }) => {
      await installNativeMock(page);
      await openLibrary(page);
      await cover(page, 0).dispatchEvent('pointerdown', { pointerType: 'touch', isPrimary: true, button: 0 });
      await expect(actionsSheet(page)).toBeVisible();
      await closeIcon(page).tap();
      const before = await opened(page);
      await cover(page, 1).tap();
      await expect.poll(() => opened(page)).toBeGreaterThan(before);
    });
  });

  test('a tap only opens the book and never the sheet', async ({ page }) => {
    await installNativeMock(page);
    await openLibrary(page);
    const before = await opened(page);
    await cover(page, 1).click();
    await expect.poll(() => opened(page)).toBeGreaterThan(before);
    await expect(actionsSheet(page)).toHaveCount(0);
  });

  for (const [name, press] of [['the menu key', 'ContextMenu'], ['Shift+F10', 'Shift+F10']] as const) {
    test(name + ' on a focused cover opens the sheet and Escape returns the focus to it', async ({ page }) => {
      await installNativeMock(page);
      await openLibrary(page);
      await cover(page, 2).focus();
      await page.keyboard.press(press);
      await expect(actionsSheet(page)).toBeVisible();
      await expect(actionsSheet(page)).toHaveAccessibleName('Charlie');
      await page.keyboard.press('Escape');
      await expect(actionsSheet(page)).toHaveCount(0);
      await expect(cover(page, 2)).toBeFocused();
    });
  }

  test('no action button is drawn in the grid; Book actions shows only while it has the focus', async ({ page }) => {
    await installNativeMock(page);
    await openLibrary(page);
    await expect(actionsToggle(page, 0)).toHaveCount(1);
    for (const toggle of await shelf(page).locator('.book-actions').all()) expect(await toggle.isVisible()).toBe(false);
    // A key press first, so the script focus that follows is drawn as a keyboard focus.
    await page.keyboard.press('Tab');
    await actionsToggle(page, 0).focus();
    await expect(actionsToggle(page, 0)).toBeVisible();
    await expect(actionsToggle(page, 0)).toHaveAttribute('aria-haspopup', 'dialog');
    await expect(actionsToggle(page, 0)).toHaveAttribute('aria-expanded', 'false');
    await expect(actionsToggle(page, 0)).toHaveAccessibleDescription('Alpha');
  });

  test('the sheet takes the focus on Close and Escape returns it to the cover', async ({ page }) => {
    await installNativeMock(page);
    await openLibrary(page);
    await cover(page, 1).click({ button: 'right' });
    await expect(closeIcon(page)).toBeFocused();
    await page.keyboard.press('Escape');
    await expect(actionsSheet(page)).toHaveCount(0);
    await expect(cover(page, 1)).toBeFocused();
  });

  test('a click outside the modal sheet neither closes it nor opens the book behind it', async ({ page }) => {
    await installNativeMock(page);
    await openLibrary(page);
    await cover(page, 0).click({ button: 'right' });
    await expect(actionsSheet(page)).toBeVisible();
    const before = await opened(page);
    await page.mouse.click(4, 4);
    await expect(actionsSheet(page)).toBeVisible();
    expect(await opened(page)).toBe(before);
  });

  test('Escape closes the sheet while the focus is on a row and returns it to the cover', async ({ page }) => {
    await installNativeMock(page);
    await openLibrary(page);
    await cover(page, 0).click({ button: 'right' });
    await actionRows(page).first().focus();
    await page.keyboard.press('Escape');
    await expect(actionsSheet(page)).toHaveCount(0);
    await expect(cover(page, 0)).toBeFocused();
  });

  for (const width of [360, 390, 900]) {
    test('at ' + width + ' px the sheet stays inside the viewport with 56 px rows, also after a scroll', async ({ page }) => {
      await page.setViewportSize({ width, height: 640 });
      await installNativeMock(page);
      await openLibrary(page);
      // First and last column of the last visible row, including the right-to-left title.
      const tops = await shelf(page).locator('.library-row').evaluateAll(rows => rows.map(row => row.getBoundingClientRect().top));
      const lastRow = tops.map((top, index) => ({ top, index })).filter(row => row.top === Math.max(...tops)).map(row => row.index);
      for (const index of [lastRow[0], lastRow[lastRow.length - 1]]) {
        // The card's bottom edge sits at the bottom of the viewport.
        await cover(page, index).evaluate(element => element.scrollIntoView({ block: 'end' }));
        await cover(page, index).click({ button: 'right' });
        await expectInside(page);
        await page.locator('.library').evaluate(element => element.scrollBy(0, -200));
        await expectInside(page);
        await page.keyboard.press('Escape');
        await expect(actionsSheet(page)).toHaveCount(0);
      }
      await page.setViewportSize({ width: width - 20, height: 400 });
      await cover(page, 0).click({ button: 'right' });
      await expectInside(page);
    });
  }

  test('right-click and Book actions offer the same rows, none disabled', async ({ page }) => {
    await installNativeMock(page);
    await openLibrary(page);
    const offered = () => actionRows(page).evaluateAll(buttons =>
      buttons.map(button => [button.textContent?.trim(), (button as HTMLButtonElement).disabled]));
    const expected = [[BOOK_ACTIONS.export, false], [BOOK_ACTIONS.edit, false], [BOOK_ACTIONS.finish, false], [BOOK_ACTIONS.evictText, false], [BOOK_ACTIONS.remove, false]];
    await cover(page, 0).click({ button: 'right' });
    // The rows are drawn after the sheet opens, so they are polled, not sampled once.
    await expect.poll(offered).toEqual(expected);
    await expect(actionsSheet(page).locator('hr.sheet-divider')).toHaveCount(1);
    await page.keyboard.press('Escape');
    // The first sheet is gone and the focus is back on the cover before the second gesture starts.
    await expect(actionsSheet(page)).toHaveCount(0);
    await expect(cover(page, 0)).toBeFocused();
    await actionsToggle(page, 0).press('Enter');
    await expect(actionsToggle(page, 0)).toHaveAttribute('aria-expanded', 'true');
    await expect(actionsSheet(page)).toBeVisible();
    await expect.poll(offered).toEqual(expected);
    await sheetRow(page, BOOK_ACTIONS.remove).click();
    await expect(confirmButton(page, BOOK_ACTIONS.cancel)).toBeFocused();
    // The question is above the sheet, which stays open under it.
    await expect(actionsSheet(page)).toBeVisible();
  });

  test('the header names the book and says it is on this device', async ({ page }) => {
    await installNativeMock(page);
    await openLibrary(page);
    await cover(page, 0).click({ button: 'right' });
    await expect(actionsSheet(page)).toHaveAccessibleName('Alpha');
    await expect(actionsSheet(page).locator('.sheet-subtitle')).toHaveText('Test Author · On this device');
  });

  test('no gesture opens a second sheet while one is open, and a folder gesture opens none', async ({ page }) => {
    await installNativeMock(page, { books: SERIES });
    await page.goto('/');
    await folderCard(page).click();
    await expect(folder(page)).toBeVisible();
    await folder(page).locator('.book').first().click({ button: 'right' });
    await expect(actionsSheet(page)).toHaveCount(1);
    const name = await actionsSheet(page).getAttribute('aria-labelledby');
    await folder(page).locator('.book').nth(1).dispatchEvent('contextmenu');
    await expect(actionsSheet(page)).toHaveCount(1);
    expect(await actionsSheet(page).getAttribute('aria-labelledby')).toBe(name);
  });
});

/** The sheet stays inside the viewport, adds no horizontal scroll and keeps 56 px rows and 48 px targets (bible 6.6). */
async function expectInside(page: Page) {
  await expect.poll(() => actionsSheet(page).evaluate(element => {
    const box = element.getBoundingClientRect();
    const library = document.querySelector('.library')!;
    const faults: string[] = [];
    if (box.left < -0.5 || box.right > innerWidth + 0.5) faults.push('inline ' + box.left + ' ' + box.right);
    if (box.top < -0.5 || box.bottom > innerHeight + 0.5) faults.push('block ' + box.top + ' ' + box.bottom);
    if (element.scrollWidth > element.clientWidth || library.scrollWidth > library.clientWidth
      || document.documentElement.scrollWidth > document.documentElement.clientWidth) faults.push('overflow');
    for (const row of element.querySelectorAll('.sheet-row')) {
      const target = row.getBoundingClientRect();
      if (target.height < 56) faults.push('row ' + target.width + 'x' + target.height);
    }
    for (const button of element.querySelectorAll('button')) {
      const target = button.getBoundingClientRect();
      if (target.width < 48 || target.height < 48) faults.push('target ' + target.width + 'x' + target.height);
    }
    return faults;
  })).toEqual([]);
}

const count = (page: Page, command: string) =>
  page.evaluate(name => window.__mock.commands.filter(entry => entry === name).length, command);
const pending = (page: Page, command: Held) => page.evaluate(name => window.__mock.pending(name), command);
const release = (page: Page, command: Held, index = 0) =>
  page.evaluate(([name, at]) => window.__mock.release(name as string, at as number), [command, index] as const);
const hold = (page: Page, command: Held) => page.evaluate(name => window.__mock.hold(name), command);
const unhold = (page: Page, command: Held) => page.evaluate(name => window.__mock.unhold(name), command);
const title = (page: Page, name: string) => shelf(page).locator('strong').getByText(name, { exact: true });
const focusIsConnected = (page: Page) =>
  page.evaluate(() => document.activeElement !== null && document.activeElement !== document.body && document.activeElement.isConnected);

/** Asks to remove the book at this position through its actions sheet and confirms by name. */
async function removeBook(page: Page, index: number) {
  await openBookActions(page, cover(page, index));
  await sheetRow(page, BOOK_ACTIONS.remove).click();
  await confirmButton(page, BOOK_ACTIONS.removeConfirm).click();
}

async function closeReader(page: Page, shelfShown = true) {
  await expect(page.getByRole('region', { name: 'Reader' })).toBeVisible();
  await expect.poll(() => count(page, 'write_leased_reading_state')).toBeGreaterThan(0);
  await page.getByRole('button', { name: 'Reading controls', exact: true }).press('Enter');
  await page.getByRole('button', { name: 'Library', exact: true }).click();
  if (shelfShown) await expect(shelf(page)).toBeVisible();
}

async function importBook(page: Page) {
  await chooseFiles(page, { name: 'imported.epub', buffer: FIXTURE });
}

/** The first book has the fixture's identity, so the reader can open it. */
const READABLE: Book[] = [{ ...BOOKS[0], id: FINGERPRINT }, ...BOOKS.slice(1)];

test.describe('library refresh', () => {
  let pageErrors: string[] = [];
  test.beforeEach(({ page }) => {
    pageErrors = [];
    page.on('pageerror', error => pageErrors.push(error.message));
  });
  test.afterEach(() => { expect(pageErrors).toEqual([]); });

  test('with the backfill held every card and Continue reading work and a book opens', async ({ page }) => {
    await page.addInitScript(id => localStorage.setItem('minima.last-read.v1', JSON.stringify({ id, chapter: 'Chapter 1' })), FINGERPRINT);
    await installNativeMock(page, { books: READABLE, held: ['backfill_catalog_metadata'] });
    await page.goto('/');
    await expect.poll(() => pending(page, 'backfill_catalog_metadata')).toBe(1);
    await expect(shelf(page).locator('.book')).toHaveCount(BOOKS.length);
    for (const card of await shelf(page).locator('.book').all()) await expect(card).toBeEnabled();
    await expect(page.getByRole('button', { name: 'Continue reading', exact: true })).toBeEnabled();
    await cover(page, 0).click();
    await expect(page.getByRole('region', { name: 'Reader' })).toBeVisible();
  });

  test('a list rejected at mount shows the storage notice and starts no backfill', async ({ page }) => {
    await installNativeMock(page, { held: ['list_library'] });
    await page.goto('/');
    await expect.poll(() => pending(page, 'list_library')).toBe(1);
    await page.evaluate(() => window.__mock.reject('list_library'));
    await expect(page.getByRole('alert')).toBeVisible();
    await expect(page.getByText('Nothing but the book.')).toBeVisible();
    await expect(shelf(page)).toHaveCount(0);
    expect(await count(page, 'backfill_catalog_metadata')).toBe(0);
  });

  test('a later rejected reload keeps the books already shown', async ({ page }) => {
    await installNativeMock(page);
    await openLibrary(page);
    await hold(page, 'list_library');
    await removeBook(page, 0);
    await expect.poll(() => pending(page, 'list_library')).toBe(1);
    await page.evaluate(() => window.__mock.reject('list_library'));
    await expect(page.locator('[data-lifecycle-status]')).toContainText('the library could not refresh');
    await expect(shelf(page).locator('.book')).toHaveCount(BOOKS.length);
  });

  test('a fill that updated books lists again and shows them', async ({ page }) => {
    await installNativeMock(page, { books: [{ ...BOOKS[0], unfilled: true }, BOOKS[1]] });
    await page.goto('/');
    await expect(title(page, 'Alpha (filled)')).toBeVisible();
    expect(await count(page, 'list_library')).toBe(2);
    await expect(page.getByRole('alert')).toHaveCount(0);
  });

  test('a fill that fails part way shows the fixed message and the books it filled', async ({ page }) => {
    await installNativeMock(page, {
      books: [{ ...BOOKS[0], unfilled: true }, { ...BOOKS[1], unfilled: true }],
      backfill: ['partial', 'fail'],
    });
    await page.goto('/');
    await expect(page.getByRole('alert')).toContainText('Book details could not be read; the library still works.');
    await expect(title(page, 'Alpha (filled)')).toBeVisible();
    await expect(title(page, 'Bravo')).toBeVisible();
  });

  test('an imported book is filled without being opened', async ({ page }) => {
    await installNativeMock(page);
    await page.goto('/');
    await expect.poll(() => count(page, 'backfill_catalog_metadata')).toBe(1);
    await importBook(page);
    await expect(title(page, 'Imported Book (filled)')).toBeVisible();
    expect(await count(page, 'acquire_book_lease')).toBe(0);
  });

  test('a book brought by a synchronization run is filled', async ({ page }) => {
    // An empty device: the run has no local publication to upload first.
    await installNativeMock(page, { books: [], remote: true });
    await page.goto('/');
    await expect.poll(() => count(page, 'backfill_catalog_metadata')).toBe(1);
    await syncNow(page).click();
    await expect(title(page, 'Remote Book (filled)')).toBeVisible();
  });

  test('a downloaded book is filled', async ({ page }) => {
    await installNativeMock(page, { books: [BOOKS[1]], remote: true });
    await page.goto('/');
    await expect.poll(() => count(page, 'backfill_catalog_metadata')).toBe(1);
    await title(page, 'Remote Book').click();
    await closeReader(page);
    await expect(title(page, 'Remote Book (filled)')).toBeVisible();
  });

  test('a reader close and two refreshes during a held drain cause exactly one follow-up', async ({ page }) => {
    await installNativeMock(page, { books: READABLE, held: ['backfill_catalog_metadata'] });
    await openLibrary(page);
    await cover(page, 0).click();
    await closeReader(page);
    await loadCatalog(page);
    for (const remaining of [BOOKS.length - 1, BOOKS.length - 2]) {
      await removeBook(page, 1);
      await expect(shelf(page).locator('.book')).toHaveCount(remaining);
      await expect(confirmDialog(page)).toHaveCount(0);
    }
    expect(await count(page, 'backfill_catalog_metadata')).toBe(1);
    await release(page, 'backfill_catalog_metadata');
    await expect.poll(() => count(page, 'backfill_catalog_metadata')).toBe(2);
    await release(page, 'backfill_catalog_metadata');
    await expect.poll(() => pending(page, 'backfill_catalog_metadata')).toBe(0);
    expect(await count(page, 'backfill_catalog_metadata')).toBe(2);
    expect(await page.evaluate(() => window.__mock.maxBackfills)).toBe(1);
  });

  test('a stale list that resolves last does not bring a removed book back', async ({ page }) => {
    await installNativeMock(page, { books: [{ ...BOOKS[0], unfilled: true }, BOOKS[1], BOOKS[2]], held: ['backfill_catalog_metadata'] });
    await page.goto('/');
    await expect.poll(() => pending(page, 'backfill_catalog_metadata')).toBe(1);
    await loadCatalog(page);
    await expect(shelf(page).locator('.book-actions')).toHaveCount(3);
    await hold(page, 'list_library');
    await unhold(page, 'backfill_catalog_metadata');
    await release(page, 'backfill_catalog_metadata');
    // The list after the fill still holds the book that is removed next.
    await expect.poll(() => pending(page, 'list_library')).toBe(1);
    await removeBook(page, 1);
    await expect.poll(() => pending(page, 'list_library')).toBe(2);
    await release(page, 'list_library', 1);
    await expect(title(page, 'Bravo')).toHaveCount(0);
    await release(page, 'list_library', 0);
    await expect(confirmDialog(page)).toHaveCount(0);
    await expect(title(page, 'Bravo')).toHaveCount(0);
    await expect(shelf(page).locator('.book')).toHaveCount(2);
  });

  test('a superseded removal waits for the newer list before it moves the focus', async ({ page }) => {
    await installNativeMock(page, { books: [{ ...BOOKS[0], unfilled: true }, BOOKS[1], BOOKS[2]], held: ['backfill_catalog_metadata'] });
    await page.goto('/');
    await expect.poll(() => pending(page, 'backfill_catalog_metadata')).toBe(1);
    await loadCatalog(page);
    await expect(shelf(page).locator('.book-actions')).toHaveCount(3);
    await hold(page, 'list_library');
    await removeBook(page, 1);
    await expect.poll(() => pending(page, 'list_library')).toBe(1);
    await unhold(page, 'backfill_catalog_metadata');
    await release(page, 'backfill_catalog_metadata');
    await expect.poll(() => pending(page, 'list_library')).toBe(2);
    await release(page, 'list_library', 0);
    await expect(confirmDialog(page)).toBeVisible();
    await release(page, 'list_library', 0);
    await expect(confirmDialog(page)).toHaveCount(0);
    await expect(title(page, 'Bravo')).toHaveCount(0);
    await expect.poll(() => focusIsConnected(page)).toBe(true);
  });

  test('a superseded import ends only after the newer list', async ({ page }) => {
    await installNativeMock(page, { books: [{ ...BOOKS[0], unfilled: true }], held: ['backfill_catalog_metadata'] });
    await page.goto('/');
    await expect.poll(() => pending(page, 'backfill_catalog_metadata')).toBe(1);
    await hold(page, 'list_library');
    await importBook(page);
    await expect.poll(() => pending(page, 'list_library')).toBe(1);
    await unhold(page, 'backfill_catalog_metadata');
    await release(page, 'backfill_catalog_metadata');
    await expect.poll(() => pending(page, 'list_library')).toBe(2);
    await release(page, 'list_library', 0);
    await expect(page.getByRole('status').filter({ hasText: 'Importing book' })).toBeVisible();
    await unhold(page, 'list_library');
    await release(page, 'list_library', 0);
    await expect(page.getByRole('status').filter({ hasText: '1 book added to the library.' })).toBeVisible();
    await expect(title(page, 'Imported Book (filled)')).toBeVisible();
  });

  test('a resolved conflict lists the library again and keeps the enriched row', async ({ page }) => {
    await installNativeMock(page, { conflict: true });
    await page.goto('/');
    await expect(shelf(page).locator('.book')).toHaveCount(BOOKS.length);
    await openSyncPanel(page);
    const before = await count(page, 'list_library');
    await choiceRows(page).click();
    await page.getByRole('dialog', { name: REVIEWS.chooseVersionHeading }).getByRole('radio', { name: /Reviewed title/ }).check();
    await page.getByRole('button', { name: REVIEWS.useThisVersion, exact: true }).click();
    await expect(title(page, 'Reviewed title')).toHaveAttribute('lang', 'en');
    // One listing by the resolver for its own comparison, one for the shelf.
    expect(await count(page, 'list_library')).toBe(before + 2);
  });

  test('opening a book or reloading during a held drain raises no page error', async ({ page }) => {
    await installNativeMock(page, { books: READABLE, held: ['backfill_catalog_metadata'] });
    await page.goto('/');
    await cover(page, 0).click();
    await expect(page.getByRole('region', { name: 'Reader' })).toBeVisible();
    await release(page, 'backfill_catalog_metadata');
    await page.reload();
    await expect.poll(() => pending(page, 'backfill_catalog_metadata')).toBe(1);
    await page.reload();
    await expect(shelf(page).locator('.book')).toHaveCount(BOOKS.length);
  });
});

/** A filled row: the sort keys default to the displayed title and to "Last, First". */
function row(index: number, title: string, author: string, published: string | null, extra: Partial<Book> = {}): Book {
  const words = author.split(' ');
  const sort = words.length > 1 ? words[words.length - 1] + ', ' + words.slice(0, -1).join(' ') : author;
  return {
    id: ids(index), title, author, filename: 'book-' + index + '.epub', titleSort: title,
    authors: author ? [{ name: author, sort }] : null, published, series: null, seriesIndex: null, language: 'en', ...extra,
  };
}

/** Nine books in an order that no grouping or sort choice produces. */
const SHELF: Book[] = [
  row(1, 'Emma', 'Jane Austen', '1815-12-23'),
  row(2, 'Good Omens', 'Terry Pratchett', '1990', { authors: [{ name: 'Terry Pratchett', sort: 'Pratchett, Terry' }, { name: 'Neil Gaiman', sort: 'Gaiman, Neil' }] }),
  row(3, 'Anonymous Tales', '', '1900'),
  row(4, 'An Old-Fashioned Girl', 'Louisa May Alcott', '1870', { titleSort: 'Old-Fashioned Girl, An' }),
  row(5, 'Pride and Prejudice', 'Jane Austen', '1813-01-28'),
  row(6, 'Émile', 'Jean-Jacques Rousseau', '1762', { language: 'fr' }),
  row(7, '1984', 'George Orwell', '1949'),
  row(8, 'Little Women', 'Louisa May Alcott', '1868'),
  row(9, 'Zadig', 'Voltaire', '0101-01-01'),
];

/** The group headings in order, each with the titles under it. */
const groups = (page: Page) => shelf(page).locator('.library-group').evaluateAll(items => items.map(item =>
  [item.querySelector('h2')!.textContent, Array.from(item.querySelectorAll('.book strong'), title => title.textContent)]));

async function seedView(page: Page, view: { groupBy?: string; sortBy?: string }) {
  await page.addInitScript(value => localStorage.setItem('minima.library-view.v1', value), JSON.stringify(view));
}

/** One author: a book and a series whose names need more than two lines, and a short title. */
const LONG_TITLES: Book[] = [
  row(1, 'Il mestiere di scrivere. Esercizi, lezioni, saggi di scrittura creativa', 'Raymond Carver', '1997'),
  row(2, 'Cathedral', 'Raymond Carver', '1983'),
  ...[1, 2].map(index => row(index + 2, 'Volume ' + index, 'Raymond Carver', '199' + index,
    { series: 'The Collected Stories, Essays and Poems of Raymond Carver', seriesIndex: index })),
];

/** The line under the title of every book card; a folder card has its count there. */
const authorLines = (page: Page) => shelf(page).locator('.book:not(.series-card) > strong + span');

/** How many lines each title or series name takes under its cover. */
const titleLines = (titles: Locator) => titles.evaluateAll(elements => elements.map(element =>
  Math.round(element.clientHeight / parseFloat(getComputedStyle(element).lineHeight))));

test.describe('grouped shelf', () => {
  test('by default books are grouped by author sort name and sorted by publication date', async ({ page }) => {
    await installNativeMock(page, { books: SHELF });
    await page.goto('/');
    await expect(shelf(page).locator('.book')).toHaveCount(9);
    expect(await groups(page)).toEqual([
      ['Louisa May Alcott', ['Little Women', 'An Old-Fashioned Girl']],
      ['Jane Austen', ['Pride and Prejudice', 'Emma']],
      ['George Orwell', ['1984']],
      ['Terry Pratchett', ['Good Omens']],
      ['Jean-Jacques Rousseau', ['Émile']],
      ['Voltaire', ['Zadig']],
      ['Unknown author', ['Anonymous Tales']],
    ]);
    await expect(page.getByRole('list', { name: 'Library', exact: true })).toHaveCount(1);
    await expect(page.getByRole('list', { name: 'Jane Austen', exact: true }).getByRole('listitem')).toHaveCount(2);
    await expect(title(page, 'Émile')).toHaveAttribute('lang', 'fr');
  });

  test('rows without enriched fields are grouped by the plain author', async ({ page }) => {
    const plain = SHELF.slice(0, 3).map(({ id, title, author, filename }) => ({ id, title, author, filename }) as Book);
    await installNativeMock(page, { books: plain });
    await page.goto('/');
    await expect(shelf(page).locator('.book')).toHaveCount(3);
    expect(await groups(page)).toEqual([
      ['Jane Austen', ['Emma']],
      ['Terry Pratchett', ['Good Omens']],
      ['Unknown author', ['Anonymous Tales']],
    ]);
    await expect(page.getByRole('alert')).toHaveCount(0);
  });

  test('grouped by author a card leaves the author to the heading and gives its title three lines', async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await installNativeMock(page, { books: LONG_TITLES });
    await page.goto('/');
    await expect(shelf(page).locator('.book')).toHaveCount(3);
    await expect(authorLines(page)).toHaveCount(0);
    // By date: Cathedral, the folder, Il mestiere di scrivere. The folder keeps its count, so its name has two lines.
    expect(await titleLines(shelf(page).locator('.book > strong'))).toEqual([1, 2, 3]);
    // The covers of one row stay level under titles of different length.
    await expect(shelf(page).locator('.series-card strong + span')).toHaveText('2 books');
    const tops = await shelf(page).locator('.cover-slot').evaluateAll(slots => slots.map(slot => slot.getBoundingClientRect().top));
    expect(Math.max(...tops) - Math.min(...tops)).toBeLessThan(0.5);
  });

  for (const groupBy of ['year', 'title']) {
    test('grouped by ' + groupBy + ' a card keeps its author and two title lines', async ({ page }) => {
      await seedView(page, { groupBy });
      await page.setViewportSize({ width: 390, height: 844 });
      await installNativeMock(page, { books: LONG_TITLES });
      await page.goto('/');
      await expect(shelf(page).locator('.book')).toHaveCount(3);
      await expect(authorLines(page)).toHaveText(['Raymond Carver', 'Raymond Carver']);
      expect(await titleLines(shelf(page).locator('.book > strong', { hasText: 'Il mestiere' }))).toEqual([2]);
    });
  }

  test('a book in a series folder keeps two title lines', async ({ page }) => {
    const long = 'What We Talk About When We Talk About Love, and Other Stories of Marriage';
    await page.setViewportSize({ width: 390, height: 844 });
    await installNativeMock(page, { books: LONG_TITLES.map(book => book.title === 'Volume 1' ? { ...book, title: long } : book) });
    await page.goto('/');
    await shelf(page).locator('.series-card').click();
    const title = page.locator('dialog.series-folder .book > strong', { hasText: long });
    await expect(title).toBeVisible();
    expect(await titleLines(title)).toEqual([2]);
  });

  test('a stored year grouping puts the newest year first and 0101 under Unknown year', async ({ page }) => {
    await seedView(page, { groupBy: 'year' });
    await installNativeMock(page, { books: [SHELF[4], SHELF[8], SHELF[7]] });
    await page.goto('/');
    await expect(shelf(page).locator('.book')).toHaveCount(3);
    expect(await groups(page)).toEqual([
      ['1868', ['Little Women']],
      ['1813', ['Pride and Prejudice']],
      ['Unknown year', ['Zadig']],
    ]);
  });

  test('a stored title grouping ignores diacritics, puts # last and shows no empty range', async ({ page }) => {
    await seedView(page, { groupBy: 'title' });
    await installNativeMock(page, { books: [SHELF[6], SHELF[5], SHELF[0], SHELF[3]] });
    await page.goto('/');
    await expect(shelf(page).locator('.book')).toHaveCount(4);
    expect(await groups(page)).toEqual([
      ['D–F', ['Émile', 'Emma']],
      ['M–O', ['An Old-Fashioned Girl']],
      ['#', ['1984']],
    ]);
  });

  for (const [sortBy, order] of [['author', ['Cress', 'Aster', 'Briar']], ['title', ['Briar', 'Cress', 'Aster']]] as const) {
    test(`a stored ${sortBy} sort orders the cards by the sort ${sortBy === 'author' ? 'names' : 'titles'}`, async ({ page }) => {
      await seedView(page, { groupBy: 'year', sortBy });
      await installNativeMock(page, { books: [
        row(1, 'Aster', 'Ann Young', '2000', { titleSort: 'Zeta' }),
        row(2, 'Briar', 'Zoe Zimmer', '2000', { titleSort: 'Alpha' }),
        row(3, 'Cress', 'Bob Abbott', '2000', { titleSort: 'Mu' }),
      ] });
      await page.goto('/');
      await expect(shelf(page).locator('.book')).toHaveCount(3);
      expect(await groups(page)).toEqual([['2000', [...order]]]);
    });
  }

  test('a backfill moves books under their new headings without a reload', async ({ page }) => {
    const books: Book[] = [
      row(1, 'Emma', 'austen', null, { authors: null, unfilled: true, fill: { title: 'Emma', authors: [{ name: 'Jane Austen', sort: 'Austen, Jane' }] } }),
      row(2, 'Little Women', 'Louisa May Alcott', '1868'),
    ];
    await installNativeMock(page, { books, held: ['backfill_catalog_metadata'] });
    await page.goto('/');
    await expect.poll(() => pending(page, 'backfill_catalog_metadata')).toBe(1);
    expect(await groups(page)).toEqual([['Louisa May Alcott', ['Little Women']], ['austen', ['Emma']]]);
    await release(page, 'backfill_catalog_metadata');
    await expect(shelf(page).getByRole('heading', { name: 'Jane Austen', exact: true })).toBeVisible();
    expect(await groups(page)).toEqual([['Louisa May Alcott', ['Little Women']], ['Jane Austen', ['Emma']]]);
  });

  test('the heading counts books and Continue reading stays above the groups and opens its book', async ({ page }) => {
    const books = [{ ...SHELF[0], id: FINGERPRINT }, ...SHELF.slice(1)];
    await page.addInitScript(id => localStorage.setItem('minima.last-read.v1', JSON.stringify({ id, chapter: 'Chapter 1' })), FINGERPRINT);
    await installNativeMock(page, { books });
    await page.goto('/');
    await expect(page.getByText('Library · 9 books', { exact: true })).toBeVisible();
    const resume = page.getByRole('button', { name: 'Continue reading', exact: true });
    const above = (await resume.boundingBox())!;
    const first = (await shelf(page).getByRole('heading', { level: 2 }).first().boundingBox())!;
    expect(above.y + above.height).toBeLessThanOrEqual(first.y);
    await resume.click();
    await expect(page.getByRole('region', { name: 'Reader' })).toBeVisible();
  });

  test('an empty library has no heading and one book is counted in the singular', async ({ page }) => {
    await installNativeMock(page, { books: [] });
    await page.goto('/');
    await expect(page.getByText('Nothing but the book.')).toBeVisible();
    await expect(page.locator('.shelf-heading')).toHaveCount(0);
    await expect(page.locator('.library').getByRole('heading', { level: 2 })).toHaveCount(0);
    await importBook(page);
    await expect(page.getByText('Library · 1 book', { exact: true })).toBeVisible();
  });

  test('every member of a series stays reachable through its folder', async ({ page }) => {
    const series = { series: 'Little Women', seriesIndex: 1 };
    await installNativeMock(page, { books: [{ ...SHELF[7], ...series }, { ...SHELF[3], ...series, seriesIndex: 2 }] });
    await page.goto('/');
    await expect(shelf(page).locator('.book')).toHaveCount(1);
    await expect(page.getByText('Library · 2 books', { exact: true })).toBeVisible();
    await shelf(page).getByRole('button', { name: 'Little Women, 2 books', exact: true }).click();
    await expect(page.getByRole('dialog', { name: 'Little Women' }).locator('.book')).toHaveCount(2);
  });

  for (const width of [360, 390, 900]) {
    test(`at ${width} px the grouped shelf does not overflow horizontally`, async ({ page }) => {
      await page.setViewportSize({ width, height: 640 });
      const long = 'Wolfeschlegelsteinhausenbergerdorffvoralternwarengewissenhaftschaferswessen';
      await installNativeMock(page, { books: [...SHELF, row(10, long, long, '2000')] });
      await page.goto('/');
      await expect(shelf(page).locator('.book')).toHaveCount(10);
      const overflow = await page.locator('.library').evaluate(element => Math.max(
        element.scrollWidth - element.clientWidth, document.documentElement.scrollWidth - window.innerWidth));
      expect(overflow).toBe(0);
    });
  }
});

test('the browser preview groups an imported book by its plain author, with no publication year', async ({ page }) => {
  const epub = Buffer.from(zipSync({
    mimetype: [strToU8('application/epub+zip'), { level: 0 }],
    'META-INF/container.xml': strToU8('<container xmlns="urn:oasis:names:tc:opendocument:xmlns:container" version="1.0"><rootfiles><rootfile full-path="book.opf" media-type="application/oebps-package+xml"/></rootfiles></container>'),
    'book.opf': strToU8('<package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="id"><metadata xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:identifier id="id">urn:uuid:minima-preview</dc:identifier><dc:title>Persuasion</dc:title><dc:creator>Jane Austen</dc:creator><dc:date>1817</dc:date><dc:language>en</dc:language><meta property="dcterms:modified">2026-01-01T00:00:00Z</meta></metadata><manifest><item id="nav" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav"/><item id="one" href="one.xhtml" media-type="application/xhtml+xml"/></manifest><spine><itemref idref="one"/></spine></package>'),
    'nav.xhtml': strToU8('<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops"><head><title>Contents</title></head><body><nav epub:type="toc"><ol><li><a href="one.xhtml">Chapter 1</a></li></ol></nav></body></html>'),
    'one.xhtml': strToU8('<html xmlns="http://www.w3.org/1999/xhtml"><head><title>One</title></head><body><h1>Chapter 1</h1><p>A quiet page.</p></body></html>'),
  }));
  await page.addInitScript(() => { Object.assign(window, { __mock: { unknown: [] } }); });
  await page.goto('/');
  await chooseFiles(page, { name: 'persuasion.epub', buffer: epub });
  await expect(shelf(page).locator('.book')).toHaveCount(1);
  expect(await groups(page)).toEqual([['Jane Austen', ['Persuasion']]]);

  await page.evaluate(() => localStorage.setItem('minima.library-view.v1', JSON.stringify({ groupBy: 'year' })));
  await page.reload();
  await expect(shelf(page).locator('.book')).toHaveCount(1);
  expect(await groups(page)).toEqual([['Unknown year', ['Persuasion']]]);
});

const viewButton = (page: Page) => page.getByRole('button', { name: 'View', exact: true });
const sheet = (page: Page) => page.getByRole('dialog', { name: 'View' });
const choice = (page: Page, group: 'Group by' | 'Sort by' | 'Order', name: string) =>
  sheet(page).getByRole('group', { name: group }).getByRole('radio', { name, exact: true });
/** Clicks the label row, which is the radio's target. */
const choose = (page: Page, group: 'Group by' | 'Sort by' | 'Order', name: string) =>
  sheet(page).getByRole('group', { name: group }).locator('label', { hasText: name }).click();
const storedView = (page: Page) => page.evaluate(() => localStorage.getItem('minima.library-view.v1'));

async function expectChoices(page: Page, groupBy: string, sortBy: string, order: string) {
  await expect(choice(page, 'Group by', groupBy)).toBeChecked();
  await expect(choice(page, 'Sort by', sortBy)).toBeChecked();
  await expect(choice(page, 'Order', order)).toBeChecked();
}

async function openSheet(page: Page, books: Book[] = SHELF) {
  await page.goto('/');
  await expect(shelf(page).locator('.book')).toHaveCount(books.length);
  await viewButton(page).click();
  await expect(sheet(page)).toBeVisible();
}

test.describe('view sheet', () => {
  test('on a wide window it is a small card under View that leaves the shelf in place', async ({ page }) => {
    await page.setViewportSize({ width: 1100, height: 900 });
    await installNativeMock(page, { books: SHELF });
    await openSheet(page);
    const before = await shelf(page).boundingBox();
    await page.keyboard.press('Escape');
    await expect(sheet(page)).toHaveCount(0);
    expect(await shelf(page).boundingBox()).toEqual(before);
    await viewButton(page).click();
    expect(await shelf(page).boundingBox()).toEqual(before);
    const button = (await page.locator('.view-button').boundingBox())!;
    await expect.poll(async () => Math.round((await sheet(page).boundingBox())!.y - button.y - button.height)).toBe(8);
    const card = (await sheet(page).boundingBox())!;
    expect(card.x + card.width).toBeCloseTo(button.x + button.width, 0);
    expect(card.width).toBeLessThanOrEqual(288);
    expect(await sheet(page).evaluate(element => element.scrollHeight - element.clientHeight)).toBeLessThanOrEqual(0);
    await expect(sheet(page).locator('.grab-handle')).toBeHidden();
  });

  test('on a short wide window it stays inside the window', async ({ page }) => {
    await page.setViewportSize({ width: 844, height: 390 });
    await installNativeMock(page, { books: SHELF });
    await openSheet(page);
    await expect.poll(async () => { const box = (await sheet(page).boundingBox())!; return box.y >= 0 && box.y + box.height <= 390 && box.x >= 0 && box.x + box.width <= 844; }).toBe(true);
  });

  test('on a phone it stays the bottom sheet', async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await installNativeMock(page, { books: SHELF });
    await openSheet(page);
    const box = (await sheet(page).boundingBox())!;
    expect(box.width).toBe(390);
    expect(box.y + box.height).toBeCloseTo(844, 0);
    await expect(sheet(page).locator('.grab-handle')).toBeVisible();
  });

  test('a press outside closes it and focuses View', async ({ page }) => {
    await page.setViewportSize({ width: 1100, height: 900 });
    await installNativeMock(page, { books: SHELF });
    await openSheet(page);
    await page.mouse.click(60, 860);
    await expect(sheet(page)).toHaveCount(0);
    await expect(viewButton(page)).toBeFocused();
  });

  test('it shows the current choices and applies a new one before it closes', async ({ page }) => {
    await installNativeMock(page, { books: SHELF });
    await openSheet(page);
    await expectChoices(page, 'Author', 'Publication date', 'Ascending');
    const before = await groups(page);
    await choose(page, 'Group by', 'Author');
    expect(await groups(page)).toEqual(before);
    expect(await storedView(page)).toBeNull();
    await choose(page, 'Group by', 'Title');
    await expect(sheet(page)).toBeVisible();
    expect((await groups(page)).map(([heading]) => heading)).toEqual(['A–C', 'D–F', 'G–I', 'J–L', 'M–O', 'P–R', 'V–Z', '#']);
    await expect(choice(page, 'Group by', 'Title')).toBeChecked();
  });

  test('Descending reverses the cards within each group and keeps the group order', async ({ page }) => {
    await installNativeMock(page, { books: SHELF });
    await openSheet(page);
    const ascending = await groups(page);
    await choose(page, 'Order', 'Descending');
    expect(await groups(page)).toEqual(ascending.map(([heading, titles]) => [heading, [...titles as string[]].reverse()]));
  });

  test('Escape and the close button close it and focus View; Tab never reaches the library', async ({ page }) => {
    await installNativeMock(page, { books: SHELF });
    await openSheet(page);
    for (let step = 0; step < 12; step += 1) {
      await page.keyboard.press('Tab');
      expect(await page.evaluate(() => document.activeElement === document.body || !!document.activeElement?.closest('dialog'))).toBe(true);
    }
    await page.keyboard.press('Escape');
    // A closed dialog leaves the accessibility tree, and the browser restores focus, before its
    // close event arrives: wait for the element to be removed before opening it again.
    await expect(page.locator('dialog.sheet')).toHaveCount(0);
    await expect(viewButton(page)).toBeFocused();
    await viewButton(page).press('Enter');
    await sheet(page).getByRole('button', { name: 'Close', exact: true }).click();
    await expect(sheet(page)).toHaveCount(0);
    await expect(viewButton(page)).toBeFocused();
  });

  test('the three choices are restored after a reload and no view change reaches the native side', async ({ page }) => {
    await installNativeMock(page, { books: SHELF });
    await openSheet(page);
    await expect.poll(() => count(page, 'backfill_catalog_metadata')).toBe(1);
    await expect.poll(() => count(page, 'read_cover_thumbnail')).toBe(SHELF.length);
    const sent = () => page.evaluate(() => window.__mock.commands.length);
    const before = await sent();
    await choose(page, 'Group by', 'Title');
    await choose(page, 'Sort by', 'Author');
    await choose(page, 'Order', 'Descending');
    await page.keyboard.press('Escape');
    await expect(sheet(page)).toHaveCount(0);
    expect(await sent()).toBe(before);
    await openSheet(page);
    await expectChoices(page, 'Title', 'Author', 'Descending');
  });

  test('a corrupt stored value gives the default without a notice', async ({ page }) => {
    await page.addInitScript(() => localStorage.setItem('minima.library-view.v1', 'not json'));
    await installNativeMock(page, { books: SHELF });
    await openSheet(page);
    await expectChoices(page, 'Author', 'Publication date', 'Ascending');
    await expect(page.getByRole('alert')).toHaveCount(0);
  });

  test('a choice applies without a notice when it cannot be stored', async ({ page }) => {
    await page.addInitScript(() => {
      const write = Storage.prototype.setItem;
      Storage.prototype.setItem = function (key: string, value: string) {
        if (key === 'minima.library-view.v1') throw new DOMException('full', 'QuotaExceededError');
        write.call(this, key, value);
      };
    });
    await installNativeMock(page, { books: SHELF });
    await openSheet(page);
    await choose(page, 'Group by', 'Publication year');
    await expect(shelf(page).getByRole('heading', { name: '1868', exact: true })).toBeVisible();
    await expect(choice(page, 'Group by', 'Publication year')).toBeChecked();
    await expect(page.getByRole('alert')).toHaveCount(0);
  });

  test('an error raised while it is open is shown once, inside it', async ({ page }) => {
    await installNativeMock(page, { books: SHELF, held: ['backfill_catalog_metadata'] });
    await openSheet(page);
    await expect.poll(() => pending(page, 'backfill_catalog_metadata')).toBe(1);
    await page.evaluate(() => window.__mock.reject('backfill_catalog_metadata'));
    await expect(sheet(page).getByRole('alert')).toBeVisible();
    await expect(page.getByRole('alert')).toHaveCount(1);
    await sheet(page).getByRole('button', { name: 'Close', exact: true }).click();
    await expect(page.getByRole('alert')).toHaveCount(1);
  });

  test('an empty library has no View button', async ({ page }) => {
    await installNativeMock(page, { books: [] });
    await page.goto('/');
    await expect(page.getByText('Nothing but the book.')).toBeVisible();
    await expect(viewButton(page)).toHaveCount(0);
  });

  test('View is disabled while a removal confirmation is pending', async ({ page }) => {
    await installNativeMock(page);
    await openLibrary(page);
    await expect(viewButton(page)).toBeEnabled();
    await cover(page, 0).click({ button: 'right' });
    await sheetRow(page, BOOK_ACTIONS.remove).click();
    await expect(confirmButton(page, BOOK_ACTIONS.removeConfirm)).toBeVisible();
    await expect(viewButton(page)).toBeDisabled();
    await page.keyboard.press('Escape');
    await expect(viewButton(page)).toBeEnabled();
    await page.keyboard.press('Escape');
    await expect(actionsSheet(page)).toHaveCount(0);
  });

  for (const [width, height] of [[390, 844], [900, 700]]) {
    test(`at ${width} px it is a ${width < 600 ? 'bottom sheet' : 'card under View'} with 48 px targets`, async ({ page }) => {
      await page.setViewportSize({ width, height });
      await installNativeMock(page, { books: SHELF });
      await openSheet(page);
      const box = (await sheet(page).boundingBox())!;
      if (width < 600) {
        expect([box.x, box.width, box.y + box.height]).toEqual([0, width, height]);
        expect(box.y).toBeGreaterThan(0);
      } else {
        // 18 rem wide, 8 px under the button, and inside the window (bible §6.6).
        const button = (await viewButton(page).boundingBox())!;
        expect([box.width, Math.round(box.y - button.y - button.height)]).toEqual([288, 8]);
        expect(box.y + box.height).toBeLessThanOrEqual(height);
      }
      const small = await sheet(page).locator('button, label').evaluateAll(targets => targets
        .map(target => target.getBoundingClientRect())
        .filter(target => target.width < 48 || target.height < 48).length);
      expect(small).toBe(0);
      const opener = (await viewButton(page).boundingBox())!;
      expect(Math.min(opener.width, opener.height)).toBeGreaterThanOrEqual(48);
    });
  }

  test.describe('in E-ink', () => {
    test('it is white with a black edge, inverts the selection and does not animate', async ({ page }) => {
      await page.addInitScript(() => localStorage.setItem('minima.appearance.v1', JSON.stringify({ appearance: 'eink' })));
      await installNativeMock(page, { books: SHELF });
      await openSheet(page);
      const style = (locator: Locator) => locator.evaluate(element => {
        const computed = getComputedStyle(element);
        return {
          background: computed.backgroundColor, color: computed.color, shadow: computed.boxShadow,
          edge: [computed.borderTopStyle, computed.borderTopColor].join(' '),
          // Chromium rounds a computed border width down to whole pixels, so the token is read too.
          token: computed.getPropertyValue('--page-edge'),
          motion: [computed.animationName, computed.transitionDuration].join(' '),
        };
      });
      expect(await style(sheet(page))).toMatchObject({
        background: 'rgb(255, 255, 255)', edge: 'solid rgb(0, 0, 0)', token: '1.5px solid #000000', shadow: 'none', motion: 'none 0s',
      });
      const pill = (name: string) => sheet(page).locator('label', { hasText: name });
      expect(await style(pill('Ascending'))).toMatchObject({ background: 'rgb(0, 0, 0)', color: 'rgb(255, 255, 255)', motion: 'none 0s' });
      expect(await style(pill('Descending'))).toMatchObject({ color: 'rgb(0, 0, 0)' });
    });
  });
});

const member = (index: number, name: string, published: string | null, seriesIndex: number | null, author = 'Louisa May Alcott', series = 'Little Women') =>
  row(index, name, author, published, { series, seriesIndex });

/** Listed out of series order; the two third books are ordered by sort title. */
const SERIES: Book[] = [
  member(1, 'Second', '1869', 2, 'Another Writer', 'little women '),
  member(2, 'Middle', '1868', 1.5),
  member(3, 'First', '0101-01-01', 1),
  member(4, 'Loose', '1871', null),
  member(5, 'Zeta Third', null, 3),
  member(6, 'Alpha Third', '1880', 3),
  member(7, 'Unplaced', null, null),
  row(8, 'Emma', 'Jane Austen', '1815', { series: 'Highbury', seriesIndex: 1 }),
];
const SERIES_ORDER = ['First', 'Middle', 'Second', 'Alpha Third', 'Zeta Third', 'Loose', 'Unplaced'];

const folderCard = (page: Page, name = 'Little Women, 7 books') => shelf(page).getByRole('button', { name, exact: true });
const folder = (page: Page) => page.getByRole('dialog', { name: 'Little Women' });
const folderTitles = (page: Page) => folder(page).locator('.book strong').allTextContents();

async function openFolderScreen(page: Page, books: Book[] = SERIES, name = 'Little Women, 7 books') {
  await installNativeMock(page, { books });
  await page.goto('/');
  await folderCard(page, name).click();
  await expect(folder(page)).toBeVisible();
}

test.describe('series folder', () => {
  test('a series is one folder card in its lead book group; a single volume is an ordinary card', async ({ page }) => {
    await installNativeMock(page, { books: SERIES });
    await page.goto('/');
    await expect(folderCard(page)).toBeVisible();
    await expect(folderCard(page).locator('strong')).toHaveText('Little Women');
    await expect(folderCard(page)).toContainText('7 books');
    expect(await groups(page)).toEqual([['Louisa May Alcott', ['Little Women']], ['Jane Austen', ['Emma']]]);
    // The first book's cover over two 1 px offset frames.
    await expect(folderCard(page).locator('.cover')).toContainText('First');
    const boxes = await folderCard(page).locator('.folder-frame, .cover').evaluateAll(parts => parts.map(part => {
      const box = part.getBoundingClientRect();
      return { x: box.x, y: box.y, edge: getComputedStyle(part).borderTopWidth };
    }));
    expect(boxes.map(box => [box.x - boxes[2].x, boxes[2].y - box.y])).toEqual([[8, 8], [4, 4], [0, 0]]);
    expect(boxes.slice(0, 2).map(box => box.edge)).toEqual(['1px', '1px']);
  });

  for (const how of ['click', 'Enter']) {
    test(`${how} opens a modal folder headed by the series, with the library inert`, async ({ page }) => {
      await installNativeMock(page, { books: SERIES });
      await page.goto('/');
      if (how === 'click') await folderCard(page).click(); else await folderCard(page).press('Enter');
      await expect(folder(page).getByRole('heading', { level: 2, name: 'Little Women' })).toBeVisible();
      await expect(folder(page).getByRole('button', { name: 'Back', exact: true })).toBeFocused();
      await expect(page.getByRole('button', { name: 'Library', exact: true })).toHaveCount(0);
      await page.locator('[aria-label="Import EPUB"]').evaluate(element => (element as HTMLElement).focus());
      expect(await folder(page).evaluate(element => element.contains(document.activeElement))).toBe(true);
    });
  }

  test('activating a book in the folder opens it, and closing the reader leaves no folder', async ({ page }) => {
    const books = [member(1, 'First', '1868', 1), member(2, 'Second', '1869', 2)];
    await openFolderScreen(page, [{ ...books[0], id: FINGERPRINT }, books[1]], 'Little Women, 2 books');
    await folder(page).locator('.book').first().click();
    await closeReader(page);
    await expect(page.getByRole('dialog')).toHaveCount(0);
  });

  test('books are listed by position then sort title, whatever the View choices', async ({ page }) => {
    await openFolderScreen(page);
    expect(await folderTitles(page)).toEqual(SERIES_ORDER);
    await folder(page).getByRole('button', { name: 'Back', exact: true }).click();
    await viewButton(page).click();
    await choose(page, 'Sort by', 'Title');
    await choose(page, 'Order', 'Descending');
    await sheet(page).getByRole('button', { name: 'Close', exact: true }).click();
    await folderCard(page).click();
    expect(await folderTitles(page)).toEqual(SERIES_ORDER);
  });

  test('the subtitle names the lead author and captions show only what is known', async ({ page }) => {
    await openFolderScreen(page);
    await expect(folder(page).locator('.folder-subtitle')).toHaveText('Louisa May Alcott · 7 books in your library');
    const captions = await folder(page).locator('.book').evaluateAll(books =>
      books.map(book => book.querySelector(':scope > strong + span')?.textContent ?? null));
    expect(captions).toEqual(['Book 1', 'Book 1.5 · 1868', 'Book 2 · 1869', 'Book 3 · 1880', 'Book 3', '1871', null]);
    // Bible §6.6: the caption stands in place of the author line, also when there is no caption.
    // The typographic cover, itself a span, draws the author too.
    await expect(folder(page).locator('.book > span:not(.cover)', { hasText: 'Louisa May Alcott' })).toHaveCount(0);
  });

  test('a book outside a folder keeps its author line', async ({ page }) => {
    await seedView(page, { groupBy: 'title' });
    await installNativeMock(page, { books: [row(1, 'Emma', 'Jane Austen', '1815')] });
    await page.goto('/');
    await expect(shelf(page).locator('.book strong + span')).toHaveText('Jane Austen');
  });

  test('a lead book without an author leaves the count alone', async ({ page }) => {
    await openFolderScreen(page, [member(1, 'First', '1868', 1, ''), member(2, 'Second', '1869', 2)], 'Little Women, 2 books');
    await expect(folder(page).locator('.folder-subtitle')).toHaveText('2 books in your library');
  });

  for (const how of ['Back', 'Escape']) {
    test(`${how} returns to the same scroll position with focus on the folder card`, async ({ page }) => {
      await page.setViewportSize({ width: 390, height: 640 });
      const others = Array.from({ length: 12 }, (_, index) => row(20 + index, 'Other ' + index, 'Aaron Aardvark', '1900'));
      await installNativeMock(page, { books: [...others, ...SERIES.slice(0, 7)] });
      await page.goto('/');
      await folderCard(page).scrollIntoViewIfNeeded();
      const scroll = () => page.locator('.library').evaluate(element => element.scrollTop);
      const before = await scroll();
      expect(before).toBeGreaterThan(0);
      await folderCard(page).click();
      await folder(page).evaluate(element => element.scrollTo(0, element.scrollHeight));
      await expect(folder(page)).toHaveCSS('overscroll-behavior-y', 'contain');
      if (how === 'Back') await folder(page).getByRole('button', { name: 'Back', exact: true }).click();
      else await page.keyboard.press('Escape');
      await expect(page.getByRole('dialog')).toHaveCount(0);
      await expect(folderCard(page)).toBeFocused();
      expect(await scroll()).toBe(before);
    });
  }

  test('a right click or long press on the folder card offers nothing and the next tap opens it', async ({ page }) => {
    await installNativeMock(page, { books: SERIES });
    await page.goto('/');
    const prevented = await folderCard(page).evaluate(element =>
      !element.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true })));
    expect(prevented).toBe(true);
    await folderCard(page).dispatchEvent('pointerdown', { pointerType: 'touch', isPrimary: true, button: 0 });
    // Longer than the 500 ms long press of a book card.
    await page.waitForTimeout(600);
    await folderCard(page).dispatchEvent('pointerup', { pointerType: 'touch', isPrimary: true, button: 0 });
    await expect(actionsSheet(page)).toHaveCount(0);
    await expect(page.getByRole('dialog')).toHaveCount(0);
    await folderCard(page).click();
    await expect(folder(page)).toBeVisible();
  });

  test('a book in the folder offers the same rows as in the grid, and none while a confirmation is open', async ({ page }) => {
    const books = [...SERIES, row(9, 'Zadig', 'Voltaire', '1747')];
    await installNativeMock(page, { books });
    await page.goto('/');
    await loadCatalog(page);
    await folderCard(page).click();
    await folder(page).locator('.book').first().click({ button: 'right' });
    await expect(actionRows(page)).toHaveText([BOOK_ACTIONS.export, BOOK_ACTIONS.edit, BOOK_ACTIONS.finish, BOOK_ACTIONS.evictText, BOOK_ACTIONS.remove]);
    for (const row of await actionRows(page).all()) await expect(row).toBeEnabled();
    // The sheet takes the first Escape and the folder the second.
    await page.keyboard.press('Escape');
    await expect(actionsSheet(page)).toHaveCount(0);
    await expect(folder(page).locator('.book').first()).toBeFocused();
    await page.keyboard.press('Escape');
    await expect(page.getByRole('dialog')).toHaveCount(0);
    // A confirmation raised from a sheet holds the other sheets back: no gesture opens one under it.
    await folderCard(page).click();
    await folder(page).locator('.book').first().click({ button: 'right' });
    await sheetRow(page, BOOK_ACTIONS.remove).click();
    await expect(confirmDialog(page)).toBeVisible();
    await shelf(page).getByRole('button', { name: /^Zadig/ }).dispatchEvent('contextmenu');
    await expect(actionsSheet(page)).toHaveCount(1);
    await expect(actionsSheet(page)).not.toContainText('Zadig');
    await expect(confirmDialog(page)).toHaveCount(1);
  });

  test('the folder card is disabled while an operation is pending', async ({ page }) => {
    await installNativeMock(page, { books: SERIES });
    await page.goto('/');
    await expect(folderCard(page)).toBeEnabled();
    await hold(page, 'list_library');
    await importBook(page);
    await expect(folderCard(page)).toBeDisabled();
  });

  test('title ids stay unique with the folder open', async ({ page }) => {
    await openFolderScreen(page);
    const ids = await page.locator('[id^="book-title-"]').evaluateAll(titles => titles.map(title => title.id));
    expect(ids.length).toBe(SERIES.length);
    expect(new Set(ids).size).toBe(ids.length);
  });

  test('in E-ink the folder is white with a black edge and black frames', async ({ page }) => {
    await page.addInitScript(() => localStorage.setItem('minima.appearance.v1', JSON.stringify({ appearance: 'eink' })));
    await openFolderScreen(page);
    await expect(folder(page)).toHaveCSS('background-color', 'rgb(255, 255, 255)');
    await expect(folder(page)).toHaveCSS('border-top-color', 'rgb(0, 0, 0)');
    await expect(folder(page)).toHaveCSS('border-top-style', 'solid');
    await expect(folderCard(page).locator('.folder-frame').first()).toHaveCSS('border-top-color', 'rgb(0, 0, 0)');
  });
});

/** What a book in an open folder raises is shown, and answered, inside that folder (FR-30, FR-31, FR-33). */
test.describe('flows over a series folder', () => {
  const confirmation = confirmDialog;
  const status = (page: Page) => page.locator('[data-lifecycle-status]');
  const review = (page: Page) => page.getByRole('dialog', { name: REVIEWS.resumeHeading });
  const card = (page: Page, index: number) => folder(page).locator('.book').nth(index);
  const syncButton = (page: Page) => syncDetails(page);

  /** The row actions come from the remote catalog; the sync panel is opened only when asked. */
  async function enterFolder(page: Page, { books = SERIES, sync = false, name = 'Little Women, 7 books', ...options }: MockOptions & { sync?: boolean; name?: string } = {}) {
    await installNativeMock(page, { books, ...options });
    await page.goto('/');
    await loadCatalog(page);
    if (sync) {
      await syncButton(page).click();
      await expect(syncButton(page)).toHaveAttribute('aria-expanded', 'true');
    }
    // A press outside the floating panel only closes it, so with the panel open the click goes to the card itself.
    if (sync) await folderCard(page, name).evaluate(element => (element as HTMLElement).click());
    else await folderCard(page, name).click();
    await expect(folder(page)).toBeVisible();
  }

  async function askRemoval(page: Page, index = 0) {
    await openBookActions(page, card(page, index));
    await sheetRow(page, BOOK_ACTIONS.remove).click();
    await expect(confirmButton(page, BOOK_ACTIONS.cancel)).toBeFocused();
  }

  test('a removal asked in the folder is confirmed by name over it, and its status shows in the folder once', async ({ page }) => {
    await enterFolder(page);
    const name = await card(page, 0).locator('strong').innerText();
    await askRemoval(page);
    await expect(confirmation(page)).toBeInViewport();
    await expect(confirmation(page)).toHaveCount(1);
    await expect(confirmation(page)).toHaveAccessibleName('Remove “' + name + '” from the library on all devices?');
    await confirmButton(page, BOOK_ACTIONS.removeConfirm).click();
    await expect(folder(page).locator('.book')).toHaveCount(SERIES_ORDER.length - 1);
    await expect(folder(page).locator('[data-lifecycle-status]')).toBeInViewport();
    await expect(status(page)).toHaveCount(1);
    await expect(actionsSheet(page)).toHaveCount(0);
    await folder(page).getByRole('button', { name: 'Back', exact: true }).click();
    await expect(page.getByRole('dialog')).toHaveCount(0);
    await expect(status(page)).toHaveCount(1);
  });

  test('the removal success says the book can be restored in Settings and never that it is deleted', async ({ page }) => {
    await enterFolder(page);
    await askRemoval(page);
    await confirmButton(page, BOOK_ACTIONS.removeConfirm).click();
    await expect(status(page)).toHaveText(BOOK_ACTIONS.removedSuccess);
    await expect(status(page)).not.toContainText(/delet|permanent|cannot bring/i);
    // Removal publishes the tombstone through the journal alone: no object is deleted and no provider is asked.
    expect(await page.evaluate(names => window.__mock.commands.filter(name => names.includes(name)), PROVIDER_COMMANDS)).toEqual([]);
  });

  test('Escape closes the sheet, then the folder, and leaves the sync panel open', async ({ page }) => {
    await enterFolder(page, { sync: true });
    await card(page, 0).click({ button: 'right' });
    await expect(actionsSheet(page)).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(actionsSheet(page)).toHaveCount(0);
    await expect(folder(page)).toBeVisible();
    await expect(card(page, 0)).toBeFocused();
    await page.keyboard.press('Escape');
    await expect(page.getByRole('dialog')).toHaveCount(0);
    await expect(syncButton(page)).toHaveAttribute('aria-expanded', 'true');
  });

  test('Escape with the focus on a row of the sheet closes the sheet only', async ({ page }) => {
    await enterFolder(page);
    await card(page, 0).click({ button: 'right' });
    await actionRows(page).last().focus();
    await page.keyboard.press('Escape');
    await expect(actionsSheet(page)).toHaveCount(0);
    await expect(folder(page)).toBeVisible();
    await expect(card(page, 0)).toBeFocused();
  });

  test('Escape on the confirmation cancels the pending removal only, then the sheet, then the folder', async ({ page }) => {
    await enterFolder(page);
    await askRemoval(page);
    await page.keyboard.press('Escape');
    await expect(confirmation(page)).toHaveCount(0);
    // The sheet stays under the question and takes the focus back on the row that asked; nothing is announced.
    await expect(actionsSheet(page)).toBeVisible();
    await expect(sheetRow(page, BOOK_ACTIONS.remove)).toBeFocused();
    await expect(status(page)).toHaveCount(0);
    await page.keyboard.press('Escape');
    await expect(actionsSheet(page)).toHaveCount(0);
    await expect(folder(page)).toBeVisible();
    await expect(card(page, 0)).toBeFocused();
    await page.keyboard.press('Escape');
    await expect(page.getByRole('dialog')).toHaveCount(0);
    expect(await count(page, 'remove_sync_publication')).toBe(0);
  });

  test('while the removal runs Escape does nothing, and a failed one is reported once in the folder', async ({ page }) => {
    await enterFolder(page, { sync: true });
    await askRemoval(page);
    await hold(page, 'remove_sync_publication');
    await confirmButton(page, BOOK_ACTIONS.removeConfirm).click();
    await expect.poll(() => pending(page, 'remove_sync_publication')).toBe(1);
    await expect(confirmButton(page, BOOK_ACTIONS.removeConfirm)).toHaveAttribute('aria-disabled', 'true');
    await page.keyboard.press('Escape');
    await page.keyboard.press('Escape');
    await expect(folder(page)).toBeVisible();
    await expect(confirmation(page)).toHaveCount(1);
    await expect(syncButton(page)).toHaveAttribute('aria-expanded', 'true');
    await page.evaluate(() => window.__mock.reject('remove_sync_publication'));
    await expect(confirmation(page)).toHaveCount(0);
    await expect(folder(page).locator('[data-lifecycle-status]')).toBeVisible();
    await expect(status(page)).toHaveCount(1);
    await expect(card(page, 0)).toBeFocused();
    await expect(folder(page).locator('.book')).toHaveCount(SERIES_ORDER.length);
    expect(await count(page, 'remove_sync_publication')).toBe(1);
    await folder(page).getByRole('button', { name: 'Back', exact: true }).click();
    await expect(status(page)).toHaveCount(1);
  });

  test('opening and its failure are reported once inside the folder, and Escape then spares the sync panel', async ({ page }) => {
    await enterFolder(page, { sync: true });
    await hold(page, 'acquire_book_lease');
    await card(page, 0).click();
    await expect.poll(() => pending(page, 'acquire_book_lease')).toBe(1);
    const opening = page.getByText('Opening book…');
    await expect(folder(page).getByText('Opening book…')).toBeVisible();
    await expect(opening).toHaveCount(1);
    // The position review and then the reader each ask for the lease: every request is refused.
    await expect.poll(async () => {
      await page.evaluate(() => window.__mock.reject('acquire_book_lease'));
      return page.getByRole('alert').count();
    }).toBe(1);
    await expect(folder(page).getByRole('alert')).toBeVisible();
    await expect(page.getByRole('alert')).toHaveCount(1);
    await expect(opening).toHaveCount(0);
    // The disabled card dropped the focus to the page body; the folder is still the top layer.
    await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
    await page.keyboard.press('Escape');
    await expect(page.getByRole('dialog')).toHaveCount(0);
    await expect(syncButton(page)).toHaveAttribute('aria-expanded', 'true');
    await expect(page.getByRole('alert')).toHaveCount(1);
  });

  const pair = [{ ...member(1, 'First', '1868', 1), id: FINGERPRINT }, member(2, 'Second', '1869', 2)];
  const conflicted = () => ({ books: pair, resume: true, name: 'Little Women, 2 books' });

  for (const how of ['Cancel', 'Escape']) {
    test(`a resume review raised in the folder is a dialog over it; ${how} keeps the folder`, async ({ page }) => {
      await enterFolder(page, conflicted());
      await card(page, 0).click();
      await expect(review(page)).toBeInViewport();
      await expect(review(page)).toHaveCount(1);
      await expect(review(page).locator(':focus')).toHaveCount(1);
      if (how === 'Cancel') await review(page).getByRole('button', { name: REVIEWS.cancel, exact: true }).click();
      else await page.keyboard.press('Escape');
      await expect(review(page)).toHaveCount(0);
      await expect(folder(page)).toBeVisible();
      await expect(card(page, 0)).toBeFocused();
      expect(await count(page, 'adopt_sync_resume')).toBe(0);
      expect(await count(page, 'write_leased_reading_state')).toBe(0);
    });
  }

  test('confirming the resume review from the folder opens the reader', async ({ page }) => {
    await enterFolder(page, conflicted());
    await card(page, 0).click();
    await review(page).getByRole('radio').check();
    await review(page).getByRole('button', { name: REVIEWS.useThisPosition, exact: true }).click();
    await expect(page.getByRole('region', { name: 'Reader' })).toBeVisible();
    await expect(page.getByRole('dialog')).toHaveCount(0);
  });
});

/** Where the focus lands when the card that had it is gone (FR-27, FR-36, EC-14, EC-15, EC-25a). */
test.describe('focus restore', () => {
  const trio = [member(1, 'First', '1868', 1), member(2, 'Second', '1869', 2), member(3, 'Third', '1870', 3)];
  const duo = trio.slice(0, 2);
  const folderName = (books: Book[]) => `Little Women, ${books.length} books`;
  const card = (page: Page, name: string) => folder(page).getByRole('button', { name: new RegExp('^' + name) });
  const gridCard = (page: Page, name: string) => shelf(page).getByRole('button', { name: new RegExp('^' + name) });
  const status = (page: Page) => page.locator('[data-lifecycle-status]');
  const importButton = (page: Page) => page.getByRole('button', { name: 'Import EPUB', exact: true });
  const continueButton = (page: Page) => page.getByRole('button', { name: 'Continue reading', exact: true });

  /** The row actions come from the local catalog, which is read again when the sync details open. */
  async function start(page: Page, books: Book[], options: MockOptions = {}) {
    await installNativeMock(page, { ...options, books });
    await page.goto('/');
    await loadCatalog(page);
  }

  /** Chooses a row of the target's sheet; the removal asks its named question, the eviction asks nothing. */
  async function ask(page: Page, target: Locator, action: 'Remove from library' | 'Remove downloaded copy' = 'Remove from library') {
    await openBookActions(page, target);
    await sheetRow(page, action).click();
    if (action === 'Remove from library') await expect(confirmButton(page, BOOK_ACTIONS.cancel)).toBeFocused();
    else await expect(confirmDialog(page)).toHaveCount(0);
  }

  const confirmAction = (page: Page) => confirmButton(page, BOOK_ACTIONS.removeConfirm).click();

  /** Confirms a removal and counts every focus move made once its answer arrives. */
  async function confirmCountingFocus(page: Page) {
    await hold(page, 'remove_sync_publication');
    await confirmAction(page);
    await expect.poll(() => pending(page, 'remove_sync_publication')).toBe(1);
    await page.evaluate(() => {
      const moves = { count: 0 };
      Object.assign(window, { __focusMoves: moves });
      document.addEventListener('focusin', () => { moves.count += 1; });
    });
    await release(page, 'remove_sync_publication');
    // The status is set once the flows are where they will stay, so its arrival ends the focus counting.
    await expect(status(page)).toHaveCount(1);
  }
  const focusMoves = (page: Page) => page.evaluate(() => (window as unknown as { __focusMoves: { count: number } }).__focusMoves.count);

  test('Remove from library in a two-book folder dissolves it and focuses the survivor', async ({ page }) => {
    await start(page, duo);
    await folderCard(page, folderName(duo)).click();
    await ask(page, card(page, 'First'));
    await confirmAction(page);
    await expect(page.getByRole('dialog')).toHaveCount(0);
    await expect(gridCard(page, 'Second')).toBeFocused();
    await expect(status(page)).toHaveCount(1);
  });

  test('Remove downloaded copy keeps the book in its folder, marked as not on this device and focused', async ({ page }) => {
    await start(page, duo, { cloud: {} });
    await folderCard(page, folderName(duo)).click();
    await ask(page, card(page, 'First'), 'Remove downloaded copy');
    await expect(card(page, 'First')).toHaveAccessibleName(/not on this device$/);
    await expect(card(page, 'First')).toBeFocused();
    await expect(folder(page).locator('.book')).toHaveCount(2);
    await expect(status(page)).toHaveCount(1);
  });

  test('the dissolving removal moves the focus once', async ({ page }) => {
    await start(page, duo);
    await folderCard(page, folderName(duo)).click();
    await ask(page, card(page, 'Second'));
    await confirmCountingFocus(page);
    await expect(gridCard(page, 'First')).toBeFocused();
    expect(await focusMoves(page)).toBe(1);
  });

  test('a fill that renames a series dissolves the open folder and focuses the survivor', async ({ page }) => {
    await installNativeMock(page, { books: [duo[0], { ...duo[1], unfilled: true, fill: { series: 'Elsewhere' } }], held: ['backfill_catalog_metadata'] });
    await page.goto('/');
    await folderCard(page, folderName(duo)).click();
    await expect.poll(() => pending(page, 'backfill_catalog_metadata')).toBe(1);
    await card(page, 'Second').focus();
    await release(page, 'backfill_catalog_metadata');
    await expect(page.getByRole('dialog')).toHaveCount(0);
    await expect(gridCard(page, 'First')).toBeFocused();
  });

  for (const [removed, next] of [['Second', 'Third'], ['Third', 'Second']]) {
    test(`removing ${removed} of three keeps the folder and focuses ${next}`, async ({ page }) => {
      await start(page, trio);
      await folderCard(page, folderName(trio)).click();
      await ask(page, card(page, removed));
      await confirmCountingFocus(page);
      await expect(folder(page)).toBeVisible();
      await expect(card(page, next)).toBeFocused();
      await expect(status(page)).toHaveCount(1);
      await expect(status(page)).toHaveAttribute('role', 'status');
      expect(await focusMoves(page)).toBe(1);
    });
  }

  test('a failed removal returns the focus to its trigger and reports the status', async ({ page }) => {
    await start(page, duo);
    await folderCard(page, folderName(duo)).click();
    await ask(page, card(page, 'Second'));
    await hold(page, 'remove_sync_publication');
    await confirmAction(page);
    await expect.poll(() => pending(page, 'remove_sync_publication')).toBe(1);
    await page.evaluate(() => window.__mock.reject('remove_sync_publication'));
    await expect(card(page, 'Second')).toBeFocused();
    await expect(status(page)).toHaveCount(1);
    await expect(status(page)).toHaveAttribute('role', 'status');
  });

  const loose = [row(1, 'Alpha', 'Test Author', '2001'), row(2, 'Bravo', 'Test Author', '2002')];

  for (const [target, books, lastRead] of [['Continue reading', loose, 2], ['View', loose, null], ['Import EPUB', loose.slice(0, 1), null]] as const) {
    test(`a removed grid card hands the focus to ${target}`, async ({ page }) => {
      if (lastRead) await page.addInitScript(id => localStorage.setItem('minima.last-read.v1', JSON.stringify({ id, chapter: '' })), ids(lastRead));
      await start(page, books);
      await ask(page, gridCard(page, 'Alpha'));
      await confirmAction(page);
      await expect(gridCard(page, 'Alpha')).toHaveCount(0);
      const expected = { 'Continue reading': continueButton, View: viewButton, 'Import EPUB': importButton }[target](page);
      await expect(expected).toBeFocused();
    });
  }

  const readable = { ...duo[0], id: FINGERPRINT };
  const elsewhere = row(9, 'Zadig', 'Voltaire', '1747');

  /**
   * Opens the first book of the folder, lets another change reach the shelf while the reader is
   * open, then closes the reader. A failed fill is what re-lists the store here.
   */
  async function readAndReturn(page: Page, books: Book[], dropped: string[]) {
    await installNativeMock(page, { books, held: ['backfill_catalog_metadata'], backfill: ['fail'] });
    await page.goto('/');
    await expect.poll(() => pending(page, 'backfill_catalog_metadata')).toBe(1);
    await folderCard(page, folderName(duo)).click();
    await card(page, 'First').click();
    await expect(page.getByRole('region', { name: 'Reader' })).toBeVisible();
    await expect.poll(() => count(page, 'write_leased_reading_state')).toBeGreaterThan(0);
    for (const id of dropped) await page.evaluate(value => window.__mock.drop(value), id);
    const lists = await count(page, 'list_library');
    await unhold(page, 'backfill_catalog_metadata');
    await release(page, 'backfill_catalog_metadata');
    await expect.poll(() => count(page, 'list_library')).toBeGreaterThan(lists);
    // With nothing left to list, the shelf is not drawn.
    await closeReader(page, dropped.length < books.length);
  }

  test('closing a book opened from a folder focuses the folder card', async ({ page }) => {
    await readAndReturn(page, [readable, duo[1], elsewhere], []);
    await expect(folderCard(page, folderName(duo))).toBeFocused();
  });

  test('closing the reader after its folder dissolved focuses the book card', async ({ page }) => {
    await readAndReturn(page, [readable, duo[1], elsewhere], [duo[1].id]);
    await expect(gridCard(page, 'First')).toBeFocused();
  });

  test('closing the reader after its book left focuses View', async ({ page }) => {
    await readAndReturn(page, [readable, duo[1], elsewhere], [readable.id, duo[1].id]);
    await expect(viewButton(page)).toBeFocused();
  });

  test('closing the reader on an emptied library focuses Import EPUB', async ({ page }) => {
    await readAndReturn(page, [readable, duo[1]], [readable.id, duo[1].id]);
    await expect(importButton(page)).toBeFocused();
  });

  /** A shelf with its metadata fill held, so a publish can be made under an open layer. */
  async function held(page: Page, books: Book[], options: MockOptions = {}) {
    await installNativeMock(page, { ...options, books, held: ['backfill_catalog_metadata'] });
    await page.goto('/');
    await expect.poll(() => pending(page, 'backfill_catalog_metadata')).toBe(1);
  }
  const filled = (index: number, fill: Partial<Book> = {}) => trio.map((book, at) => at === index ? { ...book, unfilled: true, fill } : book);

  test('a publish under the View sheet leaves the focus in the sheet', async ({ page }) => {
    await held(page, filled(0));
    await viewButton(page).click();
    const close = page.getByRole('dialog').getByRole('button', { name: 'Close', exact: true });
    await close.focus();
    await release(page, 'backfill_catalog_metadata');
    await expect.poll(() => count(page, 'list_library')).toBe(2);
    await expect(close).toBeFocused();
  });

  for (const [change, fill] of [['retitled', {}], ['moved', { seriesIndex: 9 }]] as const) {
    test(`a publish that ${change} the focused folder card keeps its focus and the scroll`, async ({ page }) => {
      await page.setViewportSize({ width: 390, height: 420 });
      await held(page, filled(0, fill));
      await folderCard(page, folderName(trio)).click();
      await card(page, 'First').focus();
      const scrolled = () => folder(page).evaluate(dialog => [dialog, ...dialog.querySelectorAll('*')].map(element => element.scrollTop));
      const before = await scrolled();
      await release(page, 'backfill_catalog_metadata');
      await expect(card(page, 'First \\(filled\\)')).toBeFocused();
      if (change === 'retitled') expect(await scrolled()).toEqual(before);
    });
  }

  test('a publish that takes the focused card out of the folder focuses Back', async ({ page }) => {
    await held(page, filled(0, { series: 'Elsewhere' }));
    await folderCard(page, folderName(trio)).click();
    await card(page, 'First').focus();
    await release(page, 'backfill_catalog_metadata');
    await expect(folder(page).locator('.book')).toHaveCount(2);
    await expect(folder(page).getByRole('button', { name: 'Back', exact: true })).toBeFocused();
  });

  test('a sheet is cleared when its book leaves and the focus moves to View', async ({ page }) => {
    await start(page, loose, { held: ['backfill_catalog_metadata'], backfill: ['fail'] });
    await expect.poll(() => pending(page, 'backfill_catalog_metadata')).toBe(1);
    await gridCard(page, 'Alpha').click({ button: 'right' });
    await expect(actionsSheet(page)).toBeVisible();
    await page.evaluate(id => window.__mock.drop(id), loose[0].id);
    await release(page, 'backfill_catalog_metadata');
    await expect(actionsSheet(page)).toHaveCount(0);
    await expect(viewButton(page)).toBeFocused();
    // The sheet that ended with its book leaves nothing behind that holds the next one back.
    await gridCard(page, 'Bravo').click({ button: 'right' });
    await expect(actionsSheet(page)).toHaveAccessibleName('Bravo');
  });
});

/**
 * Faults of one surface against bible §11 and §8.2, read from the computed style: undersized
 * targets, text under 4.5:1 and, in E-ink, any grey or colour and any transition or animation.
 */
async function audit(surface: Locator, eink: boolean): Promise<string[]> {
  return surface.evaluate((root, eink) => {
    const faults: string[] = [];
    const channels = (value: string) => value.match(/[\d.]+/g)!.map(Number);
    const opaque = (value: string) => (channels(value)[3] ?? 1) > 0;
    const luminance = (value: string) => {
      const [r, g, b] = channels(value).slice(0, 3).map(c => c / 255 <= 0.03928 ? c / 255 / 12.92 : ((c / 255 + 0.055) / 1.055) ** 2.4);
      return 0.2126 * r + 0.7152 * g + 0.0722 * b;
    };
    const backgroundOf = (element: Element | null): string => {
      if (!element) return 'rgb(255, 255, 255)';
      const color = getComputedStyle(element).backgroundColor;
      return opaque(color) ? color : backgroundOf(element.parentElement);
    };
    const elements = [root, ...root.querySelectorAll('*')] as HTMLElement[];
    let texts = 0;
    for (const element of elements) {
      const style = getComputedStyle(element);
      const box = element.getBoundingClientRect();
      // A focus-only control is drawn at no size until it has focus.
      if (!box.width || !box.height || element.closest('.visually-hidden, .reveal, svg')) continue;
      const name = element.tagName.toLowerCase() + '.' + element.getAttribute('class') + ' "' + element.textContent!.trim().slice(0, 30) + '"';
      // A radio keeps its native size; its label is the target.
      if (element.matches('button, label') && (box.width < 48 || box.height < 48)) faults.push('target ' + box.width + 'x' + box.height + ' ' + name);
      const text = [...element.childNodes].some(node => node.nodeType === 3 && node.textContent!.trim());
      if (text && !element.closest(':disabled')) {
        texts += 1;
        const [high, low] = [luminance(style.color), luminance(backgroundOf(element))].sort((a, b) => b - a);
        const ratio = (high + 0.05) / (low + 0.05);
        if (ratio < 4.5) faults.push('contrast ' + ratio.toFixed(2) + ' ' + name);
      }
      if (!eink) continue;
      // The colour of an element with no text of its own paints nothing (a rule keeps the user agent's grey), so only its fill and edges count.
      const colors = text ? [['text', style.color], ['background', style.backgroundColor]] : [['background', style.backgroundColor]];
      for (const side of ['Top', 'Right', 'Bottom', 'Left'] as const) {
        if (style[`border${side}Style`] !== 'none' && parseFloat(style[`border${side}Width`]) > 0) colors.push(['border', style[`border${side}Color`]]);
      }
      for (const [part, color] of colors) {
        if (opaque(color) && !['0,0,0', '255,255,255'].includes(channels(color).slice(0, 3).join())) faults.push(part + ' ' + color + ' ' + name);
      }
      if (style.boxShadow !== 'none' || style.opacity !== '1') faults.push('shadow or opacity ' + name);
      if (style.animationName !== 'none' || style.transitionDuration !== '0s') faults.push('motion ' + name);
    }
    if (!texts) faults.push('no text measured');
    return faults;
  }, eink);
}

/** The edge of an E-ink surface; Chromium rounds the computed 1.5 px down, so the token is read too. */
const edgeOf = (surface: Locator) => surface.evaluate(element => {
  const style = getComputedStyle(element);
  return [style.backgroundColor, style.borderTopStyle, style.borderTopColor, style.getPropertyValue('--page-edge')].join(' | ');
});
const EINK_EDGE = 'rgb(255, 255, 255) | solid | rgb(0, 0, 0) | 1.5px solid #000000';

const overflow = (page: Page) => page.evaluate(() => Array.from(
  document.querySelectorAll('html, .library, dialog[open], .sheet, .confirm-dialog'),
  element => element.scrollWidth > element.clientWidth ? element.tagName + '.' + element.className : null,
).filter(Boolean));

async function seedAppearance(page: Page, appearance: string) {
  await page.addInitScript(value => localStorage.setItem('minima.appearance.v1', value), JSON.stringify({ appearance, followSystem: false }));
}

test('the surface audit names an undersized, faint, grey and animated control', async ({ page }) => {
  await installNativeMock(page);
  await page.goto('/');
  await page.locator('.shelf-header').evaluate(header => header.insertAdjacentHTML('beforeend',
    '<button style="min-width:0;min-height:0;width:20px;height:20px;color:#ccc;background:#fff;transition:opacity 1s">x</button>'));
  const faults = await audit(page.locator('.shelf-header'), true);
  for (const kind of ['target', 'contrast', 'text', 'motion']) expect(faults.some(fault => fault.startsWith(kind + ' ')), kind).toBe(true);
});

for (const appearance of ['paper', 'night', 'eink']) {
  test.describe('accessibility in ' + appearance, () => {
    const eink = appearance === 'eink';
    test.beforeEach(({ page }) => seedAppearance(page, appearance));

    test('grid and View sheet have 48 px targets and readable text', async ({ page }) => {
      await installNativeMock(page, { books: [...SHELF, ...SERIES] });
      await page.goto('/');
      await expect(folderCard(page)).toBeVisible();
      await expect(page.locator('main')).toHaveAttribute('data-appearance', appearance);
      for (const part of ['.library > header', '.shelf-header', '.shelf']) {
        expect(await audit(page.locator(part), eink), part).toEqual([]);
      }
      if (eink) {
        for (const frame of await folderCard(page).locator('.folder-frame').all()) {
          await expect(frame).toHaveCSS('border-top-color', 'rgb(0, 0, 0)');
          await expect(frame).toHaveCSS('border-top-style', 'solid');
        }
      }
      await viewButton(page).click();
      expect(await audit(sheet(page), eink)).toEqual([]);
      if (eink) {
        expect(await edgeOf(sheet(page))).toBe(EINK_EDGE);
        const chosen = sheet(page).locator('label', { hasText: 'Ascending' });
        await expect(chosen).toHaveCSS('background-color', 'rgb(0, 0, 0)');
        await expect(chosen).toHaveCSS('color', 'rgb(255, 255, 255)');
      }
    });

    test('series folder has 48 px targets and readable text', async ({ page }) => {
      await openFolderScreen(page);
      expect(await audit(folder(page), eink)).toEqual([]);
      if (eink) expect(await edgeOf(folder(page))).toBe(EINK_EDGE);
    });

    test('book-actions sheet has 56 px rows and readable text', async ({ page }) => {
      await installNativeMock(page);
      await openLibrary(page);
      await cover(page, 0).click({ button: 'right' });
      await expect(actionsSheet(page)).toBeVisible();
      expect(await audit(actionsSheet(page), eink)).toEqual([]);
      for (const row of await actionRows(page).all()) expect((await row.boundingBox())!.height).toBeGreaterThanOrEqual(56);
      if (eink) expect(await edgeOf(actionsSheet(page))).toBe(EINK_EDGE);
    });

    test('the removal question has 48 px targets and readable text', async ({ page }) => {
      await installNativeMock(page);
      await openLibrary(page);
      await cover(page, 0).click({ button: 'right' });
      await sheetRow(page, BOOK_ACTIONS.remove).click();
      await expect(confirmDialog(page)).toBeVisible();
      expect(await audit(confirmDialog(page), eink)).toEqual([]);
      if (eink) expect(await edgeOf(confirmDialog(page))).toBe(EINK_EDGE);
    });
  });
}

test('folder cards, Back and the folder books are reached with Tab under their names', async ({ page }) => {
  await installNativeMock(page, { books: SERIES });
  await page.goto('/');
  const reach = async (target: Locator) => {
    for (let step = 0; step < 30; step += 1) {
      await page.keyboard.press('Tab');
      if (await target.evaluate(element => element === document.activeElement)) return;
    }
    throw new Error('Tab never reached ' + target);
  };
  await reach(viewButton(page));
  await reach(folderCard(page));
  await expect(folderCard(page)).toHaveCSS('outline-style', 'solid');
  await page.keyboard.press('Enter');
  await expect(folder(page)).toBeVisible();
  const back = folder(page).getByRole('button', { name: 'Back', exact: true });
  // Back holds the focus on opening, so leave it first and come round to it again.
  await reach(folder(page).locator('.book').last());
  await reach(back);
  await expect(back).toHaveCSS('outline-style', 'solid');
});

for (const width of [360, 390, 900]) {
  test(`at ${width} px the grid, View sheet and folder do not overflow horizontally`, async ({ page }) => {
    await page.setViewportSize({ width, height: 700 });
    const long = 'Unbroken'.repeat(12);
    const books = [...SERIES, row(9, long, long, '1900'), member(10, long, '1900', 8)];
    await installNativeMock(page, { books });
    await page.goto('/');
    await expect(folderCard(page, 'Little Women, 8 books')).toBeVisible();
    expect(await overflow(page)).toEqual([]);
    await viewButton(page).click();
    await expect(sheet(page)).toBeVisible();
    expect(await overflow(page)).toEqual([]);
    await page.keyboard.press('Escape');
    await folderCard(page, 'Little Women, 8 books').click();
    await expect(folder(page)).toBeVisible();
    expect(await overflow(page)).toEqual([]);
  });
}

test.describe('with an Italian device locale', () => {
  test.use({ locale: 'it-IT' });

  test('the grid, View sheet and folder speak Italian', async ({ page }) => {
    await installNativeMock(page, { books: [...SERIES, row(9, 'Nameless', '', null)] });
    await page.goto('/');
    const library = page.getByRole('list', { name: 'Libreria' });
    const seriesCard = library.getByRole('button', { name: 'Little Women, 7 libri', exact: true });
    const series = page.getByRole('dialog', { name: 'Little Women' });
    expect(await page.evaluate(() => navigator.language)).toBe('it-IT');
    await expect(page.getByText('Libreria · 9 libri', { exact: true })).toBeVisible();
    await expect(library.getByRole('heading', { name: 'Autore sconosciuto', exact: true })).toBeVisible();
    await expect(seriesCard).toContainText('7 libri');
    await page.getByRole('button', { name: 'Vista', exact: true }).click();
    const view = page.getByRole('dialog', { name: 'Vista' });
    await expect(view.locator('h2, legend, label')).toHaveText(
      ['Vista', 'Raggruppa per', 'Autore', 'Anno di pubblicazione', 'Titolo', 'Ordina per', 'Data di pubblicazione', 'Autore', 'Titolo', 'Ordine', 'Crescente', 'Decrescente']);
    await expect(view.getByRole('button', { name: 'Chiudi', exact: true })).toBeVisible();
    await view.getByRole('group', { name: 'Raggruppa per' }).getByText('Anno di pubblicazione', { exact: true }).click();
    await page.keyboard.press('Escape');
    await expect(library.getByRole('heading', { name: 'Anno sconosciuto', exact: true })).toBeVisible();
    await seriesCard.click();
    await expect(series.getByRole('button', { name: 'Indietro', exact: true })).toBeVisible();
    await expect(series.locator('.folder-subtitle')).toHaveText('Louisa May Alcott · 7 libri nella tua libreria');
    await expect(series.locator('.book', { hasText: 'Middle' })).toContainText('Libro 1,5 · 1868');
  });
});

test('markup in a title, author or series is shown as text and creates no element', async ({ page }) => {
  const markup = (mark: string) => mark + '<img src=x onerror="window.__injected=1">';
  const [title, author, series] = [markup('T'), markup('A'), markup('S')];
  await installNativeMock(page, { books: [
    row(1, title, author, '1900', { series, seriesIndex: 1 }),
    row(2, 'Second', author, '1901', { series, seriesIndex: 2 }),
    row(3, title, author, '1902'),
  ] });
  await page.goto('/');
  await expect(shelf(page).getByRole('heading', { name: author, exact: true })).toBeVisible();
  await expect(shelf(page).locator('.book strong').getByText(title, { exact: true })).toBeVisible();
  const card = folderCard(page, series + ', 2 books');
  await expect(card.locator('strong')).toHaveText(series);
  await card.click();
  const screen = page.getByRole('dialog', { name: series });
  await expect(screen.getByRole('heading', { level: 2 })).toHaveText(series);
  await expect(screen.locator('.folder-subtitle')).toHaveText(author + ' · 2 books in your library');
  await expect(screen.locator('.book strong').first()).toHaveText(title);
  await expect(page.locator('img[src="x"]')).toHaveCount(0);
  expect(await page.evaluate(() => (window as { __injected?: number }).__injected)).toBeUndefined();
});

test('grouping, sorting, folder use and the fill stay local and write nothing', async ({ page }) => {
  const foreign: string[] = [];
  page.on('request', request => {
    const url = new URL(request.url());
    if (!['data:', 'blob:'].includes(url.protocol) && url.origin !== 'http://127.0.0.1:4173') foreign.push(url.href);
  });
  await installNativeMock(page, { books: [...SERIES, row(9, 'Raw', 'Ann Young', null, { unfilled: true })] });
  await page.goto('/');
  await expect(title(page, 'Raw (filled)')).toBeVisible();
  for (const [group, name] of [['Group by', 'Publication year'], ['Group by', 'Title'], ['Sort by', 'Author'], ['Order', 'Descending'], ['Group by', 'Author']] as const) {
    await viewButton(page).click();
    await choose(page, group, name);
    await page.keyboard.press('Escape');
  }
  await folderCard(page).click();
  await folder(page).getByRole('button', { name: 'Back', exact: true }).click();
  await expect(folder(page)).toHaveCount(0);
  expect(foreign).toEqual([]);
  const sent = await page.evaluate(() => [...new Set(window.__mock.commands)].sort());
  // Reads and the backfill only: no mutating or provider command.
  const local = ['backfill_catalog_metadata', 'list_library', 'list_reading_marks', 'list_materialization_catalog', 'read_cover_thumbnail', 'read_sync_settings', 'read_sync_snapshot', 'set_status_bar_hidden', 'supports_obsidian_file_export', 'take_highlight_link'];
  expect(sent).toContain('backfill_catalog_metadata');
  expect(sent.filter(command => !local.includes(command))).toEqual([]);
});

/** Every command that would reach the provider. */
const PROVIDER_COMMANDS = ['acquire_sync_session', 'sync_provider_request', 'sync_provider_binary', 'download_remote_object', 'upload_cover_object', 'download_cover_object'];

const cloudValue = (title: string, extra: Record<string, unknown> = {}) =>
  ({ title, author: 'Test Author', filename: title + '.epub', published: '2003', ...extra });
const CLOUD: Cloud = {
  journal: [{ id: ids(40), value: cloudValue('Cloud Book'), fraction: 0.4 }, { id: ids(41), value: cloudValue('Done Book'), finished: true }],
};

const card = (page: Page, title: string) => shelf(page).locator('.book', { hasText: title });
const providerCalls = (page: Page) => page.evaluate(names => window.__mock.commands.filter(name => names.includes(name)), PROVIDER_COMMANDS);

async function openShelf(page: Page, cloud: Cloud = CLOUD, books: Book[] = BOOKS.slice(0, 2)) {
  await installNativeMock(page, { books, cloud });
  await page.goto('/');
  // Every card on this device, then the journal books that are not.
  if (books.length) await expect(shelf(page).locator('.book').first()).toBeVisible();
}

test.describe('one shelf', () => {
  test('local and journal books share one grid, and only books not on this device are marked', async ({ page }) => {
    await openShelf(page);
    await expect(shelf(page).locator('.book')).toHaveCount(4);
    await expect(page.locator('.shelf-heading')).toHaveText('Library · 4 books');
    for (const title of ['Cloud Book', 'Done Book']) {
      await expect(card(page, title)).toHaveAccessibleName(new RegExp(title + '.*not on this device$'));
      await expect(card(page, title).locator('.cloud-disc')).toHaveCount(1);
    }
    await expect(card(page, 'Alpha')).not.toHaveAccessibleName(/not on this device/);
    await expect(card(page, 'Alpha').locator('.cloud-disc')).toHaveCount(0);
    await expect(card(page, 'Cloud Book').locator('.typographic')).toBeVisible();
  });

  test('a card not on this device opens a sheet that says so, offers the mark and removal rows, and is never disabled', async ({ page }) => {
    await openShelf(page);
    await expect(shelf(page).locator('.book-actions')).toHaveCount(4);
    for (const [title, mark] of [['Cloud Book', BOOK_ACTIONS.finish], ['Done Book', BOOK_ACTIONS.unfinish]]) {
      await expect(card(page, title)).toBeEnabled();
      await card(page, title).click({ button: 'right' });
      await expect(actionsSheet(page)).toHaveAccessibleName(title);
      await expect(actionsSheet(page).locator('.sheet-subtitle')).toHaveText('Test Author · Not on this device');
      await expect(actionRows(page)).toHaveText([mark, BOOK_ACTIONS.remove]);
      await expect(sheetRow(page, BOOK_ACTIONS.evict)).toHaveCount(0);
      for (const row of await actionRows(page).all()) await expect(row).toBeEnabled();
      await page.keyboard.press('Escape');
      await expect(card(page, title)).toBeFocused();
    }
    // Asking for the actions needs no lease and no provider; only a tap would download.
    expect(await page.evaluate(() => window.__mock.commands)).not.toContain('acquire_book_lease');
    expect(await providerCalls(page)).toEqual([]);
  });

  test('a book not on this device shows its progress or finished mark beside the cloud', async ({ page }) => {
    await openShelf(page);
    await expect(card(page, 'Cloud Book').locator('.read-bar')).toHaveCount(1);
    await expect(card(page, 'Cloud Book')).toHaveAccessibleName(/40% read.*not on this device/);
    await expect(card(page, 'Done Book').locator('.read-disc')).toHaveCount(1);
    await expect(card(page, 'Done Book').locator('.cloud-disc')).toHaveCount(1);
  });

  test('a series of two local books and one cloud book is one folder without a disc', async ({ page }) => {
    const local = [member(1, 'First', '1868', 1), member(2, 'Second', '1869', 2)];
    const value = cloudValue('Third', { author: 'Louisa May Alcott', authors: [{ name: 'Louisa May Alcott', sort: 'Alcott, Louisa May' }], published: '1870', series: 'Little Women', seriesIndex: 3 });
    await openShelf(page, { journal: [{ id: ids(40), value }] }, local);
    await expect(folderCard(page, 'Little Women, 3 books')).toBeVisible();
    await expect(folderCard(page, 'Little Women, 3 books').locator('.cloud-disc')).toHaveCount(0);
    await folderCard(page, 'Little Women, 3 books').click();
    expect(await folderTitles(page)).toEqual(['First', 'Second', 'Third']);
    await expect(folder(page).locator('.cloud-disc')).toHaveCount(1);
  });

  test('one author is one group whether a book is here or in the cloud, even one no device described', async ({ page }) => {
    const local = [row(1, 'On Photography', 'Susan Sontag', '1977'), row(2, 'Supergods', 'Grant Morrison', '2011')];
    const plain = { ...cloudValue('Regarding the Pain of Others', { author: 'Susan Sontag' }), published: null };
    await openShelf(page, { journal: [{ id: ids(40), value: plain }] }, local);
    expect(await groups(page)).toEqual([
      ['Grant Morrison', ['Supergods']],
      ['Susan Sontag', ['On Photography', 'Regarding the Pain of Others']],
    ]);
  });

  test('every grouping, sorting and order applies to books in the cloud', async ({ page }) => {
    const cloudRow = (index: number, title: string, first: string, last: string, published: string) => ({ id: ids(index),
      value: cloudValue(title, { author: `${first} ${last}`, authors: [{ name: `${first} ${last}`, sort: `${last}, ${first}` }], titleSort: title, published }) });
    await openShelf(page, { journal: [
      cloudRow(40, 'Terror', 'Dan', 'Simmons', '2007'), cloudRow(41, 'Drood', 'Dan', 'Simmons', '2009'),
      cloudRow(42, 'Time War', 'Amal', 'El-Mohtar', '2007'),
    ] }, []);
    expect(await groups(page)).toEqual([['Amal El-Mohtar', ['Time War']], ['Dan Simmons', ['Terror', 'Drood']]]);
    await viewButton(page).click();
    await choose(page, 'Sort by', 'Title');
    expect(await groups(page)).toEqual([['Amal El-Mohtar', ['Time War']], ['Dan Simmons', ['Drood', 'Terror']]]);
    await choose(page, 'Group by', 'Publication year');
    expect(await groups(page)).toEqual([['2009', ['Drood']], ['2007', ['Terror', 'Time War']]]);
    await choose(page, 'Sort by', 'Author');
    expect(await groups(page)).toEqual([['2009', ['Drood']], ['2007', ['Time War', 'Terror']]]);
    await choose(page, 'Order', 'Descending');
    expect(await groups(page)).toEqual([['2009', ['Drood']], ['2007', ['Terror', 'Time War']]]);
  });

  test('a restart offline shows the same cards without a provider request; disconnecting keeps the journal books', async ({ page }) => {
    await openShelf(page);
    await expect(shelf(page).locator('.book')).toHaveCount(4);
    const before = await shelf(page).locator('.book strong').allTextContents();
    await page.reload();
    await page.context().setOffline(true);
    await expect(shelf(page).locator('.book strong')).toHaveText(before);
    expect(await providerCalls(page)).toEqual([]);
    await confirmDisconnect(page);
    await expect(card(page, 'Cloud Book')).toHaveCount(1);
    await expect(shelf(page).locator('.book')).toHaveCount(4);
    expect(await providerCalls(page)).toEqual([]);
  });

  for (const appearance of ['paper', 'night', 'eink']) {
    test(`in ${appearance} the cloud disc has a 3:1 edge and icon, inside a 48 px target`, async ({ page }) => {
      await seedAppearance(page, appearance);
      await openShelf(page);
      const ratios = await card(page, 'Cloud Book').locator('.cloud-disc').evaluate(disc => {
        const luminance = (color: string) => color.match(/[\d.]+/g)!.slice(0, 3).map(Number)
          .map(value => value / 255).map(c => c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4)
          .reduce((sum, c, at) => sum + c * [0.2126, 0.7152, 0.0722][at], 0);
        const ratio = (a: string, b: string) => {
          const [high, low] = [luminance(a), luminance(b)].sort((x, y) => y - x);
          return (high + 0.05) / (low + 0.05);
        };
        const style = getComputedStyle(disc);
        const sheet = getComputedStyle(disc.closest('main')!).backgroundColor;
        const icon = disc.querySelector('svg')!;
        return {
          width: disc.getBoundingClientRect().width,
          icon: icon.getBoundingClientRect().width,
          edgeOnDisc: ratio(style.borderTopColor, style.backgroundColor),
          edgeOnSheet: ratio(style.borderTopColor, sheet),
          iconOnDisc: ratio(getComputedStyle(icon).color, style.backgroundColor),
        };
      });
      expect(ratios.width).toBe(28);
      expect(ratios.icon).toBe(16);
      for (const value of [ratios.edgeOnDisc, ratios.edgeOnSheet, ratios.iconOnDisc]) expect(value).toBeGreaterThanOrEqual(3);
      const box = (await card(page, 'Cloud Book').boundingBox())!;
      expect(Math.min(box.width, box.height)).toBeGreaterThanOrEqual(48);
    });
  }
});

const REMOTE_CLOUD: Cloud = {
  journal: [
    { id: FINGERPRINT, value: cloudValue('Remote Book', { filename: 'remote.epub' }) },
    { id: ids(40), value: cloudValue('Cloud Book') },
  ],
};
const toast = (page: Page, text: string) => page.getByRole('status').filter({ hasText: text });
const invoked = (page: Page, name: string) => page.evaluate(name => window.__mock.commands.filter(command => command === name).length, name);
const progress = (page: Page, received: number, total: number | null) =>
  page.evaluate(([received, total]) => window.__mock.progress(received!, total), [received, total] as const);

/** Opens the shelf with the object download held and taps the book that will succeed. */
async function startDownload(page: Page, cloud: Cloud = REMOTE_CLOUD) {
  await openShelf(page, cloud);
  await hold(page, 'download_remote_object');
  await card(page, 'Remote Book').click();
  await expect.poll(() => invoked(page, 'download_remote_object')).toBe(1);
}

test.describe('tap to download', () => {
  test('the ring follows the bytes received and the name says the percentage', async ({ page }) => {
    await startDownload(page);
    const book = card(page, 'Remote Book');
    await expect(book).toHaveAccessibleName(/downloading$/);
    await expect(book.locator('.ring-track')).toHaveCount(1);
    await expect(book.locator('.ring-fill')).toHaveCount(0);
    await progress(page, 40, 100);
    await expect(book).toHaveAccessibleName(/downloading, 40%$/);
    await expect(book.locator('.ring-fill')).toHaveAttribute('stroke-dasharray', '40 100');
    await expect(book.locator('.ring-fill')).toHaveCSS('stroke-width', '2px');
    await expect(book.locator('.ring-fill')).toBeVisible();
    await expect(book.locator('.download-percent')).toBeHidden();
    await expect(book.locator('.cloud-disc svg')).toBeVisible();
  });

  test('with no known total there is only the track', async ({ page }) => {
    await startDownload(page);
    await progress(page, 4000, null);
    await expect(card(page, 'Remote Book')).toHaveAccessibleName(/downloading$/);
    await expect(card(page, 'Remote Book').locator('.ring-fill')).toHaveCount(0);
  });

  test('in E-ink the disc becomes a percentage and nothing moves', async ({ page }) => {
    await seedAppearance(page, 'eink');
    await startDownload(page);
    const book = card(page, 'Remote Book');
    const pill = book.locator('.cloud-disc');
    await expect(pill).toHaveText('…');
    await progress(page, 40, 100);
    await expect(book.locator('.download-percent')).toHaveText('40%');
    await expect(book.locator('.download-percent')).toBeVisible();
    await expect(book.locator('.download-ring')).toBeHidden();
    await expect(pill.locator('svg')).toBeHidden();
    await expect(pill).toHaveCSS('height', '28px');
    await expect(pill).toHaveCSS('font-weight', '600');
    await expect(pill).toHaveCSS('background-color', 'rgb(255, 255, 255)');
    await progress(page, 100, 100);
    expect((await pill.boundingBox())!.width).toBeGreaterThanOrEqual(28);
    await expect(book.locator('.download-percent')).toHaveText('100%');
    expect(await page.evaluate(() => document.getAnimations().length)).toBe(0);
  });

  test('under reduced motion the ring changes value only', async ({ page }) => {
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await startDownload(page);
    await progress(page, 40, 100);
    const fill = card(page, 'Remote Book').locator('.ring-fill');
    await expect(fill).toHaveCSS('transition-duration', '0s');
    await expect(fill).toHaveCSS('animation-name', 'none');
    expect(await page.evaluate(() => document.getAnimations().length)).toBe(0);
  });

  test('activating again by keyboard cancels at once, and the next download can start', async ({ page }) => {
    await startDownload(page);
    await progress(page, 40, 100);
    const book = card(page, 'Remote Book');
    await book.focus();
    await page.keyboard.press('Enter');
    await expect(toast(page, 'Download cancelled')).toBeVisible({ timeout: 200 });
    await expect(book).toHaveAccessibleName(/not on this device$/, { timeout: 200 });
    await expect(book.locator('.download-ring')).toHaveCount(0, { timeout: 200 });
    await expect(book).toBeFocused();
    expect(await invoked(page, 'cancel_remote_download')).toBe(1);
    await expect.poll(() => invoked(page, 'finish_sync_run')).toBe(1);
    expect(await invoked(page, 'install_sync_content')).toBe(0);
    await page.keyboard.press('Enter');
    await expect.poll(() => invoked(page, 'download_remote_object')).toBe(2);
  });

  test('a finished download opens the book', async ({ page }) => {
    await startDownload(page);
    await page.evaluate(() => window.__mock.release('download_remote_object'));
    await expect(page.getByRole('region', { name: 'Reader' })).toBeVisible();
    expect(await invoked(page, 'finish_sync_run')).toBe(1);
  });

  test('with a dialog open the download installs without opening and focus stays', async ({ page }) => {
    await startDownload(page);
    await page.getByRole('button', { name: 'View', exact: true }).click();
    const sheet = page.getByRole('dialog');
    await expect(sheet).toBeVisible();
    await page.keyboard.press('Tab');
    const focused = await page.evaluate(() => document.activeElement!.outerHTML);
    await page.evaluate(() => window.__mock.release('download_remote_object'));
    await expect.poll(() => invoked(page, 'finish_sync_run')).toBe(1);
    await expect(card(page, 'Remote Book').locator('.cloud-disc')).toHaveCount(0);
    await expect(sheet).toBeVisible();
    expect(await page.evaluate(() => document.activeElement!.outerHTML)).toBe(focused);
    await expect(page.getByRole('region', { name: 'Reader' })).toHaveCount(0);
  });

  test('a failed download marks the card and the next tap retries', async ({ page }) => {
    await openShelf(page, REMOTE_CLOUD);
    const book = card(page, 'Cloud Book');
    await book.click();
    await expect(book).toHaveAccessibleName(/download failed$/);
    await expect(book.locator('.download-failed')).toHaveText('!');
    await expect(book.locator('.download-failed')).toHaveCSS('font-weight', '600');
    await expect(book.locator('.cloud-disc svg')).toHaveCount(0);
    await book.click();
    await expect.poll(() => invoked(page, 'download_remote_object')).toBe(2);
    await expect(book).toHaveAccessibleName(/download failed$/);
  });

  for (const state of ['offline', 'synchronization off'] as const) {
    test(`with ${state} a tap explains and reaches no provider`, async ({ page }) => {
      await openShelf(page, { ...REMOTE_CLOUD, inactive: state !== 'offline' });
      if (state === 'offline') await page.context().setOffline(true);
      const book = card(page, 'Cloud Book');
      await book.focus();
      await page.keyboard.press('Enter');
      await expect(toast(page, 'This book isn’t on this device yet. Connect to download it.')).toBeVisible();
      await expect(book).toHaveAccessibleName(/not on this device$/);
      await expect(book).toBeFocused();
      expect(await providerCalls(page)).toEqual([]);
    });
  }

  test('a second card says another is downloading and requests nothing', async ({ page }) => {
    await startDownload(page);
    await card(page, 'Cloud Book').click();
    await expect(toast(page, 'Another book is downloading. Try again when it finishes.')).toBeVisible();
    await expect(card(page, 'Remote Book')).toHaveAccessibleName(/downloading$/);
    await expect(card(page, 'Cloud Book')).toHaveAccessibleName(/not on this device$/);
    expect(await invoked(page, 'download_remote_object')).toBe(1);
    expect(await invoked(page, 'acquire_sync_session')).toBe(1);
  });

  test('a change of settings cancels the download', async ({ page }) => {
    await startDownload(page);
    await confirmDisconnect(page);
    await expect.poll(() => invoked(page, 'cancel_remote_download')).toBe(1);
    await expect.poll(() => invoked(page, 'disconnect_sync_provider')).toBe(1);
    await expect(card(page, 'Remote Book')).toHaveAccessibleName(/not on this device$/);
  });
});

test.describe('toast states against the bible', () => {
  test('in E-ink the toast edge takes the 1.5 px width of the appearance, in black', async ({ page }) => {
    await seedAppearance(page, 'eink');
    await startDownload(page);
    await card(page, 'Remote Book').click();
    const sentence = toast(page, 'Download cancelled');
    await expect(sentence).toHaveCSS('border-top-color', 'rgb(0, 0, 0)');
    expect(await sentence.evaluate(element => getComputedStyle(element).getPropertyValue('--page-rule-width'))).toBe('1.5px');
    // Chromium rounds a computed 1.5 px down, so a wider value shows that the edge follows the token.
    await sentence.evaluate(element => (element as HTMLElement).style.setProperty('--page-rule-width', '3px'));
    await expect(sentence).toHaveCSS('border-top-width', '3px');
  });
});

test.describe('cloud card covers', () => {
  for (const appearance of ['paper', 'eink']) {
    test(`in ${appearance} a run brings the cover of a book not on this device`, async ({ page }) => {
      await seedAppearance(page, appearance);
      // An empty device: the run has no local publication to upload first.
      await openShelf(page, { ...CLOUD, covers: true }, []);
      await expect(card(page, 'Cloud Book').locator('.typographic')).toBeVisible();
      expect(await invoked(page, 'download_cover_object')).toBe(0);

      await syncNow(page).click();

      for (const title of ['Cloud Book', 'Done Book']) {
        const image = card(page, title).locator('img');
        await expect(image).toBeVisible();
        await expect.poll(() => image.evaluate((img: HTMLImageElement) => img.complete && img.naturalWidth)).toBe(2);
        await expect(card(page, title).locator('.typographic')).toHaveCount(0);
        // The card is still a cloud card: the cover changes nothing else.
        await expect(card(page, title).locator('.cloud-disc')).toHaveCount(1);
      }
      // Once per book not held. The mock's reconciled run brings the one remote book, which is then held.
      expect(await invoked(page, 'download_cover_object')).toBe(2);
      expect(await invoked(page, 'upload_cover_object')).toBe(1);
    });
  }

  test('a run whose provider has no cover keeps the typographic cover', async ({ page }) => {
    await openShelf(page, CLOUD, []);
    await syncNow(page).click();
    await expect.poll(() => invoked(page, 'download_cover_object')).toBe(2);
    await expect(card(page, 'Cloud Book').locator('.typographic')).toBeVisible();
    await expect(card(page, 'Cloud Book').locator('img')).toHaveCount(0);
  });
});
