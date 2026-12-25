/* SPDX-License-Identifier: MPL-2.0 */
import { test, expect, type Page, type Frame } from '@playwright/test';
import {
  bookActionsSheet, closeSyncPanel, confirmButton, confirmDialog, confirmDisconnect, openBookActions, openRemovedBooks, openSyncPanel,
  removedBookRows, settingsPage, sheetRow, syncDetails,
} from './support/sync-ui';
import { BOOK_ACTIONS, LIBRARY, SETTINGS } from './support/names';
import { createHash } from 'node:crypto';
import { zipSync, strToU8 } from 'fflate';


/**
 * A minimal publication used by the reader branch. The bytes are built once so the
 * fingerprint stays the identity the native store would compute for them.
 */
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
const FINGERPRINT = createHash('sha256').update(FIXTURE).digest('hex');
const METADATA = { title: 'Minima Fixture', author: 'Test Author', filename: 'fixture.epub' };
const OPERATION = '00000000-0000-4000-8000-000000000001';
const COMPETING = '00000000-0000-4000-8000-000000000002';
const DELETION = '00000000-0000-4000-8000-000000000003';
const LEASE = '00000000-0000-4000-8000-0000000000ee';
const RUN = '00000000-0000-4000-8000-0000000000ff';
const DESTINATION = 'https://dav.example.test/books';
const SENTINEL = 'SQLITE_SELECT_secret_provider_path';

type ContentFixture =
  | { kind: 'present'; generation: number; byteLength: number }
  | { kind: 'absent'; generation: number };

type CatalogItemFixture = {
  id: string;
  title: string;
  author: string;
  filename: string;
  content: ContentFixture;
  removed?: boolean;
  origin?: 'import' | 'download';
  recoverability?: { kind: 'verified'; evidenceId: string } | { kind: 'missing' } | { kind: 'stale' };
};

type OperationFixture = {
  id: string;
  bookId: string;
  parents: string[];
  value: { title: string; author: string; filename: string } | null;
};

type MockOptions = {
  items?: CatalogItemFixture[];
  library?: { id: string; title: string; author: string; filename: string }[];
  operations?: OperationFixture[];
  observed?: Record<string, string>;
  pendingCapture?: boolean;
  revision?: number;
  install?: 'applied' | 'refused';
  verify?: 'applied' | 'refused';
  evict?: 'applied' | 'refused';
  remove?: 'applied' | 'refused';
  catalogFailure?: boolean;
  catalogFailureAfterInstall?: boolean;
  activeProvider?: boolean;
  deferVerification?: boolean;
  readingState?: unknown;
  releaseFailure?: boolean;
  /** The minima copy of a tapped book never arrives. */
  holdObject?: boolean;
  /** Consent is recorded so the foreground journal synchronization can run. */
  journalSync?: boolean;
};

/**
 * Installs the native mock. It answers only the commands the library reaches and
 * throws on every other one, so an unexpected synchronization command fails the test
 * instead of passing silently. The provider body is served through the binary
 * transport, so a transfer is observable as a native command.
 */
