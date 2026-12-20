/* SPDX-License-Identifier: MPL-2.0 */
import { test, expect, type Page, type Frame } from '@playwright/test';
import { createHash } from 'node:crypto';
import { zipSync, strToU8 } from 'fflate';

/** The full synchronization status sits behind the header's sync icon (bible §6.6): open it once. */
async function openSyncPanel(page: Page) {
  const trigger = page.getByRole('button', { name: 'Synchronization', exact: true });
  if ((await trigger.getAttribute('aria-expanded')) !== 'true') await trigger.click();
  await expect(page.locator('section[aria-label="Synchronization settings"]')).toBeVisible();
}


/** The publication the reader opens after a synchronization. */
const fixture = () =>
  Buffer.from(
    zipSync({
      mimetype: [strToU8('application/epub+zip'), { level: 0 }],
      'META-INF/container.xml': strToU8(
        '<container xmlns="urn:oasis:names:tc:opendocument:xmlns:container" version="1.0"><rootfiles><rootfile full-path="book.opf" media-type="application/oebps-package+xml"/></rootfiles></container>',
      ),
      'book.opf': strToU8(
        '<package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="id"><metadata xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:identifier id="id">urn:uuid:minima-fixture</dc:identifier><dc:title>Minima Fixture</dc:title><dc:language>en</dc:language><dc:creator>Test Author</dc:creator><meta property="dcterms:modified">2026-01-01T00:00:00Z</meta></metadata><manifest><item id="nav" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav"/><item id="one" href="one.xhtml" media-type="application/xhtml+xml"/><item id="two" href="two.xhtml" media-type="application/xhtml+xml"/></manifest><spine><itemref idref="one"/><itemref idref="two"/></spine></package>',
      ),
      'nav.xhtml': strToU8(
        '<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops"><head><title>Contents</title></head><body><nav epub:type="toc"><ol><li><a href="one.xhtml">Chapter 1</a></li><li><a href="two.xhtml">Chapter 2</a></li></ol></nav></body></html>',
      ),
      'one.xhtml': strToU8(
        '<html xmlns="http://www.w3.org/1999/xhtml"><head><title>One</title></head><body><h1>Chapter 1</h1><p>Reading is the quiet beginning.</p></body></html>',
      ),
      'two.xhtml': strToU8(
        '<html xmlns="http://www.w3.org/1999/xhtml"><head><title>Two</title></head><body><h1>Chapter 2</h1><p>Another quiet page.</p></body></html>',
      ),
    }),
  );

const FIXTURE = fixture();
const DESTINATION = 'https://dav.example.test/books';
const METADATA = { title: 'Minima Fixture', author: 'Test Author', filename: 'fixture.epub' };
const BOOK = { id: createHash('sha256').update(FIXTURE).digest('hex'), ...METADATA };
const OTHER = { id: 'f'.repeat(64), title: 'Second Book', author: 'Test Author', filename: 'second.epub' };
const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;

const highlight = (n: number) => ({
  id: uuid(100 + n),
  cfi: 'epubcfi(/6/2!/4/4,/1:0,/1:7)',
  section: 0,
  chapter: 'Chapter 1',
  offset: 0,
  text: 'Remote highlight ' + n,
  note: 'Written on another device.',
  createdAt: '2026-01-01T00:00:00Z',
});

type MockOptions = {
  books: { id: string; title: string; author: string; filename: string }[];
  /** The provider journal read is held until the test releases it. */
  gateProvider?: boolean;
  /** The first publication commit is held until the test releases it. */
  gateApply?: boolean;
};

/**
 * Strict native mock: a command outside this list fails the test. The provider
 * journal holds one remote highlight per book that this device has not observed.
 */
