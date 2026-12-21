/* SPDX-License-Identifier: MPL-2.0 */
import { test, expect, type Page } from '@playwright/test';
import { zipSync, strToU8 } from 'fflate';

/** The full synchronization status sits behind the header's sync icon (bible §6.6): open it once. */
async function openSyncPanel(page: Page) {
  const trigger = page.getByRole('button', { name: 'Synchronization', exact: true });
  if ((await trigger.getAttribute('aria-expanded')) !== 'true') await trigger.click();
  await expect(page.locator('section[aria-label="Synchronization settings"]')).toBeVisible();
}


/**
 * A minimal publication used by the reader branch. The library mock stores it as
 * the stored book, so opening a book exercises the real reader surface without a
 * live provider or a real file system.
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

/** A listed publication with a declared PNG cover, which the catalogue run has to shrink. */
const remoteFixture = () =>
  Buffer.from(
    zipSync({
      mimetype: [strToU8('application/epub+zip'), { level: 0 }],
      'META-INF/container.xml': strToU8(
        '<container xmlns="urn:oasis:names:tc:opendocument:xmlns:container" version="1.0"><rootfiles><rootfile full-path="book.opf" media-type="application/oebps-package+xml"/></rootfiles></container>',
      ),
      'book.opf': strToU8(
        '<package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="id"><metadata xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:identifier id="id">urn:uuid:minima-found</dc:identifier><dc:title>Found Fixture</dc:title><dc:language>en</dc:language></metadata><manifest><item id="cover" href="cover.png" media-type="image/png" properties="cover-image"/><item id="one" href="one.xhtml" media-type="application/xhtml+xml"/></manifest><spine><itemref idref="one"/></spine></package>',
      ),
      'cover.png': Buffer.from(
        'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==',
        'base64',
      ),
      'one.xhtml': strToU8('<html xmlns="http://www.w3.org/1999/xhtml"><head><title>One</title></head><body><p>Found.</p></body></html>'),
    }),
  );

const DESTINATION = 'https://dav.example.test/books';
const CONFIGURATION_ID = 'configuration-1';
const BOOK = { id: 'a'.repeat(64), title: 'Minima Fixture', author: 'Test Author', filename: 'fixture.epub' };
const CATEGORIES = [
  'library-metadata',
  'highlights-and-notes',
  'per-device-progress',
  'referenced-epub-files',
  'remote-library-discovery',
];

type MockOptions = {
  /** How many pending snapshots the foreground capture may drain. */
  pendingBudget?: number;
  /** The provider reply is held until the test releases it. */
  gateProvider?: boolean;
  /** The book import is held at the native store until the test releases it. */
  gateImport?: boolean;
  providerFailure?: 'offline' | 'error' | 'conflict';
  /** A completion recorded for the current configuration before this session. */
  lastSuccess?: { scope: { configurationId: string; kind: string; destination: string }; completedAt: string } | null;
  /** The native admission watermark a restart inherits. */
  admissionWatermark?: string;
  /** The stored provider row; null means no setup at all. */
  provider?: Record<string, unknown> | null;
  /** The recorded destination consent. */
  consent?: Record<string, unknown> | null;
  /** The answer of the folder listing; absent means a complete listing. */
  listing?: 'offline' | 'bound';
  /** EPUB files the listing leaves waiting for their title and cover. */
  remoteFiles?: number;
  /** The first read of a listed file is held until the test releases it. */
  gateRead?: boolean;
};

/**
 * Installs the native mock. It answers only the commands the library reaches and
 * throws on every other one, so an unexpected synchronization command fails the
 * test instead of passing silently.
 */