async function installNativeMock(page: Page, options: MockOptions = {}) {
  await page.addInitScript(
    ({ options, fixtureBase64, fingerprint, lease, run, destination }) => {
      let rejectObject: ((reason: unknown) => void) | undefined;
      const commands: string[] = JSON.parse(sessionStorage.getItem('mock-commands') ?? '[]');
      (window as unknown as { __minimaCommands: string[] }).__minimaCommands = commands;

      const toArrayBuffer = (encoded: string): ArrayBuffer => {
        const binary = atob(encoded);
        const bytes = new Uint8Array(binary.length);
        for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index);
        return bytes.buffer;
      };

      const revision = options.revision ?? 7;
      const items = [...(options.items ?? [])];
      const operations = (options.operations ?? []).map(operation => ({kind: 'book', ...operation}));
      const observed = options.observed ?? {};
      const installed = new Set<string>(JSON.parse(sessionStorage.getItem('mock-installed') ?? '[]'));
      const removed = new Set<string>(JSON.parse(sessionStorage.getItem('mock-removed') ?? '[]'));
      let providerActive = options.activeProvider === true;
      let releaseVerification: (() => void) | undefined;
      (window as unknown as { __releaseVerification: () => void }).__releaseVerification = () => releaseVerification?.();
      const evicted = new Set<string>(JSON.parse(sessionStorage.getItem('mock-evicted') ?? '[]'));
      let syncDocument: string | null = null;
      let syncRevision = revision;
      const settings = () => ({
        secureStorage: 'available',
        ...(options.journalSync ? {consent: {destination, disclosureVersion: 4, categories: [
          'library-metadata', 'highlights-and-notes', 'per-device-progress', 'referenced-epub-files',
          'book-covers',
        ]}} : {}),
        provider: options.activeProvider ? {
          kind: 'webdav', destination, verification: 'verified', active: providerActive,
          appKey: null, webdavAuthMode: providerActive ? 'bearer' : null,
          credentialPresent: providerActive,
        } : null,
      });
      for (const operation of operations) {
        if (installed.has(operation.bookId) && operation.value && !items.some(item => item.id === operation.bookId)) {
          items.push({id: operation.bookId, ...operation.value, content: {kind: 'absent', generation: 0}});
        }
      }
      // Native removal appends one tombstone over the book's heads, observes it and stages
      // nothing: a removed publication never has a live head left in the journal.
      const tombstone = (text: string, bookId: string): string => {
        const held = JSON.parse(text);
        const ops = held.journal.operations as { id: string; bookId: string; kind: string; parents: string[]; value: unknown }[];
        const heads = ops.filter(op => op.kind === 'book' && op.bookId === bookId
          && !ops.some(child => child.parents.includes(op.id)));
        if (!heads.some(op => op.value)) return text;
        const id = '00000000-0000-4000-8000-' + String(900 + ops.length).padStart(12, '0');
        ops.push({ id, kind: 'book', bookId, parents: heads.map(op => op.id), value: null });
        held.observed[bookId + '/book'] = id;
        return JSON.stringify(held);
      };
      const documentText = [...items.filter(item => item.removed).map(item => item.id), ...removed].reduce(tombstone,
        JSON.stringify({
          version: 1,
          deviceId: '00000000-0000-4000-8000-000000000010',
          observed,
          journal: { version: 1, operations },
        }));

      const catalogItems = () =>
        items.map(item => {
          const content = evicted.has(item.id)
            ? { kind: 'absent', generation: item.content.generation + 1 }
            : installed.has(item.id)
              ? { kind: 'present', generation: item.content.generation + 2, byteLength: atob(fixtureBase64).length }
              : item.content;
          return {
            metadata: {
              id: item.id,
              title: item.title,
              author: item.author,
              filename: item.filename,
            },
            content,
            removed: item.removed === true || removed.has(item.id),
            recoverability: item.recoverability ?? { kind: 'missing' },
            ...(item.origin ? { origin: item.origin } : {}),
          };
        });

      // Like the native list_library, only content-present, non-removed rows are listed.
      const libraryBooks = () => {
        const hidden = new Set(catalogItems()
          .filter(item => item.removed || item.content.kind !== 'present')
          .map(item => item.metadata.id));
        const books = [...(options.library ?? [])].filter(book => !hidden.has(book.id));
        for (const item of items) {
          if (!installed.has(item.id) || hidden.has(item.id)) continue;
          if (books.some(book => book.id === item.id)) continue;
          books.push({ id: item.id, title: item.title, author: item.author, filename: item.filename });
        }
        return books;
      };

      Object.assign(window, {
        isTauri: true,
        __TAURI_INTERNALS__: {
          transformCallback: () => 0,
          invoke: async (command: string, args: Record<string, unknown> = {}) => {
            commands.push(command);
            sessionStorage.setItem('mock-commands', JSON.stringify(commands));
            switch (command) {
              case 'list_reading_marks': return { items: [] };
              case 'list_library':
                return libraryBooks();
              case 'supports_obsidian_file_export':
                return false;
              case 'read_sync_settings':
                return settings();
              case 'disconnect_sync_provider':
                providerActive = false;
                return settings();
              case 'read_sync_snapshot':
                return { revision: syncRevision, document: syncDocument ?? documentText, pending: null };
              case 'commit_sync_snapshot':
                syncDocument = String(args.document);
                syncRevision += 1;
                return true;
              case 'sync_provider_request':
                return (args.request as {method: string}).method === 'GET'
                  ? { status: 404, headers: {}, body: '' }
                  : { status: 201, headers: {}, body: '' };
              case 'list_materialization_catalog':
                if (options.catalogFailure || (options.catalogFailureAfterInstall && installed.size > 0)) {
                  throw new Error('SQLITE_SELECT_secret_provider_path');
                }
                // Native keeps one revision for the journal snapshot and the catalog rows.
                return { revision: syncRevision, pendingCapture: options.pendingCapture === true, items: catalogItems() };
              case 'read_publication':
                // The journal preparation of a foreground run verifies the local copy.
              case 'read_publication_v2':
                return toArrayBuffer(fixtureBase64);
              case 'read_reading_state_v2':
                return JSON.parse(sessionStorage.getItem('mock-reading-state') ?? JSON.stringify(options.readingState ?? null));
              case 'write_leased_reading_state': {
                const input = args.input as {leaseId: string; state: unknown};
                if (input.leaseId !== lease) throw new Error('Invalid reader lease');
                sessionStorage.setItem('mock-reading-state', JSON.stringify(input.state));
                return {saved: true};
              }
              case 'acquire_book_lease':
                return { kind: 'acquired', leaseId: lease };
              case 'release_book_lease':
                if (options.releaseFailure) throw { code: 'storage-error', message: 'release failed' };
                return { released: true };
              case 'acquire_sync_session': {
                const input = args.input as { requestId: string };
                return {
                  requestId: input.requestId,
                  runId: run,
                  provider: { kind: 'webdav', session: 1, destination },
                  scope: { configurationId: 'configuration-1', kind: 'webdav', destination },
                  lastSuccess: null,
                };
              }
              case 'finish_sync_run': {
                const input = args.input as { terminal: string };
                return { terminal: input.terminal };
              }
              case 'cancel_sync_run':
                return { cancelRequested: true };
              case 'sync_provider_binary':
                if ((args.request as {method: string}).method === 'PUT') return { status: 201, encoded: '' };
                return { status: 200, encoded: fixtureBase64 };
              case 'install_sync_content':
              case 'redownload_sync_content': {
                const input = args.input as { bookId: string };
                if (options.install === 'refused') return { kind: 'refused', reason: 'unavailable' };
                installed.add(input.bookId);
                evicted.delete(input.bookId);
                sessionStorage.setItem('mock-evicted', JSON.stringify([...evicted]));
                sessionStorage.setItem('mock-installed', JSON.stringify([...installed]));
                const operation = operations.find(candidate => candidate.bookId === input.bookId && candidate.value);
                if (operation?.value && !items.some(item => item.id === input.bookId)) {
                  items.push({id: input.bookId, ...operation.value, content: {kind: 'absent', generation: 0}});
                }
                return { kind: 'applied', revision: revision + 1 };
              }
              case 'verify_sync_recoverability':
                if (options.deferVerification) {
                  await new Promise<void>(resolve => { releaseVerification = resolve; });
                  return { kind: 'refused', reason: 'cancelled' };
                }
                if (options.verify === 'refused') return { kind: 'refused', reason: 'offline' };
                return { kind: 'applied', revision: revision + 1 };
              case 'evict_sync_content':
                if (options.evict === 'refused') return { kind: 'refused', reason: 'not-recoverable' };
                {
                  const input = args.input as { bookId: string };
                  installed.delete(input.bookId);
                  evicted.add(input.bookId);
                  sessionStorage.setItem('mock-installed', JSON.stringify([...installed]));
                  sessionStorage.setItem('mock-evicted', JSON.stringify([...evicted]));
                }
                return { kind: 'applied', revision: revision + 1 };
              case 'remove_sync_publication': {
                const input = args.input as { bookId: string };
                if (options.remove === 'refused') return { kind: 'refused', reason: 'unavailable' };
                removed.add(input.bookId);
                syncDocument = tombstone(syncDocument ?? documentText, input.bookId);
                sessionStorage.setItem('mock-removed', JSON.stringify([...removed]));
                return { kind: 'applied', revision: revision + 1 };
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
              // Object transfer and its cancel: nothing is on the remote in this spec.
              // The minima copy of the fixture book; a held one ends only when it is cancelled.
              case 'upload_cover_object':
                return { status: 'no-thumbnail' };
              case 'download_cover_object':
                return { status: 'held' };
              case 'download_remote_object':
                if (args.bookId !== fingerprint) throw { code: 'provider-request-failed', message: 'The request failed.' };
                if (options.holdObject) return new Promise((_resolve, reject) => { rejectObject = reject; });
                return { status: 'downloaded', size: atob(fixtureBase64).length, sha256: fingerprint, bytes: fixtureBase64 };
              case 'cancel_remote_download':
                if (!rejectObject) return { status: 'not-running' };
                rejectObject({ code: 'cancelled', message: 'The request was cancelled.' });
                rejectObject = undefined;
                return { status: 'cancelling' };
              default:
                throw new Error('Unexpected native command: ' + command);
            }
          },
        },
      });
    },
    { options, fixtureBase64: FIXTURE.toString('base64'), fingerprint: FINGERPRINT, lease: LEASE, run: RUN, destination: DESTINATION },
  );
}