async function installNativeMock(page: Page, options: MockOptions) {
  const local = options.books.map((book, index) => ({
    id: uuid(index + 1), parents: [], kind: 'book', bookId: book.id,
    value: { title: book.title, author: book.author, filename: book.filename },
  }));
  const remote = options.books.map((book, index) => ({
    id: uuid(50 + index), parents: [], kind: 'highlight', bookId: book.id,
    highlightId: highlight(index).id, value: highlight(index),
  }));
  await page.addInitScript(
    ({ options, local, remote, destination, fixtureBase64 }) => {
      const commands: string[] = [];
      let revision = 1;
      let documentText = JSON.stringify({
        version: 1,
        deviceId: '00000000-0000-4000-8000-0000000000d1',
        observed: Object.fromEntries(local.map(op => [op.bookId + '/book', op.id])),
        journal: { version: 1, operations: local },
      });
      const states = new Map<string, unknown>(options.books.map(book =>
        [book.id, { id: book.id, cfi: null, highlights: [], wordsPerMinute: 225 }]));
      const leases = new Map<string, string>();
      let releaseProvider: () => void = () => {};
      const providerHeld = new Promise<void>(resolve => { releaseProvider = resolve; });
      let releaseApply: () => void = () => {};
      const applyHeld = new Promise<void>(resolve => { releaseApply = resolve; });
      let applies = 0;

      const invoke = async (command: string, args: Record<string, unknown> = {}) => {
        commands.push(command);
        const input = args.input as Record<string, any>;
        switch (command) {
          case 'list_reading_marks': return { items: [] };
          case 'list_library':
            return options.books;
          case 'supports_obsidian_file_export':
            return false;
          case 'read_sync_settings':
            return {
              secureStorage: 'available',
              provider: {
                kind: 'webdav', destination, verification: 'verified', active: true,
                appKey: null, webdavAuthMode: 'basic', credentialPresent: true,
              },
              consent: {
                destination, disclosureVersion: 3,
                categories: ['library-metadata', 'highlights-and-notes', 'per-device-progress', 'referenced-epub-files', 'remote-library-discovery'],
              },
              lastSuccess: null,
              admissionWatermark: '0',
            };
          case 'acquire_sync_session':
            return {
              requestId: input.requestId,
              runId: 'run-1',
              provider: { kind: 'webdav', session: 1, destination },
              scope: { configurationId: 'configuration-1', kind: 'webdav', destination },
              lastSuccess: null,
            };
          case 'cancel_sync_run':
            return { cancelRequested: true };
          case 'finish_sync_run':
            return input.terminal === 'reconciled'
              ? {
                  terminal: 'reconciled',
                  lastSuccess: {
                    scope: { configurationId: 'configuration-1', kind: 'webdav', destination },
                    completedAt: '2026-01-02T03:04:05Z',
                  },
                }
              : { terminal: input.terminal };
          case 'sync_provider_request':
            if ((args.request as { method: string }).method !== 'GET') {
              throw new Error('The remote journal already holds every local operation');
            }
            if (options.gateProvider) await providerHeld;
            return {
              status: 200,
              headers: { etag: '"1"' },
              body: JSON.stringify({ version: 1, operations: [...local, ...remote] }),
            };
          case 'read_sync_snapshot':
            return { revision, document: documentText, pending: null };
          case 'commit_sync_snapshot':
            if (args.revision !== revision) return false;
            documentText = String(args.document);
            revision += 1;
            return true;
          case 'list_materialization_catalog':
            return {
              revision,
              pendingCapture: false,
              items: options.books.map(({ id, title, author, filename }) => ({
                metadata: { id, title, author, filename },
                content: { kind: 'present', generation: 1, byteLength: atob(fixtureBase64).length },
                removed: false,
                recoverability: { kind: 'missing' },
                origin: 'import',
              })),
            };
          case 'acquire_book_lease': {
            if (leases.has(input.bookId)) return { kind: 'deferred', reason: 'reader-busy' };
            const leaseId = crypto.randomUUID();
            leases.set(input.bookId, leaseId);
            return { kind: 'acquired', leaseId };
          }
          case 'release_book_lease':
            leases.delete(input.bookId);
            return { released: true };
          case 'read_reading_state_v2':
            return states.get(input.bookId) ?? null;
          case 'write_leased_reading_state':
            states.set(input.state.id, input.state);
            return { saved: true };
          case 'read_publication_v2':
            return Uint8Array.from(atob(fixtureBase64), char => char.charCodeAt(0)).buffer;
          case 'apply_sync_publication': {
            if (input.leaseId !== leases.get(input.bookId) || input.revision !== revision) {
              throw new Error('Unguarded publication commit');
            }
            applies += 1;
            if (options.gateApply && applies === 1) await applyHeld;
            const document = JSON.parse(documentText);
            for (const head of input.highlightHeads) {
              document.observed[input.bookId + '/highlight/' + head.highlightId] = head.operationId;
            }
            documentText = JSON.stringify(document);
            states.set(input.bookId, input.nextState);
            revision += 1;
            const outcome = { kind: 'applied', revision };
            return {
              bookId: input.bookId,
              outcome,
              entities: input.highlightHeads.map((head: { highlightId: string }) =>
                ({ entityKey: input.bookId + '/highlight/' + head.highlightId, outcome })),
            };
          }
          case 'import_local_publication': {
            const { book } = args as unknown as { book: { id: string; filename: string } };
            const seen = ((window as unknown as { __importedIds?: Set<string> }).__importedIds ??= new Set<string>());
            if (book.filename === 'refused.epub') throw { code: 'malformed' };
            if (seen.has(book.id)) return { status: 'duplicate' };
            seen.add(book.id);
            return { status: 'imported' };
          }
          // The catalog metadata backfill has nothing to do in these fixtures.
          case 'backfill_catalog_metadata':
            return { updated: 0, remaining: 0, failed: 0 };
          // Device-local settings: typed rows, a closed key allowlist and string values only.
          case 'settings_load': {
            const rows = (window as unknown as { __settingsRows?: Map<string, string> }).__settingsRows;
            return [...(rows ?? new Map<string, string>()).entries()].map(([key, value]) => ({ key, value }));
          }
          case 'settings_save':
          case 'settings_reset': {
            const { key, value } = args as unknown as { key: string; value?: unknown };
            const allowed = ['obsidian.notesFolder', 'obsidian.coversFolder', 'obsidian.noteTitleTemplate', 'obsidian.noteTemplate', 'map.canvasFolder', 'map.coversFolder', 'map.canvasTitleTemplate', 'quote.folder', 'quote.titleTemplate', 'quote.template'];
            if (!allowed.includes(key) || (command === 'settings_save' && typeof value !== 'string')) throw { code: 'invalid-request' };
            const rows = ((window as unknown as { __settingsRows?: Map<string, string> }).__settingsRows ??= new Map<string, string>());
            if (command === 'settings_save') rows.set(key, value as string); else rows.delete(key);
            return null;
          }
          // Note commands reject with a typed `{ code }`, never a legacy free-text string.
          case 'choose_obsidian_note': {
            const { filename } = args as unknown as { filename: string };
            if (filename === 'cancelled.md') return null;
            if (filename === 'denied.md') throw { code: 'denied' };
            return { token: 'token', content: null, filename };
          }
          case 'write_obsidian_note':
            if ((args as unknown as { token: string }).token === 'expired') throw { code: 'expired' };
            return null;
          // Remote library (LIB-008, LIB-009): inert answers; nothing calls these commands yet.
          case 'discover_remote_files':
            return { status: 'complete', added: 0, changed: 0, removed: 0, pendingExtraction: 0 };
          case 'list_remote_files':
            return [];
          case 'read_remote_range':
            return { status: 'whole-body' };
          case 'download_remote_file':
            throw { code: 'remote-file-gone', message: 'The remote file is gone.' };
          case 'link_remote_file':
            return { status: 'no-catalog-book' };
          case 'record_remote_metadata':
            return null;
          // Shelf, object transfer and cancel commands: empty or not-current answers.
          case 'list_remote_shelf':
            return { scope: 'not-current', rows: [], unread: 0, listingComplete: false };
          case 'read_remote_thumbnail':
          case 'record_remote_object':
            return null;
          case 'match_listed_sources':
            return (args as unknown as { books: { bookId: string }[] }).books.map(({ bookId }) =>
              ({ bookId, presence: 'unknown', rows: [], objectConfirmed: false }));
          case 'download_remote_object':
            throw { code: 'remote-file-gone', message: 'The remote file is gone.' };
          case 'cancel_remote_download':
          case 'cancel_remote_discovery':
            return { status: 'not-running' };
          default:
            throw new Error('Unexpected native command: ' + command);
        }
      };

      Object.assign(window, {
        isTauri: true,
        __TAURI_INTERNALS__: { invoke, transformCallback: () => 0 },
        __commands: commands,
        __releaseProvider: () => releaseProvider(),
        __releaseApply: () => releaseApply(),
      });
    },
    { options, local, remote, destination: DESTINATION, fixtureBase64: FIXTURE.toString('base64') },
  );
}

