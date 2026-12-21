/* SPDX-License-Identifier: MPL-2.0 */
import { test, expect, type Page } from '@playwright/test';

/** The full synchronization status sits behind the header's sync icon (bible §6.6): open it once. */
async function openSyncPanel(page: Page) {
  const trigger = page.getByRole('button', { name: 'Synchronization', exact: true });
  if ((await trigger.getAttribute('aria-expanded')) !== 'true') await trigger.click();
  await expect(page.locator('section[aria-label="Synchronization settings"]')).toBeVisible();
}


/**
 * The library row the native mock exposes. The disconnect case asserts that
 * the library content does not change while the provider is disconnected.
 */
const BOOK = { id: 'a'.repeat(64), title: 'Local title', author: 'Author', filename: 'a.epub' };

/**
 * The exact disclosure tuple native accepts, in its only accepted order. The
 * mock refuses a reordered, resized or mismatched disclosure, so a panel that
 * sends a different one fails the test instead of passing silently.
 */
const CATEGORIES = [
  'library-metadata',
  'highlights-and-notes',
  'per-device-progress',
  'referenced-epub-files',
  'remote-library-discovery',
];

/** The added disclosure sentence of version 3 (bible §10). */
const REUPLOAD_SENTENCE =
  'If a book file you put in the folder disappears, a device that has the book uploads its own copy.';

/** The canonical WebDAV destination the settings panel accepts. */
const DESTINATION = 'https://dav.example.test/books';

/**
 * The foreground commands an explicit action owns. A setup, a reauthorization
 * and a consent never send one of them.
 */
const FOREGROUND_COMMANDS = [
  'acquire_sync_session',
  'cancel_sync_run',
  'finish_sync_run',
  'sync_provider_request',
];

type MockProvider = {
  kind: 'dropbox' | 'webdav';
  destination: string;
  verification: 'unverified' | 'verified' | 'failed';
  active: boolean;
  appKey: string | null;
  webdavAuthMode: 'basic' | 'bearer' | null;
  credentialPresent: boolean;
};

type MockConsent = {
  destination: string;
  disclosureVersion: 3;
  categories: string[];
};

type SyncMockOptions = {
  provider?: MockProvider | null;
  secureStorage?: 'available' | 'unavailable';
  connectError?: string;
  deferConnect?: boolean;
  /** The recorded destination consent; null means no foreground publication approval. */
  consent?: MockConsent | null;
  /** The provider reply of a foreground run is held until the test releases it. */
  gateProvider?: boolean;
  /** The native revokes the row and then reports the credential cleanup failure. */
  disconnectError?: string;
  /** The native disconnect is held until the test releases it. */
  deferDisconnect?: boolean;
};

/** The panel container, addressed by its own accessible name. */
const panel = (page: Page) => page.locator('section[aria-label="Synchronization settings"]');

/** The library entry that opens the panel. */
const trigger = (page: Page) => page.getByRole('button', { name: 'Synchronization', exact: true });

/** The live region of the library synchronization status surface. */
const statusRegion = (page: Page) =>
  page.locator('section[aria-label="Synchronization status"] [role="status"]');

/**
 * Installs the native mock. It answers the settings surface, the foreground
 * ticket and the journal commands the library reaches, and throws on every
 * other command, so a request command or a removed caller scoped command fails
 * the test instead of passing silently.
 *
 * The provider row is retained after a disconnect: the native keeps the setup
 * visible but inactive, clears the credential pointer, the consent and the
 * completion, and never deletes the row.
 */