/** Records every request that leaves the application origin. */
async function watchExternalRequests(page: Page): Promise<string[]> {
  const external: string[] = [];
  await page.route(
    // WebKit can route the reader's local blob: documents; they are not network
    // requests and aborting them prevents the offline EPUB from opening.
    url => (url.protocol === 'http:' || url.protocol === 'https:') &&
      url.hostname !== '127.0.0.1' && url.hostname !== 'localhost',
    route => {
      external.push(route.request().url());
      return route.abort();
    },
  );
  return external;
}

async function nativeCommands(page: Page): Promise<string[]> {
  return page.evaluate(() => (window as unknown as { __minimaCommands: string[] }).__minimaCommands ?? []);
}

async function commandCount(page: Page, command: string): Promise<number> {
  return (await nativeCommands(page)).filter(name => name === command).length;
}

async function openCatalog(page: Page): Promise<void> {
  await openSyncPanel(page);
  await page.getByRole('button', { name: 'Synchronized books', exact: true }).click();
  await expect(page.locator('[data-catalog-row]').first()).toBeVisible();
}

async function publicationFrame(page: Page, text: string): Promise<Frame> {
  let found: Frame | undefined;
  await expect
    .poll(
      async () => {
        for (const candidate of page.frames()) {
          if (candidate === page.mainFrame()) continue;
          try {
            if (await candidate.getByText(text, { exact: true }).isVisible()) {
              found = candidate;
              return true;
            }
          } catch {
            /* a paginator frame may have been replaced */
          }
        }
        return false;
      },
      { message: 'Find publication text: ' + text, timeout: 15000 },
    )
    .toBe(true);
  if (!found) throw new Error('Publication frame missing');
  return found;
}

test('a remote-only publication shows its own availability label and leaves its download to the card', async ({ page }) => {
  const external = await watchExternalRequests(page);
  await installNativeMock(page, {
    operations: [{ id: OPERATION, bookId: FINGERPRINT, parents: [], value: METADATA }],
  });
  await page.goto('/');
  await openCatalog(page);

  const row = page.locator('[data-catalog-row]');
  await expect(row).toHaveCount(1);
  // The availability label is independent of the causal status label.
  await expect(row.getByText('Not downloaded')).toBeVisible();
  await expect(row.getByText('Synchronized')).toBeVisible();
  // Its shelf card is the one way to download it (FR-23).
  await expect(row.getByRole('button', { name: 'Download', exact: true })).toHaveCount(0);
  // A remote-only publication is not openable and offers no opening control.
  await expect(row.getByRole('button', { name: 'Open', exact: true })).toHaveCount(0);
  // Its shelf card says it is not here; with synchronization off, activating it opens and transfers nothing.
  await expect(libraryRow(page)).toHaveAccessibleName(notOnDevice);
  await closeSyncPanel(page);
  await libraryRow(page).click();
  await expect(libraryRow(page)).toHaveAccessibleName(notOnDevice);
  for (const command of ['acquire_book_lease', 'read_publication_v2', 'download_remote_object', 'sync_provider_binary', 'install_sync_content']) {
    expect(await commandCount(page, command)).toBe(0);
  }
  // The lifecycle control is a sibling of the row, never nested in another control.
  expect(await row.locator('button button').count()).toBe(0);
  expect(external).toEqual([]);
});

test('tapping the card of a book that is not here installs it and opens it', async ({ page }) => {
  await installNativeMock(page, {
    operations: [{ id: OPERATION, bookId: FINGERPRINT, parents: [], value: METADATA }],
    activeProvider: true,
  });
  await page.goto('/');
  await expect(libraryRow(page)).toHaveAccessibleName(notOnDevice);
  // Showing the library transfers nothing: only the tap does.
  expect(await commandCount(page, 'download_remote_object')).toBe(0);
  expect(await commandCount(page, 'install_sync_content')).toBe(0);

  await libraryRow(page).click();
  await publicationFrame(page, 'Reading is the quiet beginning.');
  expect(await commandCount(page, 'download_remote_object')).toBe(1);
  expect(await commandCount(page, 'install_sync_content')).toBe(1);
  // The install happens under the book lease, taken before it and released before the reader's.
  const commands = await nativeCommands(page);
  const install = commands.indexOf('install_sync_content');
  expect(commands.indexOf('acquire_book_lease')).toBeLessThan(install);
  expect(commands.indexOf('release_book_lease')).toBeGreaterThan(install);
});

test('a committed download still opens, with no database text, when the catalog can no longer be read', async ({ page }) => {
  await installNativeMock(page, {
    operations: [{ id: OPERATION, bookId: FINGERPRINT, parents: [], value: METADATA }],
    catalogFailureAfterInstall: true,
    activeProvider: true,
  });
  await page.goto('/');
  await libraryRow(page).click();
  await publicationFrame(page, 'Reading is the quiet beginning.');
  expect(await commandCount(page, 'install_sync_content')).toBe(1);
  await page.getByRole('button', { name: 'Reading controls', exact: true }).press('Enter');
  await page.getByRole('button', { name: 'Library', exact: true }).click();
  // The catalog cannot be read, so it has no row to wait for.
  await openSyncPanel(page);
  await page.getByRole('button', { name: 'Synchronized books', exact: true }).click();
  await expect(page.getByText('The list could not be read. Refresh to try again.')).toBeVisible();
  await expect(page.locator('body')).not.toContainText(SENTINEL);
  await expect(libraryRow(page)).not.toHaveAccessibleName(notOnDevice);
});