async function commandCount(page: Page, command: string): Promise<number> {
  return page.evaluate(name =>
    (window as unknown as { __commands: string[] }).__commands.filter(value => value === name).length, command);
}

const release = (page: Page, name: '__releaseProvider' | '__releaseApply') =>
  page.evaluate(key => (window as unknown as Record<string, () => void>)[key](), name);

const publicationRow = (page: Page, status: string) =>
  page.locator(`[data-sync-materialization-row="publication"][data-sync-materialization-status="${status}"]`);

async function openHighlights(page: Page): Promise<void> {
  let frame: Frame | undefined;
  await expect.poll(async () => {
    for (const candidate of page.frames()) {
      if (candidate === page.mainFrame()) continue;
      try {
        if (await candidate.getByText('Reading is the quiet beginning.').isVisible()) frame = candidate;
      } catch {
        /* a paginator frame may have been replaced */
      }
    }
    return frame !== undefined;
  }, { timeout: 15000 }).toBe(true);
  await page.getByRole('button', { name: 'Reading controls', exact: true }).press('Enter');
  await page.getByRole('button', { name: 'Highlights', exact: true }).click();
}

const synchronize = (page: Page) => page.getByRole('button', { name: 'Synchronize now', exact: true });
const bookEntry = (page: Page) => page.getByRole('button', { name: /Minima Fixture/ });

