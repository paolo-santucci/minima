/* SPDX-License-Identifier: MPL-2.0 */
import { test, expect, type Page } from '@playwright/test';
import {
  closeSettings, confirmDisconnect, levelHeading, openConnect, openService, openSettings, openSignIn, openSyncMenu, openSyncPanel,
  serviceRow, settingsPage, settingsProviderRow, syncPanel, SYNC_PANEL_SELECTOR, syncDetails, syncSettingsRow,
} from './support/sync-ui';
import { EXPORT, SETTINGS, SETTINGS_SECTIONS, SYNC } from './support/names';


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
  'book-covers',
];

/** The label version 4 adds for the cover images of the user's books. */
const COVERS_LABEL = 'Cover images of your books';

/** The canonical WebDAV destination the settings panel accepts. */
const DESTINATION = 'https://dav.example.test/books';

/** How the services list names that destination: host and path, no scheme. */
const DESTINATION_LABEL = 'dav.example.test/books';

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
  disclosureVersion: 4;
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
const panel = syncPanel;

/** The library entry that opens the panel. */
const trigger = (page: Page) => syncDetails(page);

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
              case 'take_highlight_link': return null;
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
                    input.consent.disclosureVersion !== 4 ||
                    input.consent.destination !== input.destination ||
                    JSON.stringify(input.consent.categories) !== JSON.stringify(categories)
                  ) {
                    throw { code: 'invalid-request', message: 'the disclosure is not exact' };
                  }
                  consent = {
                    destination: input.consent.destination,
                    disclosureVersion: 4,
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
                  credentialPresent: true,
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
                const allowed = ['obsidian.notesFolder', 'obsidian.coversFolder', 'obsidian.noteTitleTemplate', 'obsidian.noteTemplate', 'obsidian.highlightTemplate', 'map.canvasFolder', 'map.coversFolder', 'map.canvasTitleTemplate', 'quote.folder', 'quote.titleTemplate', 'quote.template'];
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
              case 'upload_cover_object':
                return { status: 'no-thumbnail' };
              case 'download_cover_object':
                return { status: 'held' };
              case 'download_remote_object':
                return { status: 'missing' };
              case 'cancel_remote_download':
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

/** Fills the WebDAV fields on screen with a local-only credential; without a destination, the sign-in ones. */
async function fillWebdavFields(page: Page, destination?: string) {
  if (destination !== undefined) await panel(page).getByLabel(SYNC.webdavFolder, { exact: true }).fill(destination);
  await panel(page).getByLabel(SYNC.webdavUser, { exact: true }).fill('reader');
  await panel(page).getByLabel(SYNC.webdavPassword, { exact: true }).fill('local-only-password');
}

/** The service row of the connected cloud says where it is, on the Synchronization menu. */
async function expectInUse(page: Page, kind: 'dropbox' | 'webdav', place: string) {
  await expect(levelHeading(page, SETTINGS.syncSection)).toBeVisible();
  await expect(serviceRow(page, kind)).toHaveAttribute('aria-current', 'true');
  await expect(serviceRow(page, kind)).toContainText(SETTINGS.serviceInUse(place));
}

test.describe('synchronization preview disclosure', () => {
  test('the entry is visible, the panel discloses the native requirement and no credential field or invoke exists', async ({ page }) => {
    const requests: string[] = [];
    page.on('request', request => requests.push(request.url()));
    await installPreviewCounter(page);
    await page.goto('/');

    await expect(trigger(page)).toBeVisible();

    await openSettings(page);

    const settings = settingsPage(page);
    await expect(settings.getByText('Synchronization is available in the minima app, not in this preview.')).toBeVisible();
    await expect(syncSettingsRow(page)).toHaveCount(0);
    // The exports have their fields in menus of their own; synchronization has none.
    await expect(settings.getByRole('button', { name: EXPORT.noteSection })).toBeVisible();
    // The one input is E-ink mode, which is no credential.
    await expect(settings.locator('input:not([type=checkbox])')).toHaveCount(0);
    await expect(settings.locator('select')).toHaveCount(0);
    await expect(settings.locator('input[type=password]')).toHaveCount(0);
    await expect(settings.getByRole('button', { name: 'Back', exact: true })).toBeVisible();

    expect(await nativeCommands(page)).toEqual([]);
    const origin = new URL(page.url()).origin;
    expect(requests.filter(url => !url.startsWith(origin))).toEqual([]);
  });

  test('the settings helper opens the Settings page from the gear and closing it returns to the library', async ({ page }) => {
    await installPreviewCounter(page);
    await page.goto('/');

    await openSettings(page);
    await expect(settingsPage(page)).toBeVisible();

    await closeSettings(page);
    await expect(settingsPage(page)).toBeHidden();
  });
});

test.describe('looking at Settings changes no native setting (NFR-01)', () => {
  test('the preview shows the sections with no native command', async ({ page }) => {
    await installPreviewCounter(page);
    await page.goto('/');

    await openSettings(page);
    await expect(settingsPage(page).getByRole('heading', { level: 3 })).toHaveText([...SETTINGS_SECTIONS]);
    expect(await nativeCommands(page)).toEqual([]);
  });

  test('a native device opens Settings, the Synchronization menu and a connect page and only reads the settings', async ({ page }) => {
    await installNativeSyncMock(page);
    await page.goto('/');
    await expect(page.getByRole('button', { name: /Local title/ })).toBeVisible();
    // Wait until the startup reads have finished, so the commands counted below are the ones the page opening causes.
    for (let stable = 0, last = -1; stable < 3;) {
      const length = (await nativeCommands(page)).length;
      stable = length === last ? stable + 1 : 0;
      last = length;
      await page.evaluate(() => new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
    }
    const before = (await nativeCommands(page)).length;

    await openConnect(page, 'dropbox');
    await openConnect(page, 'webdav');
    await closeSettings(page);

    expect((await nativeCommands(page)).slice(before).filter(name => name.startsWith('settings_') && name !== 'settings_load')).toEqual([]);
  });
});

test.describe('synchronization invalid input', () => {
  test('an http folder and a folder with a query are refused locally without a native call', async ({ page }) => {
    await installNativeSyncMock(page);
    await page.goto('/');

    await openConnect(page, 'webdav');

    await panel(page).getByLabel(SYNC.webdavFolder, { exact: true }).fill('http://host/folder');
    await panel(page).getByLabel(SYNC.webdavUser, { exact: true }).fill('reader');
    await panel(page).getByLabel(SYNC.webdavPassword, { exact: true }).fill('local-only-password');
    await panel(page).getByRole('button', { name: 'Connect', exact: true }).click();
    await expect(panel(page).getByRole('alert')).toContainText(
      'Enter the folder as an HTTPS address with no query, fragment, user name or password.',
    );
    expect(await nativeCommands(page)).not.toContain('connect_sync_provider');

    await panel(page).getByLabel(SYNC.webdavFolder, { exact: true }).fill('https://dav.example.test/books?token=1');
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

    await openConnect(page, 'webdav');

    await panel(page).getByLabel(SYNC.webdavFolder, { exact: true }).fill('https://dav.example.test/books');
    await panel(page).getByLabel(SYNC.webdavUser, { exact: true }).fill('reader-SENTINEL');
    await panel(page).getByLabel(SYNC.webdavPassword, { exact: true }).fill('password-SENTINEL');
    await panel(page).getByRole('button', { name: 'Connect', exact: true }).click();

    const alert = panel(page).getByRole('alert');
    await expect(alert).toContainText('This system has no secure credential store; sync is disabled.');
    // The native message is never rendered as it arrives.
    await expect(alert).not.toContainText('native rejection');
    // The panel stays open and its actions are usable again.
    await expect(panel(page).getByRole('button', { name: 'Connect', exact: true })).toBeEnabled();

    // The credential is released with the submit; the folder may stay.
    expect(await panel(page).getByLabel(SYNC.webdavUser, { exact: true }).inputValue()).toBe('');
    expect(await panel(page).getByLabel(SYNC.webdavPassword, { exact: true }).inputValue()).toBe('');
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
  test('a phone keyboard leaves the app key, the folder and the user name as typed', async ({ page }) => {
    await installNativeSyncMock(page);
    await page.goto('/');
    await openConnect(page, 'dropbox');

    const verbatim = async (label: string) => {
      const field = panel(page).getByLabel(label, { exact: true });
      await expect(field).toHaveAttribute('autocapitalize', 'none');
      await expect(field).toHaveAttribute('autocorrect', 'off');
      await expect(field).toHaveAttribute('spellcheck', 'false');
    };
    await verbatim('Dropbox app key');
    await openConnect(page, 'webdav');
    await verbatim(SYNC.webdavFolder);
    await verbatim(SYNC.webdavUser);
  });

  test('the pending connect is announced through the panel status and the cancel settles it', async ({ page }) => {
    await installNativeSyncMock(page, { deferConnect: true });
    await page.goto('/');

    await openConnect(page, 'dropbox');

    await panel(page).getByLabel('Dropbox app key', { exact: true }).fill('demo-app-key');
    await panel(page).getByRole('button', { name: 'Connect', exact: true }).click();
    await expect(panel(page).getByRole('status')).toContainText(SETTINGS.service.dropbox.waiting);
    // The wait takes the place of the form, so a second Connect cannot be pressed; Cancel has the focus.
    await expect(panel(page).getByRole('button', { name: 'Connect', exact: true })).toHaveCount(0);
    await expect(panel(page).getByRole('button', { name: 'Cancel', exact: true })).toBeFocused();

    await panel(page).getByRole('button', { name: 'Cancel', exact: true }).click();

    await expect(panel(page).getByRole('alert')).toContainText('The operation was cancelled; nothing was changed.');
    await expect(panel(page).getByRole('button', { name: 'Connect', exact: true })).toBeFocused();
    // The authorization cancel is not the foreground cancellation: it never
    // reaches the foreground ticket commands.
    const commands = await nativeCommands(page);
    expect(commands).not.toContain('cancel_sync_run');
    expect(commands).not.toContain('finish_sync_run');
  });

  test('a connect goes back to the menu, on the service now in use, and Escape returns the focus to the Synchronization row', async ({ page }) => {
    await installNativeSyncMock(page);
    await page.goto('/');

    await openConnect(page, 'dropbox');

    await panel(page).getByLabel('Dropbox app key', { exact: true }).fill('demo-app-key');
    await panel(page).getByRole('button', { name: 'Connect', exact: true }).click();

    await expectInUse(page, 'dropbox', SETTINGS.dropboxFolder);
    await expect(serviceRow(page, 'dropbox')).toBeFocused();
    const content = await page.content();
    expect(content).not.toMatch(/refresh[_ ]token|access[_ ]token|authorization:/i);

    await page.keyboard.press('Escape');
    const row = syncSettingsRow(page);
    await expect(row).toHaveAttribute('data-provider-state', 'connected');
    await expect(row).toContainText(SETTINGS.syncRow('Dropbox', null));
    await expect(row).toBeFocused();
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
      consent: { destination: DESTINATION, disclosureVersion: 4, categories: CATEGORIES },
    });
    await page.goto('/');

    await expect(page.getByRole('button', { name: /Local title/ })).toBeVisible();
    await openSyncMenu(page);
    await expectInUse(page, 'webdav', DESTINATION_LABEL);

    await confirmDisconnect(page);

    // Back on the menu, on the service that was left: none is in use, and the native row is never called connected.
    await expect(serviceRow(page, 'webdav')).toBeFocused();
    await expect(settingsPage(page).locator('[data-service][aria-current]')).toHaveCount(0);
    await expect(settingsPage(page).getByText(SETTINGS.chooseService, { exact: true })).toBeVisible();
    const row = await settingsProviderRow(page);
    await expect(row).toHaveAttribute('data-provider-state', 'inactive');
    await expect(row).toContainText(SETTINGS.notConnected);
    await closeSettings(page);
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

    const row = await settingsProviderRow(page);

    // An unverified setup is never a connection: the row reads as inactive.
    await expect(row).toHaveAttribute('data-provider-state', 'inactive');
    await expect(row).not.toContainText(/synchronized/i);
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

    const row = await settingsProviderRow(page);

    await expect(row).toHaveAttribute('data-provider-state', 'failed');
    await expect(row).toContainText(SYNC.overview.setupFailed('Dropbox'));
    await expect(row).not.toContainText(/synchronized/i);
  });
});

test.describe('the page of the cloud in use', () => {
  for (const kind of ['webdav', 'dropbox'] as const) {
    test(`with ${kind} in use it says where the books are and what passes, and offers what ${kind} has (bible §6.8)`, async ({ page }) => {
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
        consent: { destination: kind === 'webdav' ? DESTINATION : '/', disclosureVersion: 4, categories: CATEGORIES },
      });
      await page.goto('/');
      await openService(page);
      const settings = settingsPage(page);
      await expect(levelHeading(page, SETTINGS.providerName(kind))).toBeVisible();
      await expect(settings.getByText(kind === 'webdav' ? DESTINATION_LABEL : SETTINGS.dropboxFolderFact, { exact: true })).toBeVisible();
      await expect(settings.getByRole('listitem')).toHaveCount(CATEGORIES.length);
      await expect(settings.getByRole('button', { name: SETTINGS.changeFolder })).toHaveCount(kind === 'webdav' ? 1 : 0);
      // The one input is E-ink mode, which is no credential.
    await expect(settings.locator('input:not([type=checkbox])')).toHaveCount(0);

      // A new sign-in asks for the credential alone, never for the place or for an approval.
      await openSignIn(page);
      await expect(panel(page).locator('input')).toHaveCount(kind === 'webdav' ? 2 : 0);
      await expect(panel(page).locator('[data-sync-disclosure]')).toHaveCount(0);
      await page.keyboard.press('Escape');
      await expect(settings.locator('button[data-opener="sign-in"]')).toBeFocused();
    });
  }
});