async function installNativeForegroundMock(page: Page, options: MockOptions = {}) {
  await page.addInitScript(
    ({ options, fixtureBase64, remoteBase64, book, destination, configurationId, categories }) => {
      const commands: string[] = [];
      (window as unknown as { __minimaCommands: string[] }).__minimaCommands = commands;

      const base64 = (value: string): ArrayBuffer => {
        const binary = atob(value);
        const bytes = new Uint8Array(binary.length);
        for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index);
        return bytes.buffer;
      };

      const watermark = options.admissionWatermark ?? '0';
      const provider =
        options.provider === undefined
          ? {
              kind: 'webdav',
              destination,
              verification: 'verified',
              active: true,
              appKey: null,
              webdavAuthMode: 'basic',
              credentialPresent: true,
            }
          : options.provider;
      const consent =
        options.consent === undefined
          ? { destination, disclosureVersion: 3, categories }
          : options.consent;

      let revision = 1;
      let documentText = JSON.stringify({
        version: 1,
        deviceId: '00000000-0000-4000-8000-000000000001',
        observed: {},
        journal: { version: 1, operations: [] },
      });
      let runActive = false;
      let pendingBudget = options.pendingBudget ?? 0;
      let providerReleased = false;
      let providerRelease: (() => void) | null = null;
      let importReleased = false;
      let importRelease: (() => void) | null = null;
      let readerLease: string | null = null;
      let readingState: unknown = null;
      let listed = false;
      let currentProvider = provider;
      let readReleased = false;
      let readRelease: (() => void) | null = null;
      /** What the catalogue run recorded, which is what the shelf then lists. */
      const recorded: { path: string; revision: string; metadata: unknown; thumbnail: { mime: string } | null }[] = [];
      (window as unknown as { __minimaRecorded: typeof recorded }).__minimaRecorded = recorded;
      const remoteSize = remoteBase64 ? atob(remoteBase64).length : 0;

      const providerGate = async () => {
        if (!options.gateProvider || providerReleased) return;
        await new Promise<void>(resolve => {
          providerRelease = resolve;
        });
      };

      const importGate = async () => {
        if (!options.gateImport || importReleased) return;
        await new Promise<void>(resolve => {
          importRelease = resolve;
        });
      };

      Object.assign(window, {
        __minimaReleaseProvider: () => {
          providerReleased = true;
          providerRelease?.();
          providerRelease = null;
        },
        __minimaReleaseImport: () => {
          importReleased = true;
          importRelease?.();
          importRelease = null;
        },
        isTauri: true,
        __minimaReleaseRead: () => {
          readReleased = true;
          readRelease?.();
          readRelease = null;
        },
        __TAURI_INTERNALS__: {
          transformCallback: () => 0,
          invoke: async (command: string, args: Record<string, unknown> = {}) => {
            commands.push(command);
            switch (command) {
              case 'list_materialization_catalog':
                // Nothing on this device to project after a converged run.
                return { revision, pendingCapture: false, items: [] };
              case 'list_reading_marks': return { items: [] };
              case 'list_library':
                return [book];
              case 'supports_obsidian_file_export':
                return false;
              case 'acquire_book_lease': {
                const input = args.input as { bookId: string; mode: string };
                if (input.bookId !== book.id || input.mode !== 'reader') {
                  throw new Error('Unexpected book lease request');
                }
                if (readerLease !== null) return { kind: 'deferred', reason: 'reader-busy' };
                readerLease = crypto.randomUUID();
                return { kind: 'acquired', leaseId: readerLease };
              }
              case 'release_book_lease': {
                const input = args.input as { bookId: string; leaseId: string };
                if (input.bookId !== book.id || input.leaseId !== readerLease) {
                  throw new Error('Invalid book lease release');
                }
                readerLease = null;
                return { released: true };
              }
              case 'read_publication_v2':
              case 'read_reading_state_v2': {
                const input = args.input as { bookId: string };
                if (input.bookId !== book.id) throw new Error('Unexpected book read');
                return command === 'read_publication_v2' ? base64(fixtureBase64) : readingState;
              }
              case 'write_leased_reading_state': {
                const input = args.input as { leaseId: string; state: { id: string } };
                if (readerLease === null || input.leaseId !== readerLease || input.state.id !== book.id) {
                  throw new Error('Invalid leased state write');
                }
                readingState = input.state;
                return { saved: true };
              }
              case 'read_publication':
                return base64(fixtureBase64);
              case 'read_sync_settings':
                return {
                  secureStorage: 'available',
                  provider: currentProvider,
                  consent,
                  lastSuccess: options.lastSuccess ?? null,
                  admissionWatermark: watermark,
                };
              case 'acquire_sync_session': {
                const input = args.input as { requestId: string };
                // A restart inherits the native watermark: an identifier at or below it
                // may never create a new admission.
                if (BigInt(input.requestId) <= BigInt(watermark)) {
                  throw { code: 'stale-session', message: 'stale admission' };
                }
                runActive = true;
                return {
                  requestId: input.requestId,
                  runId: 'run-1',
                  provider: { kind: 'webdav', session: 1, destination },
                  scope: { configurationId, kind: 'webdav', destination },
                  lastSuccess: null,
                };
              }
              case 'cancel_sync_run':
                return { cancelRequested: true };
              case 'finish_sync_run': {
                runActive = false;
                const input = args.input as { terminal: string };
                if (input.terminal === 'reconciled') {
                  return {
                    terminal: 'reconciled',
                    lastSuccess: {
                      scope: { configurationId, kind: 'webdav', destination },
                      completedAt: '2026-01-02T03:04:05Z',
                    },
                  };
                }
                return { terminal: input.terminal };
              }
              case 'read_sync_snapshot': {
                const includePending = args.includePending === true;
                const pending =
                  includePending && runActive && pendingBudget > 0
                    ? {
                        sequence: 1,
                        kind: 'state',
                        bookId: book.id,
                        payload: JSON.stringify({
                          id: book.id,
                          cfi: '/6/4',
                          wordsPerMinute: 250,
                          highlights: [],
                        }),
                        capturedAt: '2026-01-01T00:00:00Z',
                      }
                    : null;
                if (pending) pendingBudget -= 1;
                return { revision, document: documentText, pending };
              }
              case 'commit_sync_snapshot': {
                if (args.revision !== revision) return false;
                documentText = String(args.document);
                revision += 1;
                return true;
              }
              case 'sync_provider_request': {
                if (options.providerFailure === 'offline') {
                  throw { code: 'offline', message: 'provider unreachable' };
                }
                const request = args.request as { method: string };
                if (request.method === 'GET') {
                  await providerGate();
                  if (options.providerFailure === 'error') {
                    return { status: 500, headers: {}, body: 'provider failure' };
                  }
                  return { status: 404, headers: {}, body: '' };
                }
                if (options.providerFailure === 'conflict') {
                  return { status: 412, headers: {}, body: '' };
                }
                return { status: 201, headers: {}, body: '' };
              }
              case 'import_local_publication': {
                await importGate();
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
                if (options.listing === 'offline') throw { code: 'offline', message: 'offline' };
                listed = true;
                return {
                  status: options.listing === 'bound' ? 'bound-reached' : 'complete',
                  added: options.remoteFiles ?? 0, changed: 0, removed: 0,
                  pendingExtraction: options.remoteFiles ?? 0,
                };
              case 'list_remote_files':
                return args.status === 'pending'
                  ? Array.from({ length: options.remoteFiles ?? 0 }, (_, index) => ({
                      path: `found-${index}.epub`, revision: `r${index}`, size: remoteSize, status: 'pending',
                    }))
                  : [];
              case 'read_remote_range':
                return { status: 'whole-body' };
              case 'download_remote_file':
                if (options.gateRead && !readReleased) {
                  await new Promise<void>(resolve => { readRelease = resolve; });
                }
                return { size: remoteSize, sha256: '0'.repeat(64), bytes: remoteBase64 };
              case 'link_remote_file':
                return { status: 'no-catalog-book' };
              case 'record_remote_metadata': {
                recorded.push(args as unknown as (typeof recorded)[number]);
                return null;
              }
              case 'list_remote_shelf':
                return {
                  scope: listed && currentProvider?.active ? 'current' : 'not-current',
                  rows: listed && currentProvider?.active
                    ? recorded.map(row => ({
                        path: row.path, revision: row.revision, size: remoteSize, status: 'ready',
                        metadata: row.metadata, thumbnail: row.thumbnail !== null,
                      }))
                    : [],
                  unread: listed ? (options.remoteFiles ?? 0) - recorded.length : 0,
                  listingComplete: listed,
                };
              case 'read_remote_thumbnail':
                return recorded.find(row => row.path === args.path)?.thumbnail ?? null;
              case 'disconnect_sync_provider':
                currentProvider = { ...currentProvider, active: false, credentialPresent: false, webdavAuthMode: null };
                return {
                  secureStorage: 'available', provider: currentProvider, consent: null,
                  lastSuccess: null, admissionWatermark: watermark,
                };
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
          },
        },
      });
    },
    {
      options,
      fixtureBase64: fixture().toString('base64'),
      remoteBase64: options.remoteFiles ? remoteFixture().toString('base64') : '',
      book: BOOK,
      destination: DESTINATION,
      configurationId: CONFIGURATION_ID,
      categories: CATEGORIES,
    },
  );
}

/**
 * The browser preview is not a Tauri host: the internals exist only to count the
 * commands the surface must never make.
 */
async function installPreviewCounter(page: Page) {
  await page.addInitScript(() => {
    const commands: string[] = [];
    (window as unknown as { __minimaCommands: string[] }).__minimaCommands = commands;
    Object.assign(window, {
      __TAURI_INTERNALS__: {
        transformCallback: () => 0,
        invoke: async (command: string) => {
          commands.push(command);
          return null;
        },
      },
    });
  });
}

function nativeCommands(page: Page): Promise<string[]> {
  return page.evaluate(() => (window as unknown as { __minimaCommands: string[] }).__minimaCommands);
}

async function commandCount(page: Page, command: string): Promise<number> {
  return (await nativeCommands(page)).filter(name => name === command).length;
}

/** The live region of the synchronization status surface. */
function statusRegion(page: Page) {
  return page.locator('section[aria-label="Synchronization status"] [role="status"]');
}

/** The library entry that opens the stored book. */
function bookEntry(page: Page) {
  return page.getByRole('button', { name: /Minima Fixture/ });
}

test.describe('foreground synchronization session', () => {
  test('the library owns one run that survives the settings surface and reports three separate outcomes', async ({
    page,
  }) => {
    await installNativeForegroundMock(page, { pendingBudget: 130, gateProvider: true });
    await page.goto('/');
    await openSyncPanel(page);

    const region = statusRegion(page);
    await expect(region).toHaveAttribute('data-sync-state', 'idle');
    await expect(page.getByRole('button', { name: 'Synchronize now', exact: true })).toBeEnabled();

    await page.getByRole('button', { name: 'Synchronize now', exact: true }).click();
    await expect(region).toHaveAttribute('data-sync-state', 'synchronizing');
    await expect(page.getByRole('button', { name: 'Cancel synchronization', exact: true })).toBeVisible();

    // A duplicate start coalesces onto the admitted run: one acquisition, one cycle.
    await page.getByRole('button', { name: 'Synchronize now', exact: true }).click();
    expect(await commandCount(page, 'acquire_sync_session')).toBe(1);

    // Closing and reopening the panel behind the sync icon neither cancels nor restarts the run.
    const settings = page.locator('section[aria-label="Synchronization settings"]');
    await settings.getByRole('button', { name: 'Close', exact: true }).click();
    await expect(settings.getByRole('button', { name: 'Close', exact: true })).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'Synchronization', exact: true })).toBeFocused();
    await expect(page.locator('#sync-line')).toHaveText('Syncing…');
    // The icon says the same in a shape, not in colour alone (bible §1, §5).
    await expect(page.getByRole('button', { name: 'Synchronization', exact: true })).toHaveAttribute('data-sync-mark', 'syncing');
    await expect(page.getByRole('button', { name: 'Synchronization', exact: true }).locator('path')).toHaveCount(2);
    await openSyncPanel(page);
    await expect(region).toHaveAttribute('data-sync-state', 'synchronizing');
    expect(await commandCount(page, 'acquire_sync_session')).toBe(1);

    // The provider reply settles the run and the three outcomes stay separate.
    await page.evaluate(() =>
      (window as unknown as { __minimaReleaseProvider: () => void }).__minimaReleaseProvider(),
    );
    await expect(region).toHaveAttribute('data-sync-state', 'idle');
    await expect(page.getByRole('button', { name: 'Synchronization', exact: true })).toHaveAttribute('data-sync-mark', 'synced');
    await expect(page.locator('[data-sync-outcome="journal"]')).toHaveText('Synchronized (journal only)');
    await expect(page.locator('[data-sync-outcome="content"]')).toHaveText(
      'New references verified only (0 objects)',
    );
    await expect(page.locator('[data-sync-outcome="application"]')).toHaveText('Not applied');
    await expect(page.locator('[data-sync-last-success]')).toContainText(DESTINATION);
    await expect(page.locator('[data-sync-last-success]')).toContainText(
      'journal synchronized; book files and reading state not verified',
    );

    // One acquisition, one finalization, and no materialization command.
    expect(await commandCount(page, 'acquire_sync_session')).toBe(1);
    expect(await commandCount(page, 'finish_sync_run')).toBe(1);
    const commands = await nativeCommands(page);
    for (const forbidden of [
      'insert_sync_book',
      'apply_sync_book_metadata',
      'apply_sync_highlights',
      'resolve_sync_book_conflict',
      'resolve_sync_remote_book_conflict',
      'sync_provider_binary',
    ]) {
      expect(commands).not.toContain(forbidden);
    }
  });

  test('a foreground cancellation is a separate action that settles without a success', async ({ page }) => {
    await installNativeForegroundMock(page, { pendingBudget: 130, gateProvider: true });
    await page.goto('/');
    await openSyncPanel(page);

    const region = statusRegion(page);
    await page.getByRole('button', { name: 'Synchronize now', exact: true }).click();
    await expect(region).toHaveAttribute('data-sync-state', 'synchronizing');

    // The cancellation is the foreground action, not the provider authorization one.
    await page.getByRole('button', { name: 'Cancel synchronization', exact: true }).click();
    await expect(page.locator('[data-sync-detail="cancel-pending"]')).toBeVisible();
    await expect(region).toHaveAttribute('data-sync-state', 'synchronizing');

    // The in-flight provider work settles; the run reports a cancellation, never a success.
    await page.evaluate(() =>
      (window as unknown as { __minimaReleaseProvider: () => void }).__minimaReleaseProvider(),
    );
    await expect(page.locator('[data-sync-detail="cancelled"]')).toBeVisible();
    await expect(region).toHaveAttribute('data-sync-state', 'idle');
    await expect(page.locator('[data-sync-last-success]')).toHaveCount(0);
    expect(await commandCount(page, 'cancel_sync_run')).toBe(1);
    expect(await commandCount(page, 'finish_sync_run')).toBe(1);
  });

  test('the reader contains no synchronization surface and the library observes the same run', async ({
    page,
  }) => {
    await installNativeForegroundMock(page, { pendingBudget: 130, gateProvider: true });
    await page.goto('/');
    await openSyncPanel(page);

    const region = statusRegion(page);
    await page.getByRole('button', { name: 'Synchronize now', exact: true }).click();
    await expect(region).toHaveAttribute('data-sync-state', 'synchronizing');
    expect(await commandCount(page, 'acquire_sync_session')).toBe(1);

    // The stored book opens while the run is still admitted.
    await bookEntry(page).click();
    const chapterStatus = page.getByRole('button', { name: /(min left in chapter|End of chapter|Chapter time unavailable)/ });
    await expect(chapterStatus).toContainText('min left in chapter', { timeout: 20000 });

    const reader = page.locator('section[aria-label="Reader"]');
    await expect(reader).toBeVisible();
    await expect(reader.locator('[data-sync-state]')).toHaveCount(0);
    await expect(reader.getByRole('button', { name: 'Synchronize now', exact: true })).toHaveCount(0);
    await expect(reader.getByRole('button', { name: 'Cancel synchronization', exact: true })).toHaveCount(0);
    // The run is still admitted: nothing settled while the reader was open.
    expect(await commandCount(page, 'finish_sync_run')).toBe(0);

    // The reading controls are hidden by default: reveal them before leaving the reader.
    await page.getByRole('button', { name: 'Reading controls', exact: true }).press('Enter');
    const libraryButton = page.getByRole('button', { name: 'Library', exact: true });
    await expect(libraryButton).toBeEnabled({ timeout: 20000 });
    await libraryButton.click();
    await openSyncPanel(page);
    await expect(page.locator('section[aria-label="Synchronization status"]')).toBeVisible();

    // The library observes the same run, not a restarted one.
    await expect(region).toHaveAttribute('data-sync-state', 'synchronizing');
    expect(await commandCount(page, 'acquire_sync_session')).toBe(1);
    expect(await commandCount(page, 'finish_sync_run')).toBe(0);

    // The provider reply settles that run and the outcome is reported once.
    await page.evaluate(() =>
      (window as unknown as { __minimaReleaseProvider: () => void }).__minimaReleaseProvider(),
    );
    await expect(page.locator('[data-sync-outcome="journal"]')).toHaveText('Synchronized (journal only)');
    await expect(page.locator('[data-sync-outcome="application"]')).toHaveText('Not applied');
    await expect(region).toHaveAttribute('data-sync-state', 'idle');
    expect(await commandCount(page, 'acquire_sync_session')).toBe(1);
    expect(await commandCount(page, 'finish_sync_run')).toBe(1);
  });

  test('a busy book import does not change the foreground action', async ({ page }) => {
    await installNativeForegroundMock(page, { gateImport: true });
    await page.goto('/');
    await openSyncPanel(page);

    const action = page.getByRole('button', { name: 'Synchronize now', exact: true });
    await expect(action).toBeEnabled();
    await page
      .locator('input[type="file"]')
      .setInputFiles({ name: 'fixture.epub', mimeType: 'application/epub+zip', buffer: fixture() });

    // The import is held at the native store, so the library is busy.
    await expect(page.getByRole('button', { name: 'Import EPUB', exact: true })).toBeDisabled();
    await expect(action).toBeEnabled();
    await expect(statusRegion(page)).toHaveAttribute('data-sync-state', 'idle');

    await page.evaluate(() =>
      (window as unknown as { __minimaReleaseImport: () => void }).__minimaReleaseImport(),
    );
  });

  test('a persisted completion of the current configuration is shown as history and the restart watermark is honoured', async ({
    page,
  }) => {
    await installNativeForegroundMock(page, {
      admissionWatermark: '7',
      lastSuccess: {
        scope: { configurationId: CONFIGURATION_ID, kind: 'webdav', destination: DESTINATION },
        completedAt: '2026-01-02T03:04:05Z',
      },
    });
    await page.goto('/');
    await openSyncPanel(page);

    await expect(page.locator('[data-sync-last-success]')).toContainText(DESTINATION);
    await expect(page.locator('[data-sync-last-success]')).toContainText(
      'journal synchronized; book files and reading state not verified',
    );
    // The history costs no provider traffic and starts no run.
    expect(await nativeCommands(page)).not.toContain('acquire_sync_session');
    expect(await nativeCommands(page)).not.toContain('sync_provider_request');

    // The admission correlation continues above the inherited watermark: the mock
    // refuses any identifier at or below it.
    await page.getByRole('button', { name: 'Synchronize now', exact: true }).click();
    await expect(page.locator('[data-sync-outcome="journal"]')).toHaveText('Synchronized (journal only)');
    await expect(statusRegion(page)).toHaveAttribute('data-sync-state', 'idle');
    expect(await commandCount(page, 'acquire_sync_session')).toBe(1);
  });

  test('an unreachable provider renders the offline state with its fixed sentence', async ({ page }) => {
    await installNativeForegroundMock(page, { pendingBudget: 130, providerFailure: 'offline' });
    await page.goto('/');
    await openSyncPanel(page);

    await page.getByRole('button', { name: 'Synchronize now', exact: true }).click();
    await expect(statusRegion(page)).toHaveAttribute('data-sync-state', 'offline');
    await expect(page.locator('#sync-status-reason')).toContainText(
      'The provider is unreachable; check the connection and retry, and offline reading remains available.',
    );
    await expect(page.locator('[data-sync-outcome="application"]')).toHaveText('Not applied');
  });

  test('a contended journal renders the conflict state and no success time', async ({ page }) => {
    await installNativeForegroundMock(page, { pendingBudget: 130, providerFailure: 'conflict' });
    await page.goto('/');
    await openSyncPanel(page);

    await page.getByRole('button', { name: 'Synchronize now', exact: true }).click();
    await expect(statusRegion(page)).toHaveAttribute('data-sync-state', 'conflict');
    await expect(page.locator('#sync-status-reason')).toContainText(
      'The remote journal changed during synchronization; review the conflict and retry.',
    );
    await expect(page.locator('[data-sync-last-success]')).toHaveCount(0);
  });

  test('an unclassified provider failure renders the error state', async ({ page }) => {
    await installNativeForegroundMock(page, { pendingBudget: 130, providerFailure: 'error' });
    await page.goto('/');
    await openSyncPanel(page);

    await page.getByRole('button', { name: 'Synchronize now', exact: true }).click();
    await expect(statusRegion(page)).toHaveAttribute('data-sync-state', 'error');
    await expect(page.locator('#sync-status-reason')).toContainText(
      'The provider request failed; check the connection and retry.',
    );
  });

  test('a retained inactive configuration is disabled with its own reason', async ({ page }) => {
    await installNativeForegroundMock(page, {
      provider: {
        kind: 'webdav',
        destination: DESTINATION,
        verification: 'verified',
        active: false,
        appKey: null,
        webdavAuthMode: 'basic',
        credentialPresent: true,
      },
    });
    await page.goto('/');
    await openSyncPanel(page);

    await expect(statusRegion(page)).toHaveAttribute('data-sync-state', 'disabled');
    await expect(page.locator('#sync-status-reason')).toContainText(
      'The provider is disconnected; connect it before syncing.',
    );
    await expect(page.getByRole('button', { name: 'Synchronize now', exact: true })).toBeDisabled();
  });

  test('the browser preview discloses the native requirement and invokes no synchronization command', async ({
    page,
  }) => {
    await installPreviewCounter(page);
    await page.goto('/');
    await openSyncPanel(page);

    await expect(statusRegion(page)).toHaveAttribute('data-sync-state', 'disabled');
    await expect(page.locator('#sync-status-reason')).toContainText(
      'Synchronization is unavailable in this runtime; no provider request was sent.',
    );
    expect(await nativeCommands(page)).toEqual([]);
  });
});

