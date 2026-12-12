/* SPDX-License-Identifier: MPL-2.0 */
import { test, expect, type Page } from '@playwright/test';

/**
 * The library row the native mock exposes. The disconnect case asserts that
 * the library content does not change while the provider is disconnected.
 */
const BOOK = { id: 'a'.repeat(64), title: 'Local title', author: 'Author', filename: 'a.epub' };

type MockProvider = {
  kind: 'dropbox' | 'webdav';
  destination: string;
  verification: 'unverified' | 'verified' | 'failed';
  active: boolean;
  appKey: string | null;
  webdavAuthMode: 'basic' | 'bearer' | null;
  credentialPresent: boolean;
};

type SyncMockOptions = {
  provider?: MockProvider | null;
  secureStorage?: 'available' | 'unavailable';
  connectError?: string;
  deferConnect?: boolean;
};

/** The panel container, addressed by its own accessible name. */
const panel = (page: Page) => page.locator('section[aria-label="Synchronization settings"]');

/** The library entry that opens the panel. */
const trigger = (page: Page) => page.getByRole('button', { name: 'Synchronization', exact: true });

/**
 * Installs the native mock. It answers only the settings command surface and
 * throws on every other command, so a request command or a removed caller
 * scoped command fails the test instead of passing silently.
 */
async function installNativeSyncMock(page: Page, options: SyncMockOptions = {}) {
  await page.addInitScript(({ options, book }) => {
    const commands: string[] = [];
    (window as unknown as { __minimaCommands: string[] }).__minimaCommands = commands;
    let provider = options.provider ?? null;
    let pending: { reject: (reason: unknown) => void } | null = null;

    Object.assign(window, {
      isTauri: true,
      __TAURI_INTERNALS__: {
        invoke: async (command: string, args: Record<string, unknown> = {}) => {
          commands.push(command);
          switch (command) {
            case 'list_library':
              return [book];
            case 'supports_obsidian_file_export':
              return false;
            case 'read_sync_settings':
              return { secureStorage: options.secureStorage ?? 'available', provider };
            case 'connect_sync_provider': {
              if (options.connectError) throw { code: options.connectError, message: 'native rejection' };
              if (options.deferConnect) {
                return await new Promise<unknown>((_resolve, reject) => { pending = { reject }; });
              }
              const input = args.input as { kind: 'dropbox' | 'webdav'; destination: string; appKey?: string };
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
            case 'disconnect_sync_provider':
              provider = null;
              return { secureStorage: options.secureStorage ?? 'available', provider };
            default:
              throw new Error('Unexpected native command: ' + command);
          }
        },
      },
    });
  }, { options, book: BOOK });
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

test.describe('synchronization disconnect', () => {
  test('disconnect returns the snapshot to an unconnected provider and leaves the library unchanged', async ({ page }) => {
    await installNativeSyncMock(page, {
      provider: {
        kind: 'webdav',
        destination: 'https://dav.example.test/books',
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
    await expect(panel(page).getByRole('status')).toContainText('WebDAV is connected to https://dav.example.test/books (active).');

    await panel(page).getByRole('button', { name: 'Disconnect', exact: true }).click();

    await expect(panel(page).getByRole('status')).toContainText('No provider is connected.');
    await expect(panel(page).getByRole('button', { name: 'Disconnect', exact: true })).toHaveCount(0);
    await expect(page.getByRole('button', { name: /Local title/ })).toBeVisible();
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
    await page.evaluate(() => document.querySelector('main')?.classList.add('dark'));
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