async function installNativeSyncMock(page: Page, options: SyncMockOptions = {}) {
  await page.addInitScript(
    ({ options, book, categories }) => {
      const commands: string[] = [];
      (window as unknown as { __minimaCommands: string[] }).__minimaCommands = commands;
      const finishTerminals: string[] = [];
      (window as unknown as { __minimaFinishTerminals: string[] }).__minimaFinishTerminals = finishTerminals;
      let provider = options.provider ?? null;
      let consent = options.consent ?? null;
      let watermark = 0;
      let pending: { reject: (reason: unknown) => void } | null = null;
      let pendingDisconnect: { resolve: (value: unknown) => void } | null = null;
      let providerReleased = false;
      let providerRelease: (() => void) | null = null;
      let providerRequests = 0;
      let revision = 1;
      let documentText = JSON.stringify({
        version: 1,
        deviceId: '00000000-0000-4000-8000-000000000001',
        observed: {},
        journal: { version: 1, operations: [] },
      });
      const snapshot = () => ({
        secureStorage: options.secureStorage ?? 'available',
        provider,
        consent,
        lastSuccess: null,
        admissionWatermark: String(watermark),
      });
      /**
       * The native revocation: the row is retained but inactive, and the
       * credential pointer, the consent and the completion are cleared.
       */
      const revoke = () => {
        if (provider) {
          provider = { ...provider, active: false, credentialPresent: false, webdavAuthMode: null };
        }
        consent = null;
        return snapshot();
      };
      Object.assign(window, {
        isTauri: true,
        __minimaConsent: null as MockConsent | null,
        __minimaProviderRequests: 0,
        __minimaReleaseProvider: () => {
          providerReleased = true;
          providerRelease?.();
          providerRelease = null;
        },
        __minimaReleaseDisconnect: () => {
          pendingDisconnect?.resolve(revoke());
          pendingDisconnect = null;
        },
        __TAURI_INTERNALS__: {
          transformCallback: () => 0,
          invoke: async (command: string, args: Record<string, unknown> = {}) => {
            commands.push(command);
            switch (command) {
              case 'list_reading_marks': return { items: [] };
              case 'list_library':
                return [book];
              case 'supports_obsidian_file_export':
                return false;
              case 'read_sync_settings':
                return snapshot();
              case 'connect_sync_provider': {
                if (options.connectError) throw { code: options.connectError, message: 'native rejection' };
                if (options.deferConnect) {
                  return await new Promise<unknown>((_resolve, reject) => { pending = { reject }; });
                }
                const input = args.input as {
                  kind: 'dropbox' | 'webdav';
                  destination: string;
                  appKey?: string;
                  consent?: { destination: string; disclosureVersion: number; categories: string[] };
                };
                // Native accepts only the exact disclosure bound to the canonical
                // destination; anything else activates nothing.
                if (input.consent !== undefined) {
                  if (
                    input.consent.disclosureVersion !== 3 ||
                    input.consent.destination !== input.destination ||
                    JSON.stringify(input.consent.categories) !== JSON.stringify(categories)
                  ) {
                    throw { code: 'invalid-request', message: 'the disclosure is not exact' };
                  }
                  consent = {
                    destination: input.consent.destination,
                    disclosureVersion: 3,
                    categories: [...categories],
                  };
                  (window as unknown as { __minimaConsent: MockConsent | null }).__minimaConsent = consent;
                }
                provider = {
                  kind: input.kind,
                  destination: input.destination,
                  verification: 'verified',
                  active: true,
                  appKey: input.appKey ?? null,
                  webdavAuthMode: input.kind === 'webdav' ? 'basic' : null,
                  credentialPresent: input.kind === 'webdav',
                };
                return { kind: input.kind, session: 1, destination: input.destination };
              }
              case 'reauthorize_sync_provider': {
                if (options.connectError) throw { code: options.connectError, message: 'native rejection' };
                // A credential replacement keeps the destination and the recorded
                // consent, but it never invents one: a legacy setup stays without
                // an approval until a fresh consented connect.
                const kind = provider?.kind ?? 'dropbox';
                return { kind, session: 2, destination: provider?.destination ?? '/' };
              }
              case 'cancel_sync_connect': {
                if (pending) {
                  pending.reject({ code: 'cancelled', message: 'The operation was cancelled; nothing was changed.' });
                  pending = null;
                  return { cancelled: true };
                }
                return { cancelled: false };
              }
              case 'disconnect_sync_provider': {
                if (options.deferDisconnect) {
                  return await new Promise<unknown>(resolve => { pendingDisconnect = { resolve }; });
                }
                const revoked = revoke();
                if (options.disconnectError) {
                  // The revocation already happened: the rejection comes from the
                  // credential cleanup that follows it, not from the configuration.
                  throw { code: options.disconnectError, message: 'native rejection' };
                }
                return revoked;
              }
              case 'acquire_sync_session': {
                const input = args.input as { requestId: string };
                // A restart inherits the native watermark: an identifier at or below
                // it may never create a new admission.
                if (BigInt(input.requestId) <= BigInt(watermark)) {
                  throw { code: 'stale-session', message: 'stale admission' };
                }
                watermark = Number(input.requestId);
                const kind = provider?.kind ?? 'webdav';
                const destination = provider?.destination ?? DESTINATION;
                return {
                  requestId: input.requestId,
                  runId: 'run-1',
                  provider: { kind, session: 1, destination },
                  scope: { configurationId: 'configuration-1', kind, destination },
                  lastSuccess: null,
                };
              }
              case 'cancel_sync_run':
                return { cancelRequested: true };
              case 'finish_sync_run': {
                const input = args.input as { terminal: string };
                finishTerminals.push(input.terminal);
                if (input.terminal === 'reconciled') {
                  return {
                    terminal: 'reconciled',
                    lastSuccess: {
                      scope: { configurationId: 'configuration-1', kind: 'webdav', destination: DESTINATION },
                      completedAt: '2026-01-02T03:04:05Z',
                    },
                  };
                }
                return { terminal: input.terminal };
              }
              case 'read_sync_snapshot':
                return { revision, document: documentText, pending: null };
              case 'commit_sync_snapshot':
                if (args.revision !== revision) return false;
                documentText = String(args.document);
                revision += 1;
                return true;
              case 'sync_provider_request': {
                providerRequests += 1;
                (window as unknown as { __minimaProviderRequests: number }).__minimaProviderRequests = providerRequests;
                if (options.gateProvider && !providerReleased) {
                  await new Promise<void>(resolve => { providerRelease = resolve; });
                }
                const request = args.request as { method: string; url: string };
                // The Dropbox journal is downloaded with a POST, and a missing
                // remote journal is a path error rather than a transport failure.
                if (request.url.endsWith('/download')) {
                  return {
                    status: 409,
                    headers: {},
                    body: JSON.stringify({ error: { '.tag': 'path', path: { '.tag': 'not_found' } } }),
                  };
                }
                if (request.url.endsWith('/upload')) {
                  return { status: 200, headers: {}, body: JSON.stringify({ rev: 'revision-1' }) };
                }
                if (request.method === 'GET') {
                  return { status: 404, headers: {}, body: '' };
                }
                return { status: 201, headers: {}, body: '' };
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
          },
        },
      });
    },
    { options, book: BOOK, categories: CATEGORIES },
  );
}

/**
 * The browser preview is not a Tauri host: the internals exist only to count
 * the calls the panel must never make.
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

function finishTerminals(page: Page): Promise<string[]> {
  return page.evaluate(() => (window as unknown as { __minimaFinishTerminals: string[] }).__minimaFinishTerminals);
}

/** The destination consent the native mock recorded. */
function recordedConsent(page: Page): Promise<MockConsent | null> {
  return page.evaluate(
    () =>
      (window as unknown as { __minimaConsent?: MockConsent | null }).__minimaConsent ?? null,
  );
}

/** The provider requests the native mock has received. */
function providerRequests(page: Page): Promise<number> {
  return page.evaluate(
    () => (window as unknown as { __minimaProviderRequests?: number }).__minimaProviderRequests ?? 0,
  );
}

/** Fills the WebDAV fields of the panel with a local-only credential. */
async function fillWebdavFields(page: Page, destination: string) {
  await panel(page).getByLabel('Provider', { exact: true }).selectOption('webdav');
  await panel(page).getByLabel('WebDAV folder', { exact: true }).fill(destination);
  await panel(page).getByLabel('WebDAV user name', { exact: true }).fill('reader');
  await panel(page).getByLabel('WebDAV password', { exact: true }).fill('local-only-password');
}

test.describe('synchronization preview disclosure', () => {
  test('the entry is visible, the panel discloses the native requirement and no credential field or invoke exists', async ({ page }) => {
    const requests: string[] = [];
    page.on('request', request => requests.push(request.url()));
    await installPreviewCounter(page);
    await page.goto('/');

    await expect(trigger(page)).toBeVisible();

    await trigger(page).click();

    await expect(panel(page).getByText('Synchronization requires the native application.')).toBeVisible();
    await expect(panel(page).locator('input')).toHaveCount(0);
    await expect(panel(page).locator('select')).toHaveCount(0);
    await expect(panel(page).locator('input[type=password]')).toHaveCount(0);
    await expect(panel(page).getByRole('button', { name: 'Close', exact: true })).toBeVisible();

    expect(await nativeCommands(page)).toEqual([]);
    const origin = new URL(page.url()).origin;
    expect(requests.filter(url => !url.startsWith(origin))).toEqual([]);
  });
});

test.describe('synchronization invalid input', () => {
  test('an http folder and a folder with a query are refused locally without a native call', async ({ page }) => {
    await installNativeSyncMock(page);
    await page.goto('/');

    await trigger(page).click();

    await panel(page).getByLabel('Provider', { exact: true }).selectOption('webdav');
    await panel(page).getByLabel('WebDAV folder', { exact: true }).fill('http://host/folder');
    await panel(page).getByLabel('WebDAV user name', { exact: true }).fill('reader');
    await panel(page).getByLabel('WebDAV password', { exact: true }).fill('local-only-password');
    await panel(page).getByRole('button', { name: 'Connect', exact: true }).click();
    await expect(panel(page).getByRole('alert')).toContainText(
      'Enter the folder as an HTTPS address with no query, fragment, user name or password.',
    );
    expect(await nativeCommands(page)).not.toContain('connect_sync_provider');

    await panel(page).getByLabel('WebDAV folder', { exact: true }).fill('https://dav.example.test/books?token=1');
    await panel(page).getByRole('button', { name: 'Connect', exact: true }).click();
    await expect(panel(page).getByRole('alert')).toContainText(
      'Enter the folder as an HTTPS address with no query, fragment, user name or password.',
    );
    expect(await nativeCommands(page)).not.toContain('connect_sync_provider');
    await expect(panel(page).getByRole('button', { name: 'Connect', exact: true })).toBeEnabled();
  });
});

test.describe('synchronization sanitized rejection', () => {
  test('a native rejection renders the mapped sentence and leaves no credential in the DOM or in browser storage', async ({ page }) => {
    await installNativeSyncMock(page, { connectError: 'secure-storage-unavailable' });
    await page.goto('/');

    await trigger(page).click();

    await panel(page).getByLabel('Provider', { exact: true }).selectOption('webdav');
    await panel(page).getByLabel('WebDAV folder', { exact: true }).fill('https://dav.example.test/books');
    await panel(page).getByLabel('WebDAV user name', { exact: true }).fill('reader-SENTINEL');
    await panel(page).getByLabel('WebDAV password', { exact: true }).fill('password-SENTINEL');
    await panel(page).getByRole('button', { name: 'Connect', exact: true }).click();

    const alert = panel(page).getByRole('alert');
    await expect(alert).toContainText('This system has no secure credential store; sync is disabled.');
    // The native message is never rendered as it arrives.
    await expect(alert).not.toContainText('native rejection');
    // The panel stays open and its actions are usable again.
    await expect(panel(page).getByRole('button', { name: 'Connect', exact: true })).toBeEnabled();

    // The credential is released with the submit; the folder may stay.
    expect(await panel(page).getByLabel('WebDAV user name', { exact: true }).inputValue()).toBe('');
    expect(await panel(page).getByLabel('WebDAV password', { exact: true }).inputValue()).toBe('');
    const content = await page.content();
    expect(content).not.toContain('SENTINEL');
    const storage = await page.evaluate(() => ({
      local: JSON.stringify(window.localStorage),
      session: JSON.stringify(window.sessionStorage),
    }));
    expect(storage.local).not.toContain('SENTINEL');
    expect(storage.session).not.toContain('SENTINEL');
  });
});

test.describe('synchronization connect and cancel', () => {
  test('the pending connect is announced through the panel status and the cancel settles it', async ({ page }) => {
    await installNativeSyncMock(page, { deferConnect: true });
    await page.goto('/');

    await trigger(page).click();

    await panel(page).getByLabel('Dropbox app key', { exact: true }).fill('demo-app-key');
    await panel(page).getByRole('button', { name: 'Connect', exact: true }).click();
    await expect(panel(page).getByRole('status')).toContainText('Connecting to the provider…');
    await expect(panel(page).getByRole('button', { name: 'Connect', exact: true })).toBeDisabled();

    await panel(page).getByRole('button', { name: 'Cancel', exact: true }).click();

    await expect(panel(page).getByRole('alert')).toContainText('The operation was cancelled; nothing was changed.');
    await expect(panel(page).getByRole('button', { name: 'Connect', exact: true })).toBeEnabled();
    // The authorization cancel is not the foreground cancellation: it never
    // reaches the foreground ticket commands.
    const commands = await nativeCommands(page);
    expect(commands).not.toContain('cancel_sync_run');
    expect(commands).not.toContain('finish_sync_run');
  });

  test('the connected snapshot renders the canonical destination and Escape returns the focus to the trigger', async ({ page }) => {
    await installNativeSyncMock(page);
    await page.goto('/');

    await trigger(page).click();

    await panel(page).getByLabel('Dropbox app key', { exact: true }).fill('demo-app-key');
    await panel(page).getByRole('button', { name: 'Connect', exact: true }).click();

    await expect(panel(page).getByRole('status')).toContainText('Dropbox is connected to / (active).');
    const content = await page.content();
    expect(content).not.toMatch(/refresh[_ ]token|access[_ ]token|authorization:/i);

    await page.keyboard.press('Escape');
    await expect(panel(page).locator('h2')).toHaveCount(0);
    await expect(trigger(page)).toBeVisible();
    await expect(trigger(page)).toBeFocused();
  });
});

test.describe('synchronization retained rows', () => {
  test('the disconnect retains the inactive row, never calls it connected and leaves the library unchanged', async ({ page }) => {
    await installNativeSyncMock(page, {
      provider: {
        kind: 'webdav',
        destination: DESTINATION,
        verification: 'verified',
        active: true,
        appKey: null,
        webdavAuthMode: 'basic',
        credentialPresent: true,
      },
    });
    await page.goto('/');

    await expect(page.getByRole('button', { name: /Local title/ })).toBeVisible();
    await trigger(page).click();

    const status = panel(page).getByRole('status');
    await expect(status).toContainText(`WebDAV is connected to ${DESTINATION} (active).`);

    await panel(page).getByRole('button', { name: 'Disconnect', exact: true }).click();

    // The native retains the row: the setup stays visible but inactive, and it
    // is never described as connected.
    await expect(status).toContainText('inactive');
    await expect(status).not.toContainText('connected');
    await expect(status).toContainText(DESTINATION);
    await expect(panel(page).getByRole('button', { name: 'Disconnect', exact: true })).toHaveCount(0);
    await expect(page.getByRole('button', { name: /Local title/ })).toBeVisible();
  });

  test('an unverified setup and a failed verification render distinct labels', async ({ page }) => {
    await installNativeSyncMock(page, {
      provider: {
        kind: 'dropbox',
        destination: '/',
        verification: 'unverified',
        active: true,
        appKey: 'demo-app-key',
        webdavAuthMode: null,
        credentialPresent: true,
      },
    });
    await page.goto('/');

    await trigger(page).click();

    const status = panel(page).getByRole('status');
    await expect(status).toContainText('not verified');
    await expect(status).not.toContainText('is connected to');
  });

  test('a failed verification renders its own label', async ({ page }) => {
    await installNativeSyncMock(page, {
      provider: {
        kind: 'dropbox',
        destination: '/',
        verification: 'failed',
        active: false,
        appKey: 'demo-app-key',
        webdavAuthMode: null,
        credentialPresent: false,
      },
    });
    await page.goto('/');

    await trigger(page).click();

    const status = panel(page).getByRole('status');
    await expect(status).toContainText('failed verification');
    await expect(status).not.toContainText('is connected to');
  });
});

test.describe('synchronization connected form', () => {
  for (const [kind, shown, hidden] of [
    ['webdav', 'WebDAV folder', 'Dropbox app key'],
    ['dropbox', 'Dropbox app key', 'WebDAV folder'],
  ] as const) {
    test(`with ${kind} connected the form shows the fields of ${kind} only (bible §6.8)`, async ({ page }) => {
      await installNativeSyncMock(page, {
        provider: {
          kind,
          destination: kind === 'webdav' ? DESTINATION : '/',
          verification: 'verified',
          active: true,
          appKey: kind === 'dropbox' ? 'demo-app-key' : null,
          webdavAuthMode: kind === 'webdav' ? 'basic' : null,
          credentialPresent: true,
        },
      });
      await page.goto('/');
      await trigger(page).click();
      await expect(panel(page).getByRole('status')).toContainText('(active)');
      await expect(panel(page).getByLabel('Provider', { exact: true })).toHaveValue(kind);
      await expect(panel(page).getByLabel(shown, { exact: true })).toBeVisible();
      await expect(panel(page).getByLabel(hidden, { exact: true })).toHaveCount(0);
    });
  }
});

test.describe('synchronization switch', () => {
  test('the switch discloses the new destination and the exact categories; declining writes nothing and confirming disconnects before a consented connect', async ({ page }) => {
    await installNativeSyncMock(page, {
      provider: {
        kind: 'dropbox',
        destination: '/',
        verification: 'verified',
        active: true,
        appKey: 'demo-app-key',
        webdavAuthMode: null,
        credentialPresent: true,
      },
    });
    await page.goto('/');

    await trigger(page).click();
    await fillWebdavFields(page, DESTINATION);

    // The switch is an explicit action: it discloses before it writes.
    await panel(page).getByRole('button', { name: 'Switch provider or destination', exact: true }).click();

    const confirmation = panel(page).locator('[data-switch-confirmation]');
    await expect(confirmation).toBeVisible();
    await expect(confirmation.locator('[data-switch-destination]')).toHaveText(DESTINATION);
    const disclosed = await confirmation
      .locator('[data-disclosure-category]')
      .evaluateAll(nodes => nodes.map(node => node.getAttribute('data-disclosure-category')));
    expect(disclosed).toEqual([
      'library-metadata',
      'highlights-and-notes',
      'per-device-progress',
      'referenced-epub-files',
      'remote-library-discovery',
    ]);

    await expect(confirmation.locator('p[data-disclosure-category="remote-library-discovery"]')).toHaveText(
      'It also looks through your sync folder to find EPUB files and keeps their titles and covers on this device.',
    );
    await expect(confirmation.locator('li[data-disclosure-category]')).toHaveCount(4);
    // Its own paragraph, not a sixth category.
    await expect(confirmation.locator('p[data-disclosure-reupload]')).toHaveText(REUPLOAD_SENTENCE);
    await expect(confirmation.locator('[data-disclosure-reupload][data-disclosure-category]')).toHaveCount(0);

    // Declining sends no command and preserves the former setup.
    const before = await nativeCommands(page);
    await panel(page).getByRole('button', { name: 'Keep current setup', exact: true }).click();
    expect(await nativeCommands(page)).toEqual(before);
    await expect(panel(page).locator('[data-switch-confirmation]')).toHaveCount(0);
    await expect(panel(page).getByRole('status')).toContainText('Dropbox is connected to / (active).');

    // Confirming disconnects first and then connects with the disclosure.
    await panel(page).getByRole('button', { name: 'Switch provider or destination', exact: true }).click();
    await panel(page).getByRole('button', { name: 'Confirm switch', exact: true }).click();

    await expect(panel(page).getByRole('status')).toContainText(`WebDAV is connected to ${DESTINATION} (active).`);
    const commands = await nativeCommands(page);
    const disconnect = commands.lastIndexOf('disconnect_sync_provider');
    const connect = commands.lastIndexOf('connect_sync_provider');
    expect(disconnect).toBeGreaterThan(-1);
    expect(connect).toBeGreaterThan(disconnect);
    expect(await recordedConsent(page)).toEqual({
      destination: DESTINATION,
      disclosureVersion: 3,
      categories: CATEGORIES,
    });
  });

  test('the confirmation refuses an unusable destination before it writes anything', async ({ page }) => {
    await installNativeSyncMock(page, {
      provider: {
        kind: 'dropbox',
        destination: '/',
        verification: 'verified',
        active: true,
        appKey: 'demo-app-key',
        webdavAuthMode: null,
        credentialPresent: true,
      },
    });
    await page.goto('/');

    await trigger(page).click();
    await panel(page).getByLabel('Provider', { exact: true }).selectOption('webdav');
    await panel(page).getByLabel('WebDAV folder', { exact: true }).fill('http://host/folder');
    await panel(page).getByLabel('WebDAV user name', { exact: true }).fill('reader');
    await panel(page).getByLabel('WebDAV password', { exact: true }).fill('local-only-password');

    await panel(page).getByRole('button', { name: 'Switch provider or destination', exact: true }).click();

    await expect(panel(page).getByRole('alert')).toContainText(
      'Enter the folder as an HTTPS address with no query, fragment, user name or password.',
    );
    expect(await nativeCommands(page)).not.toContain('connect_sync_provider');
    expect(await nativeCommands(page)).not.toContain('disconnect_sync_provider');
  });
});

test.describe('synchronization consent', () => {
  test('a reauthorization never establishes the missing consent: the foreground action stays disabled until a disconnect and a fresh consented connect', async ({ page }) => {
    await installNativeSyncMock(page, {
      provider: {
        kind: 'webdav',
        destination: DESTINATION,
        verification: 'verified',
        active: true,
        appKey: null,
        webdavAuthMode: 'basic',
        credentialPresent: true,
      },
      consent: null,
    });
    await page.goto('/');
    await openSyncPanel(page);

    await expect(statusRegion(page)).toHaveAttribute('data-sync-state', 'disabled');
    await expect(page.locator('#sync-status-reason')).toContainText('consent');
    await expect(page.getByRole('button', { name: 'Synchronize now', exact: true })).toBeDisabled();

    await openSyncPanel(page);
    await fillWebdavFields(page, DESTINATION);
    await panel(page).getByRole('button', { name: 'Reauthorize', exact: true }).click();
    await expect(panel(page).getByRole('status')).toContainText(`WebDAV is connected to ${DESTINATION} (active).`);

    // A credential replacement never invents an approval.
    await expect(statusRegion(page)).toHaveAttribute('data-sync-state', 'disabled');
    await expect(page.locator('#sync-status-reason')).toContainText('consent');
    await expect(page.getByRole('button', { name: 'Synchronize now', exact: true })).toBeDisabled();

    // The explicit disconnect and the fresh consented connect enable the action.
    await fillWebdavFields(page, DESTINATION);
    await panel(page).getByRole('button', { name: 'Switch provider or destination', exact: true }).click();
    await panel(page).getByRole('button', { name: 'Confirm switch', exact: true }).click();

    await expect(statusRegion(page)).toHaveAttribute('data-sync-state', 'idle');
    await expect(page.getByRole('button', { name: 'Synchronize now', exact: true })).toBeEnabled();
    expect(await recordedConsent(page)).toEqual({
      destination: DESTINATION,
      disclosureVersion: 3,
      categories: CATEGORIES,
    });
  });
});

test.describe('synchronization disclosure version 3', () => {
  /** The paragraph lies inside a 360 px viewport and nothing of it is cut off. */
  async function expectUnclipped(page: Page, sentence: ReturnType<Page['locator']>) {
    await sentence.scrollIntoViewIfNeeded();
    await expect(sentence).toBeInViewport({ ratio: 1 });
    expect(await sentence.evaluate(node => node.scrollWidth <= node.clientWidth)).toBe(true);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  }

  test('the connect form shows the added sentence unclipped at 360 px and records version 3', async ({ page }) => {
    await page.setViewportSize({ width: 360, height: 640 });
    await installNativeSyncMock(page);
    await page.goto('/');
    await trigger(page).click();
    await fillWebdavFields(page, DESTINATION);

    const disclosure = panel(page).locator('[data-sync-disclosure]');
    const sentence = disclosure.locator('p[data-disclosure-reupload]');
    await expect(sentence).toHaveText(REUPLOAD_SENTENCE);
    await expect(disclosure.locator('[data-disclosure-category]')).toHaveCount(CATEGORIES.length);
    await expect(disclosure.locator('[data-disclosure-reupload][data-disclosure-category]')).toHaveCount(0);
    await expectUnclipped(page, sentence);

    await panel(page).getByRole('button', { name: 'Connect', exact: true }).click();
    await expect(panel(page).getByRole('status')).toContainText('is connected to');
    expect(await recordedConsent(page)).toEqual({
      destination: DESTINATION,
      disclosureVersion: 3,
      categories: CATEGORIES,
    });
  });

  test('a connected provider without consent sends nothing and reaches the new sentence after a disconnect', async ({ page }) => {
    await page.setViewportSize({ width: 360, height: 640 });
    // A version 2 row is read by native as no consent.
    await installNativeSyncMock(page, {
      provider: {
        kind: 'webdav',
        destination: DESTINATION,
        verification: 'verified',
        active: true,
        appKey: null,
        webdavAuthMode: 'basic',
        credentialPresent: true,
      },
      consent: null,
    });
    await page.goto('/');
    await openSyncPanel(page);

    await expect(page.locator('#sync-status-reason')).toHaveText(
      'No destination consent is recorded; disconnect and reconnect the provider to approve what may be sent.',
    );
    await expect(page.getByRole('button', { name: 'Synchronize now', exact: true })).toBeDisabled();

    await openSyncPanel(page);
    await panel(page).getByRole('button', { name: 'Disconnect', exact: true }).click();
    await expect(panel(page).getByRole('status')).toContainText('inactive');
    for (const command of FOREGROUND_COMMANDS) expect(await nativeCommands(page)).not.toContain(command);

    // The row is retained, so reconnecting goes through the existing switch confirmation.
    await fillWebdavFields(page, DESTINATION);
    await panel(page).getByRole('button', { name: 'Switch provider or destination', exact: true }).click();
    const sentence = panel(page).locator('[data-switch-confirmation] p[data-disclosure-reupload]');
    await expect(sentence).toHaveText(REUPLOAD_SENTENCE);
    await expectUnclipped(page, sentence);
    for (const command of FOREGROUND_COMMANDS) expect(await nativeCommands(page)).not.toContain(command);
  });
});

test.describe('synchronization foreground ownership', () => {
  test('a disconnect cancels and settles the admitted run, and the stale completion cannot write the status', async ({ page }) => {
    await installNativeSyncMock(page, {
      provider: {
        kind: 'webdav',
        destination: DESTINATION,
        verification: 'verified',
        active: true,
        appKey: null,
        webdavAuthMode: 'basic',
        credentialPresent: true,
      },
      consent: { destination: DESTINATION, disclosureVersion: 3, categories: CATEGORIES },
      gateProvider: true,
    });
    await page.goto('/');
    await openSyncPanel(page);

    await expect(statusRegion(page)).toHaveAttribute('data-sync-state', 'idle');
    await page.getByRole('button', { name: 'Synchronize now', exact: true }).click();
    await expect(statusRegion(page)).toHaveAttribute('data-sync-state', 'synchronizing');

    await openSyncPanel(page);
    await panel(page).getByRole('button', { name: 'Disconnect', exact: true }).click();

    // The admitted run is cancelled before the new status is read.
    await expect
      .poll(async () => (await nativeCommands(page)).filter(name => name === 'cancel_sync_run').length)
      .toBe(1);
    await page.evaluate(() =>
      (window as unknown as { __minimaReleaseProvider: () => void }).__minimaReleaseProvider(),
    );

    await expect(statusRegion(page)).toHaveAttribute('data-sync-state', 'disabled');
    await expect(page.locator('[data-sync-last-success]')).toHaveCount(0);
    // The cancelled run never finalizes a reconciled completion.
    expect(await finishTerminals(page)).toEqual(['cancelled']);
    // The admitted run is settled before the native revocation.
    const commands = await nativeCommands(page);
    expect(commands.indexOf('cancel_sync_run')).toBeLessThan(commands.indexOf('disconnect_sync_provider'));
  });

  test('no foreground command is sent at startup, on panel open, on connect, on reauthorize or on a consented switch', async ({ page }) => {
    await installNativeSyncMock(page);
    await page.goto('/');

    let commands = await nativeCommands(page);
    for (const command of FOREGROUND_COMMANDS) expect(commands).not.toContain(command);

    await trigger(page).click();
    await panel(page).getByLabel('Dropbox app key', { exact: true }).fill('demo-app-key');
    await panel(page).getByRole('button', { name: 'Connect', exact: true }).click();
    await expect(panel(page).getByRole('status')).toContainText('Dropbox is connected to / (active).');

    await panel(page).getByRole('button', { name: 'Reauthorize', exact: true }).click();
    await expect(panel(page).getByRole('status')).toContainText('Dropbox is connected to / (active).');

    commands = await nativeCommands(page);
    for (const command of FOREGROUND_COMMANDS) expect(commands).not.toContain(command);
  });
});

test.describe('synchronization lifecycle transitions', () => {
  test('a disconnect that fails after the native revocation never exposes the stale active setup', async ({ page }) => {
    await installNativeSyncMock(page, {
      provider: {
        kind: 'webdav',
        destination: DESTINATION,
        verification: 'verified',
        active: true,
        appKey: null,
        webdavAuthMode: 'basic',
        credentialPresent: true,
      },
      consent: { destination: DESTINATION, disclosureVersion: 3, categories: CATEGORIES },
      disconnectError: 'secure-storage-error',
    });
    await page.goto('/');
    await openSyncPanel(page);

    await expect(statusRegion(page)).toHaveAttribute('data-sync-state', 'idle');
    await expect(page.getByRole('button', { name: 'Synchronize now', exact: true })).toBeEnabled();

    await openSyncPanel(page);
    await panel(page).getByRole('button', { name: 'Disconnect', exact: true }).click();

    // The lifecycle failure stays visible: the refresh never replaces it.
    await expect(panel(page).getByRole('alert')).toContainText(
      'The secure credential store reported a failure; retry the operation.',
    );
    // The revoked setup is never exposed as an active one.
    await expect(panel(page).getByRole('status')).toContainText('inactive');
    await expect(panel(page).getByRole('status')).not.toContainText('is connected to');
    await expect(statusRegion(page)).toHaveAttribute('data-sync-state', 'disabled');
    await expect(page.getByRole('button', { name: 'Synchronize now', exact: true })).toBeDisabled();
    // No run was admitted during or after the transition.
    expect(await nativeCommands(page)).not.toContain('acquire_sync_session');
  });

  test('a confirmed switch that revokes and then fails to connect never exposes the stale active setup', async ({ page }) => {
    await installNativeSyncMock(page, {
      provider: {
        kind: 'dropbox',
        destination: '/',
        verification: 'verified',
        active: true,
        appKey: 'demo-app-key',
        webdavAuthMode: null,
        credentialPresent: true,
      },
      consent: { destination: '/', disclosureVersion: 3, categories: CATEGORIES },
      connectError: 'provider-request-failed',
    });
    await page.goto('/');

    await trigger(page).click();
    await fillWebdavFields(page, DESTINATION);
    await panel(page).getByRole('button', { name: 'Switch provider or destination', exact: true }).click();
    await panel(page).getByRole('button', { name: 'Confirm switch', exact: true }).click();

    // The connect failure is displayed and the revoked setup is not exposed.
    await expect(panel(page).getByRole('alert')).toContainText(
      'The provider request failed; check the connection and retry.',
    );
    await expect(panel(page).getByRole('status')).toContainText('inactive');
    await expect(panel(page).getByRole('status')).not.toContainText('is connected to');
    await expect(statusRegion(page)).toHaveAttribute('data-sync-state', 'disabled');
    await expect(page.getByRole('button', { name: 'Synchronize now', exact: true })).toBeDisabled();
    // The former setup was revoked, nothing replaced it and no run was admitted.
    expect(await nativeCommands(page)).toContain('disconnect_sync_provider');
    expect(await nativeCommands(page)).not.toContain('acquire_sync_session');
    // The failed attempt is cleared: the submitted credential is gone and a new
    // attempt is an explicit action again.
    await expect(panel(page).locator('[data-switch-confirmation]')).toHaveCount(0);
    expect(await panel(page).getByLabel('WebDAV user name', { exact: true }).inputValue()).toBe('');
    expect(await panel(page).getByLabel('WebDAV password', { exact: true }).inputValue()).toBe('');
    expect(await page.content()).not.toContain('local-only-password');
    await expect(
      panel(page).getByRole('button', { name: 'Switch provider or destination', exact: true }),
    ).toBeEnabled();
  });

  test('the confirmed switch settles the admitted run before the native revocation and the decline never cancels it', async ({ page }) => {
    await installNativeSyncMock(page, {
      provider: {
        kind: 'dropbox',
        destination: '/',
        verification: 'verified',
        active: true,
        appKey: 'demo-app-key',
        webdavAuthMode: null,
        credentialPresent: true,
      },
      consent: { destination: '/', disclosureVersion: 3, categories: CATEGORIES },
      gateProvider: true,
    });
    await page.goto('/');
    await openSyncPanel(page);

    await expect(statusRegion(page)).toHaveAttribute('data-sync-state', 'idle');
    await page.getByRole('button', { name: 'Synchronize now', exact: true }).click();
    await expect(statusRegion(page)).toHaveAttribute('data-sync-state', 'synchronizing');
    // The provider request is in flight before the switch starts, so the
    // cancellation interrupts a provider call that really reached the wire.
    await expect.poll(() => providerRequests(page)).toBeGreaterThan(0);

    await openSyncPanel(page);
    await fillWebdavFields(page, DESTINATION);

    // The decline writes nothing and never cancels the admitted run.
    await panel(page).getByRole('button', { name: 'Switch provider or destination', exact: true }).click();
    await panel(page).getByRole('button', { name: 'Keep current setup', exact: true }).click();
    let commands = await nativeCommands(page);
    expect(commands).not.toContain('cancel_sync_run');
    expect(commands).not.toContain('disconnect_sync_provider');
    await expect(statusRegion(page)).toHaveAttribute('data-sync-state', 'synchronizing');

    // The confirmation cancels and settles the run before the native revocation.
    await panel(page).getByRole('button', { name: 'Switch provider or destination', exact: true }).click();
    await panel(page).getByRole('button', { name: 'Confirm switch', exact: true }).click();
    await expect
      .poll(async () => (await nativeCommands(page)).filter(name => name === 'cancel_sync_run').length)
      .toBe(1);
    await page.evaluate(() =>
      (window as unknown as { __minimaReleaseProvider: () => void }).__minimaReleaseProvider(),
    );
    await expect
      .poll(async () => (await nativeCommands(page)).filter(name => name === 'disconnect_sync_provider').length)
      .toBe(1);
    commands = await nativeCommands(page);
    expect(commands.indexOf('cancel_sync_run')).toBeLessThan(commands.indexOf('disconnect_sync_provider'));
    expect(await finishTerminals(page)).toEqual(['cancelled']);
  });

  test('a lifecycle transition gates the foreground action until the native operation settles', async ({ page }) => {
    await installNativeSyncMock(page, {
      provider: {
        kind: 'webdav',
        destination: DESTINATION,
        verification: 'verified',
        active: true,
        appKey: null,
        webdavAuthMode: 'basic',
        credentialPresent: true,
      },
      consent: { destination: DESTINATION, disclosureVersion: 3, categories: CATEGORIES },
      deferDisconnect: true,
    });
    await page.goto('/');
    await openSyncPanel(page);

    await expect(statusRegion(page)).toHaveAttribute('data-sync-state', 'idle');
    await expect(page.getByRole('button', { name: 'Synchronize now', exact: true })).toBeEnabled();

    await openSyncPanel(page);
    await panel(page).getByRole('button', { name: 'Disconnect', exact: true }).click();

    // The transition gates the action: an acquisition would race the revocation.
    await expect(page.getByRole('button', { name: 'Synchronize now', exact: true })).toBeDisabled();
    await expect(page.locator('#sync-status-reason')).toContainText('Another settings change is in progress');
    expect(await nativeCommands(page)).not.toContain('acquire_sync_session');

    await page.evaluate(() =>
      (window as unknown as { __minimaReleaseDisconnect: () => void }).__minimaReleaseDisconnect(),
    );
    await expect(statusRegion(page)).toHaveAttribute('data-sync-state', 'disabled');
    await expect(page.getByRole('button', { name: 'Synchronize now', exact: true })).toBeDisabled();
  });
});

test.describe('synchronization accessibility', () => {
  test('every field is labelled, credentials are not autocomplete-stored and the focus is never trapped', async ({ page }) => {
    await installNativeSyncMock(page);
    await page.goto('/');

    await trigger(page).focus();
    await trigger(page).press('Enter');
    await expect(panel(page)).toBeFocused();

    await panel(page).getByLabel('Provider', { exact: true }).selectOption('webdav');
    await panel(page).getByLabel('WebDAV authentication', { exact: true }).selectOption('bearer');

    const labels = await panel(page).locator('input, select').evaluateAll(elements =>
      elements.map(element => ({
        id: element.id,
        labelled: (element as HTMLInputElement).labels !== null && (element as HTMLInputElement).labels.length > 0,
      })),
    );
    expect(labels.length).toBeGreaterThan(0);
    expect(labels.every(entry => entry.labelled)).toBe(true);
    expect(labels.every(entry => entry.id !== '')).toBe(true);

    const credentials = await panel(page).locator('input[type=password]').evaluateAll(elements =>
      elements.map(element => ({
        type: element.getAttribute('type'),
        autocomplete: element.getAttribute('autocomplete'),
      })),
    );
    expect(credentials.length).toBeGreaterThan(0);
    expect(credentials.every(entry => entry.type === 'password')).toBe(true);
    expect(credentials.every(entry => entry.autocomplete === 'off')).toBe(true);

    // The shared base rule styles the form controls in both colour schemes.
    const folder = panel(page).getByLabel('WebDAV folder', { exact: true });
    const light = await folder.evaluate(element => getComputedStyle(element).borderTopColor);
    await page.evaluate(() => document.querySelector('main')?.style.setProperty('--page-ink-muted', '#A39B8B'));
    const dark = await folder.evaluate(element => getComputedStyle(element).borderTopColor);
    expect(light).not.toBe(dark);

    // Tabbing leaves the panel: the panel traps no focus.
    await panel(page).locator('button, input, select').last().focus();
    await page.keyboard.press('Tab');
    const stillInside = await page.evaluate(() => {
      const active = document.activeElement;
      return active ? active.closest('section[aria-label="Synchronization settings"]') !== null : false;
    });
    expect(stillInside).toBe(false);
  });
});

test('native mock answers local import and note file commands with typed shapes only', async ({ page }) => {
  await installNativeSyncMock(page);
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