test.describe('synchronization switch', () => {
  test('the other service says whose place it takes and what it is sent; leaving writes nothing, connecting disconnects the first one before it', async ({ page }) => {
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
      consent: { destination: '/', disclosureVersion: 4, categories: CATEGORIES },
    });
    await page.goto('/');

    await openSyncMenu(page);
    const before = await nativeCommands(page);
    await openConnect(page, 'webdav');
    await fillWebdavFields(page, DESTINATION);

    // What is replaced and what is sent are on the page before anything is written.
    await expect(panel(page).locator('[data-sync-replaces]')).toHaveText(SYNC.replaces('Dropbox'));
    const disclosure = panel(page).locator('[data-sync-disclosure]');
    const disclosed = await disclosure
      .locator('li[data-disclosure-category]')
      .evaluateAll(nodes => nodes.map(node => node.getAttribute('data-disclosure-category')));
    expect(disclosed).toEqual(CATEGORIES);
    await expect(disclosure.locator('[data-disclosure-category="book-covers"]')).toHaveText(COVERS_LABEL);

    // Leaving sends no command that writes and preserves the former setup.
    await openSyncMenu(page);
    await expectInUse(page, 'dropbox', SETTINGS.dropboxFolder);
    for (const command of ['disconnect_sync_provider', 'connect_sync_provider']) {
      expect((await nativeCommands(page)).slice(before.length)).not.toContain(command);
    }

    // Connecting disconnects first and then connects with the disclosure.
    await openConnect(page, 'webdav');
    await fillWebdavFields(page, DESTINATION);
    await panel(page).getByRole('button', { name: 'Connect', exact: true }).click();

    await expectInUse(page, 'webdav', DESTINATION_LABEL);
    await expect(serviceRow(page, 'dropbox')).not.toHaveAttribute('aria-current', 'true');
    const commands = await nativeCommands(page);
    const disconnect = commands.lastIndexOf('disconnect_sync_provider');
    const connect = commands.lastIndexOf('connect_sync_provider');
    expect(disconnect).toBeGreaterThan(-1);
    expect(connect).toBeGreaterThan(disconnect);
    expect(await recordedConsent(page)).toEqual({
      destination: DESTINATION,
      disclosureVersion: 4,
      categories: CATEGORIES,
    });
  });

  test('the switch refuses an unusable destination before it writes anything', async ({ page }) => {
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

    await openConnect(page, 'webdav');
    await panel(page).getByLabel(SYNC.webdavFolder, { exact: true }).fill('http://host/folder');
    await panel(page).getByLabel(SYNC.webdavUser, { exact: true }).fill('reader');
    await panel(page).getByLabel(SYNC.webdavPassword, { exact: true }).fill('local-only-password');

    await panel(page).getByRole('button', { name: 'Connect', exact: true }).click();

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
    await expect(statusRegion(page)).toContainText(SYNC.overview.approve);
    await expect(page.getByRole('button', { name: 'Synchronize now', exact: true })).toBeDisabled();

    await openSignIn(page);
    await fillWebdavFields(page);
    await panel(page).getByRole('button', { name: SYNC.signIn, exact: true }).click();
    await expect(levelHeading(page, SETTINGS.syncSection)).toBeVisible();
    // The reauthorized setup is kept, and it still lacks the approval.
    const reauthorized = await settingsProviderRow(page);
    await expect(reauthorized).toHaveAttribute('data-provider-state', 'needs-approval');
    await expect(reauthorized).toContainText(SYNC.overview.approve);

    // A credential replacement never invents an approval.
    await openSyncPanel(page);
    await expect(statusRegion(page)).toHaveAttribute('data-sync-state', 'disabled');
    await expect(statusRegion(page)).toContainText(SYNC.overview.approve);
    await expect(page.getByRole('button', { name: 'Synchronize now', exact: true })).toBeDisabled();

    // The step the details offer leads to a fresh consented connect, which enables the action.
    await page.getByRole('button', { name: SYNC.overview.actions.approve, exact: true }).click();
    await fillWebdavFields(page, DESTINATION);
    await panel(page).getByRole('button', { name: 'Connect', exact: true }).click();
    await expectInUse(page, 'webdav', DESTINATION_LABEL);

    await openSyncPanel(page);
    await expect(statusRegion(page)).toHaveAttribute('data-sync-state', 'idle');
    await expect(page.getByRole('button', { name: 'Synchronize now', exact: true })).toBeEnabled();
    expect(await recordedConsent(page)).toEqual({
      destination: DESTINATION,
      disclosureVersion: 4,
      categories: CATEGORIES,
    });
  });
});