test.describe('folder listing and titles', () => {
  const REMOTE_READS = ['discover_remote_files', 'list_remote_files', 'read_remote_range', 'download_remote_file'];
  const synchronize = (page: Page) => page.getByRole('button', { name: 'Synchronize now', exact: true });
  const folderStatus = (page: Page) => page.locator('[data-sync-folder]');
  const readingRow = (page: Page) => page.locator('[data-sync-folder-row="reading"]');
  const releaseRead = (page: Page) =>
    page.evaluate(() => (window as unknown as { __minimaReleaseRead: () => void }).__minimaReleaseRead());

  test('Synchronize now lists, publishes and then reads; starting and browsing do none of it', async ({ page }) => {
    await installNativeForegroundMock(page, { remoteFiles: 1 });
    await page.goto('/');
    await expect(bookEntry(page)).toBeVisible();
    await page.getByRole('button', { name: 'View', exact: true }).click();
    await page.keyboard.press('Escape');
    await openSyncPanel(page);
    await expect(synchronize(page)).toBeEnabled();
    for (const command of REMOTE_READS) expect(await commandCount(page, command)).toBe(0);

    await synchronize(page).click();
    await expect(folderStatus(page)).toContainText('Sync folder');
    await expect(folderStatus(page)).toContainText('Checked');
    // The shelf is reloaded per recorded file, so the found book appears with its cover.
    const found = page.locator('.library-row .book').filter({ hasText: 'Found Fixture' });
    await expect(found).toBeVisible();
    await expect(found.locator('img')).toBeVisible();
    await expect(readingRow(page)).toHaveCount(0);

    const commands = await nativeCommands(page);
    const order = ['discover_remote_files', 'finish_sync_run', 'download_remote_file', 'record_remote_metadata']
      .map(command => commands.indexOf(command));
    expect(order.every(index => index >= 0)).toBe(true);
    expect(order).toEqual([...order].sort((a, b) => a - b));
    const mime = await page.evaluate(() =>
      (window as unknown as { __minimaRecorded: { thumbnail: { mime: string } | null }[] }).__minimaRecorded[0].thumbnail?.mime,
    );
    expect(mime).toBe('image/jpeg');
  });

  test('the reading phase is text in a live region and a second tap starts no second run', async ({ page }) => {
    await installNativeForegroundMock(page, { remoteFiles: 2, gateRead: true });
    await page.goto('/');
    await openSyncPanel(page);
    await synchronize(page).click();
    await expect(readingRow(page)).toHaveText(/Titles and covers\s*Reading titles and covers: 0 of 2/);
    await expect(folderStatus(page)).toHaveAttribute('aria-live', 'polite');
    await expect(page.locator('section[aria-label="Synchronization status"]').locator('progress, [role="progressbar"]')).toHaveCount(0);

    await synchronize(page).click();
    await releaseRead(page);
    await expect(readingRow(page)).toHaveCount(0);
    expect(await commandCount(page, 'discover_remote_files')).toBe(1);
    expect(await commandCount(page, 'acquire_sync_session')).toBe(1);
    expect(await commandCount(page, 'record_remote_metadata')).toBe(2);
  });

  test('a listing that fails offline leaves the sync outcomes and says to synchronize again', async ({ page }) => {
    await installNativeForegroundMock(page, { listing: 'offline' });
    await page.goto('/');
    await openSyncPanel(page);
    await synchronize(page).click();
    await expect(page.locator('[data-sync-outcome="journal"]')).toHaveText('Synchronized (journal only)');
    await expect(folderStatus(page)).toContainText(
      'The folder couldn’t be listed while offline. Check the connection and synchronize again.',
    );
    expect(await commandCount(page, 'list_remote_files')).toBe(0);
  });

  test('a listing over its bound is a dismissible Banner that stays dismissed', async ({ page }) => {
    await installNativeForegroundMock(page, { listing: 'bound' });
    await page.goto('/');
    await openSyncPanel(page);
    await synchronize(page).click();
    const banner = page.locator('[data-sync-banner]');
    await expect(banner).toHaveRole('status');
    await expect(banner).toContainText('The sync folder holds more books than minima lists; some were left out.');
    const dismiss = banner.getByRole('button', { name: 'Dismiss', exact: true });
    expect((await dismiss.boundingBox())?.height).toBeGreaterThanOrEqual(48);
    await dismiss.click();
    await expect(banner).toHaveCount(0);
    await expect(synchronize(page)).toBeFocused();

    const trigger = page.getByRole('button', { name: 'Synchronization', exact: true });
    await trigger.click();
    await openSyncPanel(page);
    await expect(synchronize(page)).toBeVisible();
    await expect(banner).toHaveCount(0);
  });

  test('disconnecting while titles are read ends the phase without an error', async ({ page }) => {
    await installNativeForegroundMock(page, { remoteFiles: 2, gateRead: true });
    await page.goto('/');
    await openSyncPanel(page);
    await synchronize(page).click();
    await expect(readingRow(page)).toHaveCount(1);

    await page.locator('section[aria-label="Synchronization settings"]')
      .getByRole('button', { name: 'Disconnect', exact: true }).click();
    await releaseRead(page);
    await expect(statusRegion(page)).toHaveAttribute('data-sync-state', 'disabled');
    await expect(readingRow(page)).toHaveCount(0);
    await expect(page.getByRole('alert')).toHaveCount(0);
    // The file in flight is let finish; nothing after it is read.
    expect(await commandCount(page, 'download_remote_file')).toBe(1);
    expect(await commandCount(page, 'disconnect_sync_provider')).toBe(1);
  });
});

test('native mock answers local import and note file commands with typed shapes only', async ({ page }) => {
  await installNativeForegroundMock(page);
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