test('a remote highlight appears in the reader only after a user-started synchronization', async ({ page }) => {
  await installNativeMock(page, { books: [BOOK] });
  await page.goto('/');
  await openSyncPanel(page);
  await expect(bookEntry(page)).toBeVisible();
  await expect(synchronize(page)).toBeEnabled();
  for (const command of ['acquire_sync_session', 'sync_provider_request', 'acquire_book_lease', 'apply_sync_publication']) {
    expect(await commandCount(page, command)).toBe(0);
  }

  await synchronize(page).click();

  await expect(publicationRow(page, 'applied')).toHaveCount(1);
  await expect(page.locator('[data-sync-outcome="journal"]')).toHaveText('Synchronized (journal only)');
  await expect(page.locator('[data-sync-outcome="application"]')).toHaveText('Not applied');
  expect(await commandCount(page, 'apply_sync_publication')).toBe(1);
  // The stage reads no publication bytes.
  expect(await commandCount(page, 'read_publication_v2')).toBe(0);
  expect(await commandCount(page, 'read_publication')).toBe(0);

  await bookEntry(page).click();
  await openHighlights(page);
  await expect(page.getByRole('button', { name: 'Remote highlight 0' })).toBeVisible();
});

test('a publication open in the reader is reported deferred and left unchanged', async ({ page }) => {
  await installNativeMock(page, { books: [BOOK], gateProvider: true });
  await page.goto('/');
  await openSyncPanel(page);
  await synchronize(page).click();
  await bookEntry(page).click();
  await openHighlights(page);

  await release(page, '__releaseProvider');
  await expect.poll(() => commandCount(page, 'finish_sync_run')).toBe(1);
  await expect(page.getByText('No highlights yet.')).toBeVisible();
  // The map covers the top bar (bible §6.3): close it to reach Library.
  await page.getByRole('button', { name: 'Close', exact: true }).click();
  await page.getByRole('button', { name: 'Library', exact: true }).click();
  await openSyncPanel(page);

  await expect(publicationRow(page, 'deferred')).toHaveText('Close the reader and start a fresh action.');
  expect(await commandCount(page, 'apply_sync_publication')).toBe(0);
});