test.describe('synchronization disclosure version 4', () => {
  /** The line lies inside a 360 px viewport and nothing of it is cut off. */
  async function expectUnclipped(page: Page, line: ReturnType<Page['locator']>) {
    await line.scrollIntoViewIfNeeded();
    await expect(line).toBeInViewport({ ratio: 1 });
    expect(await line.evaluate(node => node.scrollWidth <= node.clientWidth)).toBe(true);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  }

  test('the connect form lists the cover images unclipped at 360 px and records version 4', async ({ page }) => {
    await page.setViewportSize({ width: 360, height: 640 });
    await installNativeSyncMock(page);
    await page.goto('/');
    await openConnect(page, 'webdav');
    await fillWebdavFields(page, DESTINATION);

    const disclosure = panel(page).locator('[data-sync-disclosure]');
    const covers = disclosure.locator('[data-disclosure-category="book-covers"]');
    await expect(covers).toHaveText(COVERS_LABEL);
    await expect(disclosure.locator('[data-disclosure-category]')).toHaveCount(CATEGORIES.length);
    await expect(disclosure.locator('p[data-disclosure-reupload]')).toHaveCount(0);
    await expectUnclipped(page, covers);

    await panel(page).getByRole('button', { name: 'Connect', exact: true }).click();
    const row = await settingsProviderRow(page);
    await expect(row).toHaveAttribute('data-provider-state', 'connected');
    expect(await recordedConsent(page)).toEqual({
      destination: DESTINATION,
      disclosureVersion: 4,
      categories: CATEGORIES,
    });
  });

  test('a connected provider without consent sends nothing and reaches the disclosure again after a disconnect', async ({ page }) => {
    await page.setViewportSize({ width: 360, height: 640 });
    // A row of an earlier version is read by native as no consent.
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

    await expect(statusRegion(page)).toContainText(SYNC.overview.approveText);
    await expect(page.getByRole('button', { name: 'Synchronize now', exact: true })).toBeDisabled();

    await confirmDisconnect(page);
    await expect(await settingsProviderRow(page)).toHaveAttribute('data-provider-state', 'inactive');
    for (const command of FOREGROUND_COMMANDS) expect(await nativeCommands(page)).not.toContain(command);

    // Nothing is in use any more, so the page replaces nothing and discloses again.
    await openConnect(page, 'webdav');
    await fillWebdavFields(page, DESTINATION);
    await expect(panel(page).locator('[data-sync-replaces]')).toHaveCount(0);
    const covers = panel(page).locator('[data-sync-disclosure] [data-disclosure-category="book-covers"]');
    await expect(covers).toHaveText(COVERS_LABEL);
    await expectUnclipped(page, covers);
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
      consent: { destination: DESTINATION, disclosureVersion: 4, categories: CATEGORIES },
      gateProvider: true,
    });
    await page.goto('/');
    await openSyncPanel(page);

    await expect(statusRegion(page)).toHaveAttribute('data-sync-state', 'idle');
    await page.getByRole('button', { name: 'Synchronize now', exact: true }).click();
    await expect(statusRegion(page)).toHaveAttribute('data-sync-state', 'synchronizing');

    await confirmDisconnect(page);

    // The admitted run is cancelled before the new status is read.
    await expect
      .poll(async () => (await nativeCommands(page)).filter(name => name === 'cancel_sync_run').length)
      .toBe(1);
    await page.evaluate(() =>
      (window as unknown as { __minimaReleaseProvider: () => void }).__minimaReleaseProvider(),
    );

    // Back is held while the disconnect is in flight, so it is closed once the setup has settled.
    await expect(await settingsProviderRow(page)).toHaveAttribute('data-provider-state', 'inactive');
    await openSyncPanel(page);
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

    await openConnect(page, 'dropbox');
    await panel(page).getByLabel('Dropbox app key', { exact: true }).fill('demo-app-key');
    await panel(page).getByRole('button', { name: 'Connect', exact: true }).click();
    await expectInUse(page, 'dropbox', SETTINGS.dropboxFolder);
    const connected = await settingsProviderRow(page);
    await expect(connected).toHaveAttribute('data-provider-state', 'connected');
    await expect(connected).toContainText('Dropbox');

    await openSignIn(page);
    await panel(page).getByRole('button', { name: SYNC.signIn, exact: true }).click();
    await expectInUse(page, 'dropbox', SETTINGS.dropboxFolder);
    const reauthorized = await settingsProviderRow(page);
    await expect(reauthorized).toHaveAttribute('data-provider-state', 'connected');
    await expect(reauthorized).toContainText('Dropbox');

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
      consent: { destination: DESTINATION, disclosureVersion: 4, categories: CATEGORIES },
      disconnectError: 'secure-storage-error',
    });
    await page.goto('/');
    await openSyncPanel(page);

    await expect(statusRegion(page)).toHaveAttribute('data-sync-state', 'idle');
    await expect(page.getByRole('button', { name: 'Synchronize now', exact: true })).toBeEnabled();

    await confirmDisconnect(page);

    // The lifecycle failure stays visible: the refresh never replaces it.
    await expect(settingsPage(page).getByRole('alert')).toContainText('Disconnected. The saved sign-in couldn’t be deleted from secure storage, but minima no longer uses it.');
    // The revoked setup is never exposed as an active one.
    const row = await settingsProviderRow(page);
    await expect(row).toHaveAttribute('data-provider-state', 'inactive');
    await expect(row).not.toContainText(/synchronized/i);
    await openSyncPanel(page);
    await expect(statusRegion(page)).toHaveAttribute('data-sync-state', 'disabled');
    await expect(page.getByRole('button', { name: 'Synchronize now', exact: true })).toBeDisabled();
    // No run was admitted during or after the transition.
    expect(await nativeCommands(page)).not.toContain('acquire_sync_session');
  });

  test('a switch that revokes and then fails to connect never exposes the stale active setup', async ({ page }) => {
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
      consent: { destination: '/', disclosureVersion: 4, categories: CATEGORIES },
      connectError: 'provider-request-failed',
    });
    await page.goto('/');

    await openConnect(page, 'webdav');
    await fillWebdavFields(page, DESTINATION);
    await panel(page).getByRole('button', { name: 'Connect', exact: true }).click();

    // The connect failure is displayed and the revoked setup is not exposed.
    await expect(panel(page).getByRole('alert')).toContainText(
      'The provider request failed; check the connection and retry.',
    );
    // The failed attempt is cleared: the submitted credential is gone and a new
    // attempt is an explicit action again.
    await expect(panel(page).locator('[data-sync-replaces]')).toHaveCount(0);
    expect(await panel(page).getByLabel(SYNC.webdavUser, { exact: true }).inputValue()).toBe('');
    expect(await panel(page).getByLabel(SYNC.webdavPassword, { exact: true }).inputValue()).toBe('');
    expect(await page.content()).not.toContain('local-only-password');
    await expect(
      panel(page).getByRole('button', { name: 'Connect', exact: true }),
    ).toBeEnabled();
    // The revoked setup is never exposed as an active one.
    const row = await settingsProviderRow(page);
    await expect(row).toHaveAttribute('data-provider-state', 'inactive');
    await expect(row).not.toContainText(/synchronized/i);
    await openSyncPanel(page);
    await expect(statusRegion(page)).toHaveAttribute('data-sync-state', 'disabled');
    await expect(page.getByRole('button', { name: 'Synchronize now', exact: true })).toBeDisabled();
    // The former setup was revoked, nothing replaced it and no run was admitted.
    expect(await nativeCommands(page)).toContain('disconnect_sync_provider');
    expect(await nativeCommands(page)).not.toContain('acquire_sync_session');
  });

  test('a switch settles the admitted run before the native revocation, and looking at it never cancels the run', async ({ page }) => {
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
      consent: { destination: '/', disclosureVersion: 4, categories: CATEGORIES },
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

    await openConnect(page, 'webdav');
    await fillWebdavFields(page, DESTINATION);

    // Looking writes nothing and never cancels the admitted run.
    let commands = await nativeCommands(page);
    expect(commands).not.toContain('cancel_sync_run');
    expect(commands).not.toContain('disconnect_sync_provider');
    await openSyncPanel(page);
    await expect(statusRegion(page)).toHaveAttribute('data-sync-state', 'synchronizing');

    // Connect cancels and settles the run before the native revocation.
    // Leaving the page dropped the fields, so the form is filled again.
    await openConnect(page, 'webdav');
    await fillWebdavFields(page, DESTINATION);
    await panel(page).getByRole('button', { name: 'Connect', exact: true }).click();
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
      consent: { destination: DESTINATION, disclosureVersion: 4, categories: CATEGORIES },
      deferDisconnect: true,
    });
    await page.goto('/');
    await openSyncPanel(page);

    await expect(statusRegion(page)).toHaveAttribute('data-sync-state', 'idle');
    await expect(page.getByRole('button', { name: 'Synchronize now', exact: true })).toBeEnabled();

    await confirmDisconnect(page);

    // The transition gates the action: an acquisition would race the revocation. The Settings
    // page is modal and Back holds while the native operation is pending, so the gate is
    // observed on the page itself: Disconnect is disabled and Back leaves the page open.
    await expect(settingsPage(page).getByRole('button', { name: SETTINGS.disconnect('WebDAV'), exact: true })).toBeDisabled();
    await settingsPage(page).getByRole('button', { name: 'Back', exact: true }).click();
    await expect(settingsPage(page)).toBeVisible();
    expect(await nativeCommands(page)).not.toContain('acquire_sync_session');

    await page.evaluate(() =>
      (window as unknown as { __minimaReleaseDisconnect: () => void }).__minimaReleaseDisconnect(),
    );
    await expect(await settingsProviderRow(page)).toHaveAttribute('data-provider-state', 'inactive');
    await openSyncPanel(page);
    await expect(statusRegion(page)).toHaveAttribute('data-sync-state', 'disabled');
    await expect(page.getByRole('button', { name: 'Synchronize now', exact: true })).toBeDisabled();
  });
});