test('an installed publication reopens offline with its committed state and highlights', async ({ page }) => {
  const external = await watchExternalRequests(page);
  const highlight = {
    id: '00000000-0000-4000-8000-0000000000a1',
    cfi: 'epubcfi(/6/4!/4/2/1:0)',
    section: 1,
    chapter: 'Chapter 1',
    offset: 0,
    text: 'Reading is the quiet beginning.',
    note: 'A committed note.',
    createdAt: '2026-01-01T00:00:00Z',
  };
  await installNativeMock(page, {
    operations: [{ id: OPERATION, bookId: FINGERPRINT, parents: [], value: METADATA }],
    activeProvider: true,
    readingState: {
      id: FINGERPRINT,
      cfi: null,
      highlights: [highlight],
      wordsPerMinute: 225,
    },
  });
  await page.goto('/');
  await libraryRow(page).click();
  // The download opens the book: the install is done once its text shows.
  await publicationFrame(page, 'Reading is the quiet beginning.');

  await page.reload();
  await expect(libraryRow(page)).not.toHaveAccessibleName(notOnDevice);
  await libraryRow(page).click();
  await publicationFrame(page, 'Reading is the quiet beginning.');
  await page.getByRole('button', { name: 'Reading controls', exact: true }).press('Enter');
  await page.getByRole('button', { name: 'Highlights', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Reading is the quiet beginning.' })).toBeVisible();
  // The offline reopen reached no provider.
  expect(external).toEqual([]);
  expect(await commandCount(page, 'download_remote_object')).toBe(1);
});

test('an observed absent publication is redownloaded from its card, not from the catalog', async ({ page }) => {
  await installNativeMock(page, {
    items: [
      {
        id: FINGERPRINT,
        title: METADATA.title,
        author: METADATA.author,
        filename: METADATA.filename,
        content: { kind: 'absent', generation: 3 },
      },
    ],
    operations: [{ id: OPERATION, bookId: FINGERPRINT, parents: [], value: METADATA }],
    observed: { [`${FINGERPRINT}/book`]: OPERATION },
  });
  await page.goto('/');
  await openCatalog(page);

  const row = page.locator('[data-catalog-row]');
  await expect(row.getByText('Not downloaded')).toBeVisible();
  await expect(row.getByRole('button', { name: 'Redownload', exact: true })).toHaveCount(0);
  await expect(row.getByRole('button', { name: 'Download', exact: true })).toHaveCount(0);
  await expect(libraryRow(page)).toHaveAccessibleName(notOnDevice);
});

test('a present publication never offers a transfer', async ({ page }) => {
  await installNativeMock(page, {
    items: [
      {
        id: FINGERPRINT,
        title: METADATA.title,
        author: METADATA.author,
        filename: METADATA.filename,
        content: { kind: 'present', generation: 1, byteLength: FIXTURE.length },
      },
    ],
    library: [{ id: FINGERPRINT, ...METADATA }],
    operations: [{ id: OPERATION, bookId: FINGERPRINT, parents: [], value: METADATA }],
    observed: { [`${FINGERPRINT}/book`]: OPERATION },
  });
  await page.goto('/');
  await openCatalog(page);

  const row = page.locator('[data-catalog-row]');
  await expect(row.getByText('On this device', { exact: true })).toBeVisible();
  await expect(row.getByRole('button', { name: 'Download', exact: true })).toHaveCount(0);
  await expect(row.getByRole('button', { name: 'Redownload', exact: true })).toHaveCount(0);
});

test('a conflicted, tombstoned or pending-capture publication suppresses every transfer', async ({ page }) => {
  await installNativeMock(page, {
    items: [
      {
        id: FINGERPRINT,
        title: METADATA.title,
        author: METADATA.author,
        filename: METADATA.filename,
        content: { kind: 'absent', generation: 2 },
      },
    ],
    operations: [
      { id: OPERATION, bookId: FINGERPRINT, parents: [], value: METADATA },
      { id: COMPETING, bookId: FINGERPRINT, parents: [OPERATION], value: { ...METADATA, title: 'Other title' } },
      { id: DELETION, bookId: FINGERPRINT, parents: [OPERATION], value: null },
    ],
    pendingCapture: true,
  });
  await page.goto('/');
  await openCatalog(page);

  const row = page.locator('[data-catalog-row]');
  await expect(row.getByRole('button', { name: 'Download', exact: true })).toHaveCount(0);
  await expect(row.getByRole('button', { name: 'Redownload', exact: true })).toHaveCount(0);
  await expect(row.getByText('Some changes are not synchronized yet. Synchronize, then try again.')).toBeVisible();
});

test('Remove downloaded copy in the synchronized list evicts at once with no confirmation', async ({ page }) => {
  const external = await watchExternalRequests(page);
  await installNativeMock(page, observedOptions());
  await page.goto('/');
  await openCatalog(page);

  await page.locator('[data-catalog-row]').getByRole('button', { name: BOOK_ACTIONS.evict, exact: true }).click();
  await expect(page.locator('[data-lifecycle-status]')).toHaveText('Downloaded copy removed from this device.');
  await expect(confirmDialog(page)).toHaveCount(0);
  expect(await commandCount(page, 'evict_sync_content')).toBe(1);
  expect(await commandCount(page, 'sync_provider_binary')).toBe(0);
  await expect(libraryRow(page)).toHaveAccessibleName(notOnDevice);
  expect(external).toEqual([]);
});

test('Remove from library asks by name with Cancel first and focused, and Cancel writes nothing', async ({ page }) => {
  await installNativeMock(page, observedOptions());
  await page.goto('/');
  await openCatalog(page);

  const remove = page.locator('[data-catalog-row]').getByRole('button', { name: 'Remove from synchronized library', exact: true });
  await remove.focus();
  await page.keyboard.press('Enter');
  await expect(confirmDialog(page)).toHaveAccessibleName('Remove “Minima Fixture” from the library on all devices?');
  await expect(confirmDialog(page)).toHaveAccessibleDescription('Your highlights and notes stay. You can restore it in Settings → Synchronization → Removed books.');
  await expect(confirmDialog(page).getByRole('button')).toHaveText([BOOK_ACTIONS.cancel, BOOK_ACTIONS.removeConfirm]);
  await expect(confirmButton(page, BOOK_ACTIONS.cancel)).toBeFocused();
  await expect(confirmDialog(page)).not.toContainText(/cannot bring|unavailable/i);
  // Cancelling writes nothing and returns the focus to the invoking control.
  await page.keyboard.press('Enter');
  await expect(confirmDialog(page)).toHaveCount(0);
  await expect(remove).toBeFocused();
  expect(await commandCount(page, 'remove_sync_publication')).toBe(0);
});

test('a globally removed publication keeps a labelled record that points to Settings, without any transfer control', async ({ page }) => {
  await installNativeMock(page, {
    items: [
      {
        id: FINGERPRINT,
        title: METADATA.title,
        author: METADATA.author,
        filename: METADATA.filename,
        content: { kind: 'present', generation: 1, byteLength: FIXTURE.length },
        removed: true,
      },
    ],
    operations: [{ id: OPERATION, bookId: FINGERPRINT, parents: [], value: METADATA }],
    observed: { [`${FINGERPRINT}/book`]: OPERATION },
  });
  await page.goto('/');
  await openCatalog(page);

  const row = page.locator('[data-catalog-row]');
  await expect(row.getByText('Removed from the library on all devices')).toBeVisible();
  await expect(row.getByText(LIBRARY.reasonRemoved, { exact: true })).toBeVisible();
  await expect(row).not.toContainText(/Restoration is unavailable|cannot bring/i);
  await expect(row.getByRole('button', { name: 'Download', exact: true })).toHaveCount(0);
  await expect(row.getByRole('button', { name: 'Redownload', exact: true })).toHaveCount(0);
  await expect(row.getByRole('button', { name: BOOK_ACTIONS.evict, exact: true })).toHaveCount(0);
  await expect(row.getByRole('button', { name: 'Remove from synchronized library', exact: true })).toHaveCount(0);
  await expect(row.getByRole('button', { name: 'Open', exact: true })).toHaveCount(0);
  // The retained note text and the publication bytes stay out of the catalog surface.
  await expect(page.getByText('A committed note.')).toHaveCount(0);
});

test('confirmed removal publishes one tombstone, contacts no provider, deletes no remote object and hides the card', async ({ page }) => {
  const external = await watchExternalRequests(page);
  await installNativeMock(page, {
    items: [{ id: FINGERPRINT, ...METADATA, content: {kind: 'present', generation: 1, byteLength: FIXTURE.length} }],
    library: [{ id: FINGERPRINT, ...METADATA }],
    operations: [{ id: OPERATION, bookId: FINGERPRINT, parents: [], value: METADATA }],
    observed: { [`${FINGERPRINT}/book`]: OPERATION },
  });
  await page.goto('/');
  await openCatalog(page);
  await page.locator('[data-catalog-row]').getByRole('button', { name: 'Remove from synchronized library', exact: true }).click();
  await confirmButton(page, BOOK_ACTIONS.removeConfirm).click();
  await expect(page.locator('[data-lifecycle-status]')).toBeVisible();
  await expect(page.getByRole('button', { name: /Minima Fixture/ })).toHaveCount(0);
  await expect(page.locator('[data-catalog-row]')).toContainText('Removed from the library on all devices');
  expect(await commandCount(page, 'remove_sync_publication')).toBe(1);
  for (const command of REMOTE_COMMANDS) expect(await commandCount(page, command)).toBe(0);
  expect((await nativeCommands(page)).filter(command => /delete|remove_remote/i.test(command))).toEqual([]);
  expect(external).toEqual([]);
});

test('the removal success says the book can be restored in Settings and never that it is deleted', async ({ page }) => {
  await installNativeMock(page, {
    items: [{ id: FINGERPRINT, ...METADATA, content: {kind: 'present', generation: 1, byteLength: FIXTURE.length} }],
    library: [{ id: FINGERPRINT, ...METADATA }],
    operations: [{ id: OPERATION, bookId: FINGERPRINT, parents: [], value: METADATA }],
    observed: { [`${FINGERPRINT}/book`]: OPERATION },
  });
  await page.goto('/');
  await openCatalog(page);
  await page.locator('[data-catalog-row]').getByRole('button', { name: 'Remove from synchronized library', exact: true }).click();
  await confirmButton(page, BOOK_ACTIONS.removeConfirm).click();
  await expect(page.locator('[data-lifecycle-status]')).toHaveText(BOOK_ACTIONS.removedSuccess);
  await expect(page.locator('[data-lifecycle-status]')).not.toContainText(/delet|permanent|cannot bring/i);
});

test('the verification of the remote copy is explicit and fails with fixed copy', async ({ page }) => {
  await installNativeMock(page, {
    items: [
      {
        id: FINGERPRINT,
        title: METADATA.title,
        author: METADATA.author,
        filename: METADATA.filename,
        content: { kind: 'present', generation: 1, byteLength: FIXTURE.length },
      },
    ],
    library: [{ id: FINGERPRINT, ...METADATA }],
    operations: [{ id: OPERATION, bookId: FINGERPRINT, parents: [], value: METADATA }],
    observed: { [`${FINGERPRINT}/book`]: OPERATION },
    verify: 'refused',
  });
  await page.goto('/');
  await openCatalog(page);

  const row = page.locator('[data-catalog-row]');
  const verify = row.getByRole('button', { name: 'Verify remote copy', exact: true });
  await expect(verify).toBeVisible();
  await verify.click();
  await expect(page.getByRole('heading', { name: 'Verify the remote copy?' })).toBeVisible();
  // The confirmation is required before the verification reaches the provider.
  expect(await commandCount(page, 'verify_sync_recoverability')).toBe(0);
  expect(await commandCount(page, 'sync_provider_binary')).toBe(0);

  await page.getByRole('button', { name: 'Confirm verification', exact: true }).click();
  await expect(page.locator('[data-lifecycle-status]')).toContainText(
    'Connection unavailable. Start a fresh action when connected.',
  );
  // A refused verification transfers nothing.
  expect(await commandCount(page, 'sync_provider_binary')).toBe(0);
});

test('disconnect waits for an admitted verification to cancel and settle', async ({ page }) => {
  await installNativeMock(page, {
    items: [{ id: FINGERPRINT, ...METADATA, content: {kind: 'present', generation: 1, byteLength: FIXTURE.length} }],
    library: [{ id: FINGERPRINT, ...METADATA }],
    operations: [{ id: OPERATION, bookId: FINGERPRINT, parents: [], value: METADATA }],
    observed: { [`${FINGERPRINT}/book`]: OPERATION },
    activeProvider: true,
    deferVerification: true,
  });
  await page.goto('/');
  await syncDetails(page).click();
  await openCatalog(page);
  await page.locator('[data-catalog-row]').getByRole('button', {name:'Verify remote copy'}).click();
  await confirmButton(page, LIBRARY.lifecycleVerifyConfirm).click();
  await expect.poll(() => commandCount(page, 'verify_sync_recoverability')).toBe(1);
  // The admitted verification holds its confirmation open and modal, so a pointer cannot reach the gear.
  await expect(confirmDialog(page)).toBeVisible();
  await expect(page.getByRole('button', { name: 'Settings', exact: true }).click({ timeout: 1000, trial: true })).rejects.toThrow(/intercepts pointer events|Timeout/);
  // Disconnect still waits for the run when it is reached another way (here: a programmatic activation of the gear).
  await page.getByRole('button', { name: 'Settings', exact: true }).evaluate(gear => (gear as HTMLElement).click());
  await settingsPage(page).getByRole('button', { name: 'Disconnect', exact: true }).click();
  await page.getByRole('dialog', { name: 'Disconnect WebDAV?' }).getByRole('button', { name: 'Disconnect', exact: true }).click();
  await expect.poll(() => commandCount(page, 'cancel_sync_run')).toBeGreaterThan(0);
  expect(await commandCount(page, 'disconnect_sync_provider')).toBe(0);
  await page.evaluate(() => (window as unknown as {__releaseVerification: () => void}).__releaseVerification());
  await expect.poll(() => commandCount(page, 'disconnect_sync_provider')).toBe(1);
  const commands = await nativeCommands(page);
  expect(commands.lastIndexOf('finish_sync_run')).toBeLessThan(commands.indexOf('disconnect_sync_provider'));
});

test('listing, reviewing and removing issue no provider request', async ({ page }) => {
  const external = await watchExternalRequests(page);
  await installNativeMock(page, {
    items: [
      {
        id: FINGERPRINT,
        title: METADATA.title,
        author: METADATA.author,
        filename: METADATA.filename,
        content: { kind: 'present', generation: 1, byteLength: FIXTURE.length },
        recoverability: { kind: 'verified', evidenceId: LEASE },
      },
    ],
    library: [{ id: FINGERPRINT, ...METADATA }],
    operations: [{ id: OPERATION, bookId: FINGERPRINT, parents: [], value: METADATA }],
    observed: { [`${FINGERPRINT}/book`]: OPERATION },
  });
  await page.goto('/');
  await openCatalog(page);
  const row = page.locator('[data-catalog-row]');
  await row.getByRole('button', { name: 'Remove from synchronized library', exact: true }).click();
  await confirmButton(page, BOOK_ACTIONS.cancel).click();
  await row.getByRole('button', { name: BOOK_ACTIONS.evict, exact: true }).click();
  await expect(page.locator('[data-lifecycle-status]')).toBeVisible();

  expect(await commandCount(page, 'sync_provider_binary')).toBe(0);
  expect(await commandCount(page, 'sync_provider_request')).toBe(0);
  expect(external).toEqual([]);
});

test('the synchronization status keeps the journal-only row and adds independent materialization rows', async ({ page }) => {
  await installNativeMock(page, observedOptions());
  await page.goto('/');
  await openSyncPanel(page);

  const status = page.locator('section[aria-label="Synchronization status"]');
  await expect(status.locator('[data-sync-materialization]')).toBeVisible();
  await expect(status.locator('[data-sync-materialization-row="summary"]')).toHaveText('Not evaluated');

  await openCatalog(page);
  await page.locator('[data-catalog-row]').getByRole('button', { name: BOOK_ACTIONS.evict, exact: true }).click();
  await expect(status.locator('[data-sync-materialization-row="publication"]')).toHaveText('Applied.');
  // The M3 rows are untouched by the M4 region.
  await expect(status.locator('[data-sync-outcome="journal"]')).toHaveCount(0);
});

test('the removal question is keyboard operable, dismissible and returns the focus', async ({ page }) => {
  await installNativeMock(page, observedOptions());
  await page.goto('/');
  await openCatalog(page);

  const remove = page.locator('[data-catalog-row]').getByRole('button', { name: 'Remove from synchronized library', exact: true });
  await remove.focus();
  await page.keyboard.press('Enter');
  const dialog = confirmDialog(page);
  await expect(dialog).toBeVisible();
  // Cancel is first in the page order and has the focus; the dialog is labelled and described.
  await expect(confirmButton(page, BOOK_ACTIONS.cancel)).toBeFocused();
  await expect(dialog).toHaveAttribute('aria-labelledby', /.+/);
  await expect(dialog).toHaveAttribute('aria-describedby', /.+/);
  // The outcome is read from a live region outside the closing dialog.
  await expect(dialog.locator('[data-lifecycle-status]')).toHaveCount(0);
  await page.keyboard.press('Tab');
  const confirm = confirmButton(page, BOOK_ACTIONS.removeConfirm);
  await expect(confirm).toBeFocused();
  expect(await confirm.evaluate(element => element.matches(':focus-visible'))).toBe(true);
  await expect(confirm).toHaveCSS('outline-style', 'solid');
  await expect(confirm).toHaveCSS('outline-width', '2px');

  await page.keyboard.press('Escape');
  await expect(dialog).toHaveCount(0);
  await expect(remove).toBeFocused();
  // A dismissed question writes nothing.
  expect(await commandCount(page, 'remove_sync_publication')).toBe(0);
});

test('a failing catalog never renders provider, path or database text', async ({ page }) => {
  await installNativeMock(page, { catalogFailure: true });
  await page.goto('/');
  await openSyncPanel(page);
  await page.getByRole('button', { name: 'Synchronized books', exact: true }).click();
  await expect(page.getByText('The list could not be read. Refresh to try again.')).toBeVisible();
  await expect(page.locator('body')).not.toContainText(SENTINEL);
});

/** A present or evicted publication that this device has observed. */
function observedOptions(item: Partial<CatalogItemFixture> = {}): MockOptions {
  return {
    items: [{
      id: FINGERPRINT,
      ...METADATA,
      content: { kind: 'present', generation: 1, byteLength: FIXTURE.length },
      recoverability: { kind: 'verified', evidenceId: LEASE },
      ...item,
    }],
    library: [{ id: FINGERPRINT, ...METADATA }],
    operations: [{ id: OPERATION, bookId: FINGERPRINT, parents: [], value: METADATA }],
    observed: { [`${FINGERPRINT}/book`]: OPERATION },
  };
}

/** Stores a legacy browser row for the publication and reloads the application. */
async function seedLegacyRow(page: Page): Promise<void> {
  await page.evaluate(
    ({ id, metadata }) => new Promise<void>((resolve, reject) => {
      const request = indexedDB.open('minima-poc');
      request.onupgradeneeded = () => {
        request.result.createObjectStore('books', { keyPath: 'id' });
        request.result.createObjectStore('states', { keyPath: 'id' });
      };
      request.onerror = () => reject(request.error);
      request.onsuccess = () => {
        const transaction = request.result.transaction('books', 'readwrite');
        transaction.objectStore('books').put({ id, ...metadata, data: new ArrayBuffer(4) });
        transaction.oncomplete = () => { request.result.close(); resolve(); };
        transaction.onerror = () => reject(transaction.error);
      };
    }),
    { id: FINGERPRINT, metadata: METADATA },
  );
  // Installed after seeding, so it records only what the reloaded application opens.
  await page.addInitScript(() => {
    const open = indexedDB.open.bind(indexedDB);
    const opened: string[] = [];
    Object.assign(window, { __idbOpens: opened });
    indexedDB.open = (name: string, version?: number) => {
      opened.push(name);
      return open(name, version);
    };
  });
  await page.reload();
}

const indexedDbOpens = (page: Page) =>
  page.evaluate(() => (window as unknown as { __idbOpens: string[] }).__idbOpens);

const libraryRow = (page: Page) => page.getByRole('button', { name: /Minima Fixture/ });
/** How the shelf card of a book without its bytes here ends its accessible name (FR-07). */
const notOnDevice = /not on this device$/;

test('an evicted publication can be redownloaded from its card with the keyboard', async ({ page }) => {
  await installNativeMock(page, { ...observedOptions({ content: { kind: 'absent', generation: 2 } }), activeProvider: true });
  await page.goto('/');
  await expect(libraryRow(page)).toHaveAccessibleName(notOnDevice);

  await libraryRow(page).focus();
  await page.keyboard.press('Enter');

  await publicationFrame(page, 'Reading is the quiet beginning.');
  expect(await commandCount(page, 'redownload_sync_content')).toBe(1);
  expect(await commandCount(page, 'install_sync_content')).toBe(0);
  await page.getByRole('button', { name: 'Reading controls', exact: true }).press('Enter');
  await page.getByRole('button', { name: 'Library', exact: true }).click();
  await expect(libraryRow(page)).not.toHaveAccessibleName(notOnDevice);
  await expect(libraryRow(page)).toBeFocused();
});

test('an eviction keeps the record, ignores the legacy copy and can be undone', async ({ page }) => {
  await installNativeMock(page, { ...observedOptions(), activeProvider: true });
  await page.goto('/');
  await seedLegacyRow(page);
  await openCatalog(page);

  const row = page.locator('[data-catalog-row]');
  await row.getByRole('button', { name: BOOK_ACTIONS.evict, exact: true }).click();
  const status = page.locator('[data-lifecycle-status]');
  await expect(status).toHaveText('Downloaded copy removed from this device.');
  await expect(confirmDialog(page)).toHaveCount(0);
  // The raising control is gone and the book stays on the shelf as one not on this device,
  // so its card takes the focus; the status only announces the result (spec §5.1.10).
  await expect(libraryRow(page)).toHaveAccessibleName(notOnDevice);
  await expect(libraryRow(page)).toBeFocused();
  await expect(status).toHaveAttribute('role', 'status');
  expect(await commandCount(page, 'evict_sync_content')).toBe(1);
  expect(await commandCount(page, 'import_publication')).toBe(0);
  expect(await commandCount(page, 'sync_provider_binary')).toBe(0);

  await expect(row.getByRole('button', { name: 'Redownload', exact: true })).toHaveCount(0);
  await closeSyncPanel(page);
  await libraryRow(page).click();
  await publicationFrame(page, 'Reading is the quiet beginning.');
  expect(await commandCount(page, 'redownload_sync_content')).toBe(1);
  expect(await indexedDbOpens(page)).toEqual([]);
});

test('a removed publication with a legacy row never blocks the library listing', async ({ page }) => {
  const other = { id: 'b'.repeat(64), title: 'Other Book', author: 'Other', filename: 'other.epub' };
  const options = observedOptions({ removed: true });
  await installNativeMock(page, { ...options, library: [other] });
  await page.goto('/');
  await seedLegacyRow(page);

  await expect(page.getByRole('button', { name: /Other Book/ })).toBeVisible();
  await expect(libraryRow(page)).toHaveCount(0);
  await expect(page.getByRole('alert')).toHaveCount(0);
  expect(await commandCount(page, 'import_publication')).toBe(0);
  expect(await indexedDbOpens(page)).toEqual([]);
});

test('a downloaded book without evidence is refused as not recoverable', async ({ page }) => {
  await installNativeMock(page, observedOptions({ origin: 'download', recoverability: { kind: 'missing' } }));
  await page.goto('/');
  await openCatalog(page);
  await page.locator('[data-catalog-row]').getByRole('button', { name: BOOK_ACTIONS.evict, exact: true }).click();
  await expect(page.locator('[data-lifecycle-status]'))
    .toHaveText('No verified remote copy is recorded. Keep the local copy.');
  await expect(confirmDialog(page)).toHaveCount(0);
  expect(await commandCount(page, 'evict_sync_content')).toBe(0);
});

test('a lease release failure after a committed eviction is not reported as a failed action', async ({ page }) => {
  await installNativeMock(page, { ...observedOptions(), releaseFailure: true });
  await page.goto('/');
  await openCatalog(page);
  await page.locator('[data-catalog-row]').getByRole('button', { name: BOOK_ACTIONS.evict, exact: true }).click();
  const status = page.locator('[data-lifecycle-status]');
  await expect(status).toContainText('Downloaded copy removed from this device.');
  await expect(status).toContainText('the book could not be released');
  await expect(status).not.toContainText('did not complete');
});

test('every other lifecycle control is disabled while the removal question is open', async ({ page }) => {
  await installNativeMock(page, observedOptions());
  await page.goto('/');
  await openCatalog(page);
  const controls = page.locator('.lifecycle-actions button');
  const count = await controls.count();
  expect(count).toBeGreaterThan(1);
  await page.locator('[data-catalog-row]').getByRole('button', { name: 'Remove from synchronized library', exact: true }).click();
  await expect(confirmButton(page, BOOK_ACTIONS.cancel)).toBeFocused();
  for (const control of await controls.all()) await expect(control).toBeDisabled();
  await page.keyboard.press('Escape');
  for (const control of await controls.all()) await expect(control).toBeEnabled();
});

test('disconnect cancels an in-flight download instead of waiting for its body', async ({ page }) => {
  await installNativeMock(page, {
    operations: [{ id: OPERATION, bookId: FINGERPRINT, parents: [], value: METADATA }],
    activeProvider: true,
    holdObject: true,
  });
  await page.goto('/');
  await openSyncPanel(page);
  await closeSyncPanel(page);
  await libraryRow(page).click();
  await expect.poll(() => commandCount(page, 'download_remote_object')).toBe(1);

  await confirmDisconnect(page);
  await expect.poll(() => commandCount(page, 'disconnect_sync_provider')).toBe(1);
  const commands = await nativeCommands(page);
  const disconnect = commands.indexOf('disconnect_sync_provider');
  expect(commands.indexOf('cancel_remote_download')).toBeGreaterThan(-1);
  expect(commands.indexOf('cancel_remote_download')).toBeLessThan(disconnect);
  // The download's ticket is released before the configuration changes.
  expect(commands.indexOf('finish_sync_run')).toBeGreaterThan(-1);
  expect(commands.indexOf('finish_sync_run')).toBeLessThan(disconnect);
  expect(commands).not.toContain('install_sync_content');
});

test('the journal-only success stays shown alongside the materialization rows', async ({ page }) => {
  await installNativeMock(page, {
    operations: [{ id: OPERATION, bookId: FINGERPRINT, parents: [], value: METADATA }],
    activeProvider: true,
    journalSync: true,
  });
  await page.goto('/');
  await openSyncPanel(page);
  await page.getByRole('button', { name: 'Synchronize now', exact: true }).click();
  const journal = page.locator('[data-sync-outcome="journal"]');
  await expect(journal).toHaveText('Synchronized (journal only)');
  // A tap during the run is refused as busy: wait until the run has released its ticket.
  await expect.poll(() => commandCount(page, 'finish_sync_run')).toBe(1);
  await expect(page.getByRole('button', { name: 'Synchronize now', exact: true })).toBeEnabled();

  await closeSyncPanel(page);
  await libraryRow(page).click();
  await publicationFrame(page, 'Reading is the quiet beginning.');
  await page.getByRole('button', { name: 'Reading controls', exact: true }).press('Enter');
  await page.getByRole('button', { name: 'Library', exact: true }).click();
  await openSyncPanel(page);
  await expect(journal).toHaveText('Synchronized (journal only)');
});

/** The sheet's lifecycle rows come from the catalog the synchronized list loads; the panel is closed again so the shelf is as the reader has it. */
async function loadRowActions(page: Page): Promise<void> {
  await openCatalog(page);
  await syncDetails(page).click();
}
const REMOTE_COMMANDS = ['sync_provider_request', 'sync_provider_binary', 'upload_cover_object', 'download_cover_object', 'download_remote_object', 'acquire_sync_session'];
const sheetRows = (page: Page) => bookActionsSheet(page).locator('.sheet-row');


test('Remove downloaded copy in the book-actions sheet evicts at once and the card then says it is not on this device', async ({ page }) => {
  const external = await watchExternalRequests(page);
  await installNativeMock(page, observedOptions());
  await page.goto('/');
  await loadRowActions(page);
  await openBookActions(page, libraryRow(page));
  await expect(sheetRows(page)).toHaveText([BOOK_ACTIONS.export, BOOK_ACTIONS.finish, BOOK_ACTIONS.evictText, BOOK_ACTIONS.remove]);
  await expect(bookActionsSheet(page).locator('.sheet-subtitle')).toHaveText('Test Author · On this device');

  await sheetRow(page, BOOK_ACTIONS.evict).click();
  await expect(confirmDialog(page)).toHaveCount(0);
  await expect(bookActionsSheet(page)).toHaveCount(0);
  await expect(libraryRow(page)).toHaveAccessibleName(notOnDevice);
  await expect(libraryRow(page)).toBeFocused();
  await expect(page.locator('[data-lifecycle-status]')).toHaveText('Downloaded copy removed from this device.');
  expect(await commandCount(page, 'evict_sync_content')).toBe(1);
  for (const command of REMOTE_COMMANDS) expect(await commandCount(page, command)).toBe(0);

  // The same book's sheet now says where it is and no longer offers the eviction.
  await openBookActions(page, libraryRow(page));
  await expect(bookActionsSheet(page).locator('.sheet-subtitle')).toHaveText('Test Author · Not on this device');
  await expect(sheetRow(page, BOOK_ACTIONS.evict)).toHaveCount(0);
  expect(external).toEqual([]);
});

test('Remove from library in the sheet asks by name, Cancel changes nothing, and confirming hides the card and lists it for Restore', async ({ page }) => {
  const external = await watchExternalRequests(page);
  await installNativeMock(page, observedOptions());
  await page.goto('/');
  await loadRowActions(page);
  await openBookActions(page, libraryRow(page));
  await sheetRow(page, BOOK_ACTIONS.remove).click();
  await expect(confirmDialog(page)).toHaveAccessibleName('Remove “Minima Fixture” from the library on all devices?');
  await expect(confirmButton(page, BOOK_ACTIONS.cancel)).toBeFocused();

  await confirmButton(page, BOOK_ACTIONS.cancel).click();
  await expect(confirmDialog(page)).toHaveCount(0);
  await expect(bookActionsSheet(page)).toBeVisible();
  await expect(sheetRow(page, BOOK_ACTIONS.remove)).toBeFocused();
  expect(await commandCount(page, 'remove_sync_publication')).toBe(0);

  await sheetRow(page, BOOK_ACTIONS.remove).click();
  await confirmButton(page, BOOK_ACTIONS.removeConfirm).click();
  await expect(confirmDialog(page)).toHaveCount(0);
  await expect(bookActionsSheet(page)).toHaveCount(0);
  await expect(libraryRow(page)).toHaveCount(0);
  await expect(page.locator('[data-lifecycle-status]')).toBeVisible();
  // The focus lands on a control that is still there, never on the card that left.
  await expect.poll(() => page.evaluate(() => document.activeElement !== null && document.activeElement !== document.body && document.activeElement.isConnected)).toBe(true);
  expect(await commandCount(page, 'remove_sync_publication')).toBe(1);
  for (const command of REMOTE_COMMANDS) expect(await commandCount(page, command)).toBe(0);
  expect((await nativeCommands(page)).filter(command => /delete|remove_remote/i.test(command))).toEqual([]);

  await openRemovedBooks(page);
  const listed = removedBookRows(page).filter({ hasText: 'Minima Fixture' });
  await expect(listed).toHaveCount(1);
  await expect(listed.getByRole('button', { name: SETTINGS.restore, exact: true })).toBeVisible();
  expect(external).toEqual([]);
});

test('a card that is not on this device is removed through the journal alone and listed for Restore', async ({ page }) => {
  const external = await watchExternalRequests(page);
  await installNativeMock(page, { operations: [{ id: OPERATION, bookId: FINGERPRINT, parents: [], value: METADATA }] });
  await page.goto('/');
  await expect(libraryRow(page)).toHaveAccessibleName(notOnDevice);
  await loadRowActions(page);
  await openBookActions(page, libraryRow(page));
  await expect(bookActionsSheet(page).locator('.sheet-subtitle')).toHaveText('Test Author · Not on this device');
  await expect(sheetRows(page)).toHaveText([BOOK_ACTIONS.finish, BOOK_ACTIONS.remove]);
  await sheetRow(page, BOOK_ACTIONS.remove).click();
  await expect(confirmDialog(page)).toHaveAccessibleName('Remove “Minima Fixture” from the library on all devices?');
  await confirmButton(page, BOOK_ACTIONS.removeConfirm).click();
  await expect(libraryRow(page)).toHaveCount(0);
  expect(await commandCount(page, 'remove_sync_publication')).toBe(1);
  // Nothing was installed, read or sent: the removal is one tombstone in the journal.
  for (const command of [...REMOTE_COMMANDS, 'install_sync_content', 'read_publication_v2']) expect(await commandCount(page, command), command).toBe(0);
  expect((await nativeCommands(page)).filter(command => /delete|remove_remote/i.test(command))).toEqual([]);

  await openRemovedBooks(page);
  const listed = removedBookRows(page).filter({ hasText: 'Minima Fixture' });
  await expect(listed).toHaveCount(1);
  await expect(listed.getByRole('button', { name: SETTINGS.restore, exact: true })).toBeVisible();
  expect(external).toEqual([]);
});

test('native mock answers local import and note file commands with typed shapes only', async ({ page }) => {
  await installNativeMock(page);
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