test('cancelling stops further publications and keeps the committed one', async ({ page }) => {
  await installNativeMock(page, { books: [BOOK, OTHER], gateApply: true });
  await page.goto('/');
  await openSyncPanel(page);
  await synchronize(page).click();
  await expect.poll(() => commandCount(page, 'apply_sync_publication')).toBe(1);

  await page.getByRole('button', { name: 'Cancel synchronization', exact: true }).click();
  await release(page, '__releaseApply');

  await expect(publicationRow(page, 'applied')).toHaveCount(1);
  await expect(publicationRow(page, 'refused')).toHaveText('Action cancelled. Nothing was committed.');
  await expect(page.locator('[data-sync-outcome="journal"]')).toHaveText('Synchronized (journal only)');
  expect(await commandCount(page, 'apply_sync_publication')).toBe(1);
  expect(await commandCount(page, 'cancel_sync_run')).toBe(0);
});

test('native mock answers local import and note file commands with typed shapes only', async ({ page }) => {
  await installNativeMock(page, { books: [BOOK] });
  await page.goto('/');
  const outcome = await page.evaluate(async () => {
    const { invoke } = (window as unknown as {
      __TAURI_INTERNALS__: { invoke: (command: string, args: Record<string, unknown>) => Promise<unknown> };
    }).__TAURI_INTERNALS__;
    const observe = async (command: string, args: Record<string, unknown>) => {
      try { return { resolved: await invoke(command, args) }; }
      catch (error) { return { rejected: error instanceof Error ? error.message : error }; }
    };
    const book = { id: 'b'.repeat(64), title: 'T', author: 'A', filename: 'b.epub' };
    return {
      imported: await observe('import_local_publication', { book, encoded: '' }),
      duplicate: await observe('import_local_publication', { book, encoded: '' }),
      refused: await observe('import_local_publication', { book: { ...book, id: 'c'.repeat(64), filename: 'refused.epub' }, encoded: '' }),
      chosen: await observe('choose_obsidian_note', { filename: 'note.md' }),
      cancelled: await observe('choose_obsidian_note', { filename: 'cancelled.md' }),
      denied: await observe('choose_obsidian_note', { filename: 'denied.md' }),
      written: await observe('write_obsidian_note', { token: 'token', content: 'x' }),
      expired: await observe('write_obsidian_note', { token: 'expired', content: 'x' }),
      settingsEmpty: await observe('settings_load', {}),
      settingsSaved: await observe('settings_save', { key: 'quote.folder', value: '"Quotes"' }),
      settingsBadKey: await observe('settings_save', { key: 'vault.path', value: '"x"' }),
      settingsBadValue: await observe('settings_save', { key: 'quote.folder', value: 7 }),
      settingsLoaded: await observe('settings_load', {}),
      settingsReset: await observe('settings_reset', { key: 'quote.folder' }),
      settingsAfterReset: await observe('settings_load', {}),
      unknown: await observe('no_such_native_command', {}),
    };
  });
  expect(outcome.imported).toEqual({ resolved: { status: 'imported' } });
  expect(outcome.duplicate).toEqual({ resolved: { status: 'duplicate' } });
  expect(outcome.refused).toEqual({ rejected: { code: 'malformed' } });
  expect(outcome.chosen).toEqual({ resolved: { token: 'token', content: null, filename: 'note.md' } });
  expect(outcome.cancelled).toEqual({ resolved: null });
  // The note commands reject with a typed code, never a legacy free-text string.
  expect(outcome.denied).toEqual({ rejected: { code: 'denied' } });
  expect(outcome.written).toEqual({ resolved: null });
  expect(outcome.expired).toEqual({ rejected: { code: 'expired' } });
  expect(outcome.settingsEmpty).toEqual({ resolved: [] });
  expect(outcome.settingsSaved).toEqual({ resolved: null });
  expect(outcome.settingsBadKey).toEqual({ rejected: { code: 'invalid-request' } });
  expect(outcome.settingsBadValue).toEqual({ rejected: { code: 'invalid-request' } });
  expect(outcome.settingsLoaded).toEqual({ resolved: [{ key: 'quote.folder', value: '"Quotes"' }] });
  expect(outcome.settingsReset).toEqual({ resolved: null });
  expect(outcome.settingsAfterReset).toEqual({ resolved: [] });
  expect(outcome.unknown).toEqual({ rejected: expect.stringContaining('no_such_native_command') });
});