test.describe('synchronization accessibility', () => {
  test('every field is labelled, credentials are not autocomplete-stored and the focus is never trapped', async ({ page }) => {
    await installNativeSyncMock(page);
    await page.goto('/');

    await page.getByRole('button', { name: 'Settings', exact: true }).focus();
    await page.keyboard.press('Enter');
    // Opening a level moves the focus into it, onto its Back control.
    const back = settingsPage(page).getByRole('button', { name: 'Back', exact: true });
    for (const row of [syncSettingsRow(page), serviceRow(page, 'webdav')]) {
      await row.focus();
      await page.keyboard.press('Enter');
      await expect(back).toBeFocused();
    }
    await panel(page).getByRole('button', { name: SYNC.useToken, exact: true }).click();
    await expect(panel(page).getByLabel(SYNC.webdavToken, { exact: true })).toBeVisible();

    const labels = await panel(page).locator('input').evaluateAll(elements =>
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
    const folder = panel(page).getByLabel(SYNC.webdavFolder, { exact: true });
    const light = await folder.evaluate(element => getComputedStyle(element).borderTopColor);
    await page.evaluate(() => document.querySelector('main')?.style.setProperty('--page-ink-muted', '#A39B8B'));
    const dark = await folder.evaluate(element => getComputedStyle(element).borderTopColor);
    expect(light).not.toBe(dark);

    // Tabbing leaves the panel: the panel traps no focus.
    await panel(page).locator('button, input, select').last().focus();
    await page.keyboard.press('Tab');
    const stillInside = await page.evaluate(selector => {
      const active = document.activeElement;
      return active ? active.closest(selector) !== null : false;
    }, SYNC_PANEL_SELECTOR);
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
