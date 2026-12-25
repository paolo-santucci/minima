/* SPDX-License-Identifier: MPL-2.0 */
import { test, expect, type Locator, type Page } from '@playwright/test';
import { zipSync, strToU8 } from 'fflate';
import {
  closeSettings, confirmDisconnect, openRemovedBooks, openSettings, openSyncPanel, openSyncSetup, removedBookRows,
  removedBooksLevel, restoreRemoved, settingsPage, syncPanel, syncNow,
} from './support/sync-ui';
import { PLACEHOLDER_SECTIONS, REMOVED_BOOKS_ROW, SETTINGS, SETTINGS_SECTIONS } from './support/names';

/**
 * The Settings page, slice 1 (bible §6.8, spec 7.2 and 7.3): the gear, the page and its rows, Disconnect and its
 * Dialog, the setup sub-page, the lifecycle order of the setup actions, the one-layer-at-a-time Back and Escape
 * model, the hold during a change, the notices under the modal and the privacy sweep.
 *
 * The native side is a fake `__TAURI_INTERNALS__`: it proves the frontend only. The mock records every command
 * together with two facts read from the DOM at the moment the command arrives (the credential fields and the
 * foreground-reason line), so the order and the gating of a lifecycle change are observed, not assumed. The English
 * strings are asserted verbatim on purpose: the UI language is fixed, and a changed sentence is a change to review.
 */

// A fixed locale and zone make the rendered times deterministic: 24-hour clock, UTC.
test.use({ locale: 'en-GB', timezoneId: 'UTC' });

type Kind = 'dropbox' | 'webdav';

interface MockProvider {
  kind: Kind;
  destination: string;
  verification: 'unverified' | 'verified' | 'failed';
  active: boolean;
  appKey: string | null;
  webdavAuthMode: 'basic' | 'bearer' | null;
  credentialPresent: boolean;
}

interface MockConsent { destination: string; disclosureVersion: 4; categories: string[] }

interface MockSnapshot {
  secureStorage: 'available' | 'unavailable';
  provider: MockProvider | null;
  consent: MockConsent | null;
  lastSuccess: { scope: { configurationId: string; kind: Kind; destination: string }; completedAt: string } | null;
}

/** A book the library has removed: a retained native row or a journal-only tombstone (bible 6.8, Removed books). */
interface RemovedSeed {
  title: string;
  author: string;
  filename: string;
  source: 'native' | 'journal';
}

interface MockOptions {
  snapshot: MockSnapshot;
  /** The removed books: each has a live book operation and a tombstone over it in the journal. */
  removed?: RemovedSeed[];
  /** How the native Restore answers; a test may change it later through `__mock.restoreMode`. */
  restoreMode?: 'ok' | 'hold' | 'refused' | 'reject';
  /** Books held on this device. */
  localBooks?: number;
  /** Books only the journal knows: the cards that are not on this device. */
  journalBooks?: number;
  readMode?: 'ok' | 'hold' | 'fail';
  connectMode?: 'ok' | 'hold' | 'reject' | 'verification-failed';
  disconnectMode?: 'ok' | 'hold' | 'reject' | 'reject-after-revoke' | 'reject-storage-unavailable';
  reauthorizeMode?: 'ok' | 'reject';
  /** The provider reply of a foreground run is held until the test releases it. */
  gateProvider?: boolean;
  providerMode?: 'ok' | 'fail';
  /** The completion time a successful foreground run reports. */
  runCompletedAt?: string;
  /** Pretend to be the Android WebView and let the test fire the system Back event. */
  android?: boolean;
}

interface Call { name: string; /** Credential fields at the moment of the call. */ secrets: string; /** The foreground-reason line was on screen. */ reason: boolean }

interface MockApi {
  calls: Call[];
  snapshot: MockSnapshot;
  readMode: string;
  connectMode: string;
  disconnectMode: string;
  reauthorizeMode: string;
  providerMode: string;
  restoreMode: string;
  /** Every Restore request that reached the native side. */
  restores: { bookId: string; reviewedHeads: string[] }[];
  finishTerminals: string[];
  registered: number;
  removed: number;
  releaseReads(): void;
  releaseConnect(): void;
  releaseDisconnect(): void;
  releaseProvider(): void;
  releaseRestore(): void;
  backPress(): void;
}

declare global {
  interface Window { __mock: MockApi; __inserted: string[] }
}

const CATEGORIES = ['library-metadata', 'highlights-and-notes', 'per-device-progress', 'referenced-epub-files', 'book-covers'];
const DESTINATION = 'https://dav.example.test/books';
const DESTINATION_LABEL = 'dav.example.test/books';
const SCOPE_ID = 'configuration-1';
const UNREADABLE = 'Can’t be read';
const DISCONNECT_FAILED = 'Couldn’t disconnect. Nothing was changed.';
const DISCONNECT_CREDENTIAL_KEPT = 'Disconnected. The saved sign-in couldn’t be deleted from secure storage, but minima no longer uses it.';

const destinationOf = (kind: Kind) => (kind === 'dropbox' ? '/' : DESTINATION);

function providerOf(kind: Kind, extra: Partial<MockProvider> = {}): MockProvider {
  return {
    kind,
    destination: destinationOf(kind),
    verification: 'verified',
    active: true,
    appKey: kind === 'dropbox' ? 'demo-app-key' : null,
    webdavAuthMode: kind === 'webdav' ? 'basic' : null,
    credentialPresent: true,
    ...extra,
  };
}

/** A verified, active, consented provider; every field is overridable to build the other states. */
function snapshotOf(kind: Kind, extra: Partial<MockSnapshot> & { provider?: Partial<MockProvider> } = {}): MockSnapshot {
  const provider = providerOf(kind, extra.provider);
  return {
    secureStorage: 'available',
    provider,
    consent: { destination: provider.destination, disclosureVersion: 4, categories: CATEGORIES },
    lastSuccess: null,
    ...extra,
    ...{ provider },
  };
}

const NONE: MockSnapshot = { secureStorage: 'available', provider: null, consent: null, lastSuccess: null };

const successAt = (kind: Kind, completedAt: string): NonNullable<MockSnapshot['lastSuccess']> =>
  ({ scope: { configurationId: SCOPE_ID, kind, destination: destinationOf(kind) }, completedAt });

/**
 * Installs the native mock. It answers the settings surface, the foreground ticket and the journal commands the
 * library reaches and throws on every other command, so an unexpected call fails the test instead of passing.
 */
async function install(page: Page, options: MockOptions) {
  await page.addInitScript(({ options, categories, destination }) => {
    const idOf = (index: number) => String(index + 1).padStart(64, '0');
    const operationId = (index: number) => '00000000-0000-4000-8000-' + String(index + 1).padStart(12, '0');
    const local = Array.from({ length: options.localBooks ?? 1 }, (_, index) => ({
      id: idOf(index), title: 'Local ' + index, author: 'Author', filename: 'local-' + index + '.epub',
    }));
    const journalOperations = Array.from({ length: options.journalBooks ?? 0 }, (_, index) => ({
      kind: 'book', id: operationId(index), bookId: idOf(5000 + index), parents: [],
      value: {
        title: 'Cloud ' + index, author: 'Author', filename: 'cloud-' + index + '.epub', subtitle: null, titleSort: 'Cloud ' + index,
        authors: [{ name: 'Author', sort: 'Author' }], published: null, series: null, seriesIndex: null, publisher: null,
        language: null, isbn10: null, isbn13: null, subjects: [], pages: null,
      },
    }));
    const removedSeeds: RemovedSeed[] = options.removed ?? [];
    const removedId = (index: number) => idOf(7000 + index);
    const bookValue = (seed: RemovedSeed) => ({
      title: seed.title, author: seed.author, filename: seed.filename, subtitle: null, titleSort: seed.title,
      authors: seed.author === '' ? [] : [{ name: seed.author, sort: seed.author }], published: null, series: null,
      seriesIndex: null, publisher: null, language: null, isbn10: null, isbn13: null, subjects: [], pages: null,
    });
    // Each removed book is a live book operation and a tombstone over it, the shape the native removal writes.
    const removedOperations = removedSeeds.flatMap((seed, index) => [
      { kind: 'book', id: operationId(100 + index * 2), bookId: removedId(index), parents: [], value: bookValue(seed) },
      { kind: 'book', id: operationId(101 + index * 2), bookId: removedId(index), parents: [operationId(100 + index * 2)], value: null },
    ]);
    const restored = new Set<number>();
    let documentText = JSON.stringify({
      version: 1, deviceId: '00000000-0000-4000-8000-000000000001', observed: {},
      journal: { version: 2, operations: [...journalOperations, ...removedOperations] },
    });
    let heldRestore: (() => void) | null = null;
    let revision = 1;
    let watermark = 0;
    let heldReads: (() => void)[] = [];
    let pendingConnect: { input: Record<string, unknown>; resolve(value: unknown): void; reject(reason: unknown): void } | null = null;
    let pendingDisconnect: ((value: unknown) => void) | null = null;
    let providerRelease: (() => void) | null = null;
    let providerReleased = false;
    let providerRequests = 0;
    const callbacks = new Map<number, (message: unknown) => void>();
    const indexes = new Map<number, number>();
    const live: number[] = [];
    let nextCallback = 1;

    const view = () => ({ ...mock.snapshot, admissionWatermark: String(watermark) });
    const revoke = () => {
      const { provider } = mock.snapshot;
      if (provider) mock.snapshot.provider = { ...provider, active: false, credentialPresent: false, webdavAuthMode: null };
      mock.snapshot.consent = null;
      mock.snapshot.lastSuccess = null;
      return view();
    };
    const applyConnect = (input: Record<string, any>) => {
      if (input.consent !== undefined) {
        if (
          input.consent.disclosureVersion !== 4 || input.consent.destination !== input.destination ||
          JSON.stringify(input.consent.categories) !== JSON.stringify(categories)
        ) throw { code: 'invalid-request', message: 'the disclosure is not exact' };
        mock.snapshot.consent = { destination: input.consent.destination, disclosureVersion: 4, categories: [...categories] };
      }
      mock.snapshot.provider = {
        kind: input.kind, destination: input.destination, verification: 'verified', active: true,
        appKey: input.appKey ?? null, webdavAuthMode: input.kind === 'webdav' ? 'basic' : null, credentialPresent: true,
      };
      return { kind: input.kind, session: 1, destination: input.destination };
    };
    const secretsOnScreen = () =>
      [...document.querySelectorAll<HTMLInputElement>('input[type=password], #sync-username')].map(field => field.value).join('');

    const mock: MockApi = {
      calls: [],
      snapshot: structuredClone(options.snapshot),
      readMode: options.readMode ?? 'ok',
      connectMode: options.connectMode ?? 'ok',
      disconnectMode: options.disconnectMode ?? 'ok',
      reauthorizeMode: options.reauthorizeMode ?? 'ok',
      providerMode: options.providerMode ?? 'ok',
      restoreMode: options.restoreMode ?? 'ok',
      restores: [],
      finishTerminals: [],
      registered: 0,
      removed: 0,
      releaseReads() {
        mock.readMode = 'ok';
        const waiting = heldReads;
        heldReads = [];
        for (const release of waiting) release();
      },
      releaseConnect() {
        const held = pendingConnect;
        pendingConnect = null;
        try { held?.resolve(applyConnect(held.input)); } catch (reason) { held?.reject(reason); }
      },
      releaseDisconnect() { pendingDisconnect?.(revoke()); pendingDisconnect = null; },
      releaseProvider() { providerReleased = true; providerRelease?.(); providerRelease = null; },
      releaseRestore() { mock.restoreMode = 'ok'; heldRestore?.(); heldRestore = null; },
      backPress() {
        const id = live[live.length - 1];
        const index = indexes.get(id) ?? 0;
        indexes.set(id, index + 1);
        callbacks.get(id)?.({ index, message: { canGoBack: false } });
      },
    };
    window.__mock = mock;
    window.__inserted = [];
    // Every row or danger control the page inserts, named by what it is: the provider row, the Last synchronized
    // row, Disconnect, or the title of any other row (the Removed books row).
    const rowSelector = '.settings-row, .settings-danger, [data-last-synchronized]';
    const inserted = (element: Element) => {
      if (element.hasAttribute('data-provider-state')) return 'provider row';
      if (element.hasAttribute('data-last-synchronized')) return 'last synchronized row';
      if (element.classList.contains('settings-danger')) return 'danger control';
      return (element.textContent ?? '').trim();
    };
    new MutationObserver(records => {
      for (const record of records) {
        for (const node of record.addedNodes) {
          if (!(node instanceof Element)) continue;
          const rows = [node, ...node.querySelectorAll(rowSelector)].filter(element => element.matches(rowSelector));
          for (const row of rows) window.__inserted.push(inserted(row));
        }
      }
    }).observe(document, { childList: true, subtree: true });

    if (options.android) {
      Object.defineProperty(navigator, 'userAgent', { get: () => 'Mozilla/5.0 (Linux; Android 14; test) minima-e2e', configurable: true });
    }

    Object.assign(window, {
      isTauri: true,
      __TAURI_INTERNALS__: {
        transformCallback: (callback: (message: unknown) => void) => { const id = nextCallback++; callbacks.set(id, callback); return id; },
        unregisterCallback: (id: number) => { callbacks.delete(id); },
        invoke: async (command: string, args: Record<string, any> = {}) => {
          mock.calls.push({ name: command, secrets: secretsOnScreen(), reason: !!document.querySelector('[data-sync-foreground-reason]') });
          switch (command) {
            case 'plugin:app|register_listener':
              mock.registered += 1;
              live.push(args.handler.id);
              return null;
            case 'plugin:app|remove_listener':
              mock.removed += 1;
              live.length = 0;
              return null;
            case 'list_reading_marks': return { items: [] };
            case 'list_library': return local;
            case 'list_materialization_catalog':
              return {
                revision,
                pendingCapture: false,
                items: removedSeeds.flatMap((seed, index) => seed.source === 'native' && !restored.has(index)
                  ? [{
                      metadata: { id: removedId(index), title: seed.title, author: seed.author, filename: seed.filename },
                      content: { kind: 'absent', generation: 0 },
                      removed: true,
                      recoverability: { kind: 'missing' },
                    }]
                  : []),
              };
            case 'read_reading_state_v2': return null;
            case 'acquire_book_lease': return { kind: 'acquired', leaseId: '00000000-0000-4000-8000-0000000000ee' };
            case 'release_book_lease': return { released: true };
            case 'restore_sync_publication': {
              const input = args.input as { bookId: string; reviewedHeads: string[]; operationId: string };
              mock.restores.push({ bookId: input.bookId, reviewedHeads: input.reviewedHeads });
              if (mock.restoreMode === 'hold') await new Promise<void>(resolve => { heldRestore = resolve; });
              if (mock.restoreMode === 'reject') throw { code: 'storage-error', message: 'native rejection' };
              if (mock.restoreMode === 'refused') return { kind: 'refused', reason: 'stale-review' };
              const index = removedSeeds.findIndex((_, position) => removedId(position) === input.bookId);
              const seed = removedSeeds[index];
              // A live descendant of the reviewed tombstones, as the native restore appends it.
              const document = JSON.parse(documentText);
              document.journal.operations.push({
                kind: 'book', id: input.operationId, bookId: input.bookId, parents: input.reviewedHeads, value: bookValue(seed),
              });
              documentText = JSON.stringify(document);
              revision += 1;
              restored.add(index);
              if (seed.source === 'native') {
                local.push({ id: input.bookId, title: seed.title, author: seed.author, filename: seed.filename });
              }
              return { kind: 'applied', revision };
            }
            case 'supports_obsidian_file_export': return false;
            case 'backfill_catalog_metadata': return { updated: 0, remaining: 0, failed: 0 };
            case 'settings_load': return [];
            case 'read_vault': return { supported: false, name: null, reachable: false, folderPicker: false };
            case 'upload_cover_object': return { status: 'no-thumbnail' };
            case 'download_cover_object': return { status: 'held' };
            case 'download_remote_object': return { status: 'missing' };
            case 'cancel_remote_download': return { status: 'not-running' };
            case 'read_sync_settings': {
              if (mock.readMode === 'fail') throw { code: 'storage-error', message: 'read refused' };
              if (mock.readMode === 'hold') {
                await new Promise<void>(resolve => { heldReads.push(resolve); });
              }
              return view();
            }
            case 'connect_sync_provider': {
              if (mock.connectMode === 'reject') throw { code: 'provider-request-failed', message: 'native rejection' };
              if (mock.connectMode === 'verification-failed') {
                mock.snapshot.provider = {
                  kind: args.input.kind, destination: args.input.destination, verification: 'failed', active: false,
                  appKey: args.input.appKey ?? null, webdavAuthMode: args.input.kind === 'webdav' ? 'basic' : null,
                  credentialPresent: false,
                };
                throw { code: 'verification-failed', message: 'native rejection' };
              }
              if (mock.connectMode === 'hold') {
                return await new Promise((resolve, reject) => { pendingConnect = { input: args.input, resolve, reject }; });
              }
              return applyConnect(args.input);
            }
            case 'cancel_sync_connect': {
              const held = pendingConnect;
              pendingConnect = null;
              held?.reject({ code: 'cancelled', message: 'The operation was cancelled; nothing was changed.' });
              return { cancelled: held !== null };
            }
            case 'reauthorize_sync_provider': {
              if (mock.reauthorizeMode === 'reject') throw { code: 'provider-request-failed', message: 'native rejection' };
              const { provider } = mock.snapshot;
              return { kind: provider?.kind ?? 'dropbox', session: 2, destination: provider?.destination ?? '/' };
            }
            case 'disconnect_sync_provider': {
              if (mock.disconnectMode === 'hold') return await new Promise(resolve => { pendingDisconnect = resolve; });
              if (mock.disconnectMode === 'reject') throw { code: 'contention', message: 'SENTINEL-PROVIDER-TEXT' };
              if (mock.disconnectMode === 'reject-storage-unavailable') throw { code: 'secure-storage-unavailable', message: 'SENTINEL-PROVIDER-TEXT' };
              if (mock.disconnectMode === 'reject-after-revoke') {
                revoke();
                throw { code: 'secure-storage-error', message: 'SENTINEL-PROVIDER-TEXT' };
              }
              return revoke();
            }
            case 'acquire_sync_session': {
              if (BigInt(args.input.requestId) <= BigInt(watermark)) throw { code: 'stale-session', message: 'stale admission' };
              watermark = Number(args.input.requestId);
              const kind = mock.snapshot.provider?.kind ?? 'webdav';
              const target = mock.snapshot.provider?.destination ?? destination;
              return {
                requestId: args.input.requestId, runId: 'run-1', provider: { kind, session: 1, destination: target },
                scope: { configurationId: 'configuration-1', kind, destination: target }, lastSuccess: null,
              };
            }
            case 'cancel_sync_run': return { cancelRequested: true };
            case 'finish_sync_run': {
              mock.finishTerminals.push(args.input.terminal);
              if (args.input.terminal !== 'reconciled') return { terminal: args.input.terminal };
              const kind = mock.snapshot.provider?.kind ?? 'webdav';
              return {
                terminal: 'reconciled',
                lastSuccess: {
                  scope: { configurationId: 'configuration-1', kind, destination: mock.snapshot.provider?.destination ?? destination },
                  completedAt: options.runCompletedAt ?? '2026-01-02T03:04:05Z',
                },
              };
            }
            case 'read_sync_snapshot': return { revision, document: documentText, pending: null };
            case 'commit_sync_snapshot':
              if (args.revision !== revision) return false;
              documentText = String(args.document);
              revision += 1;
              return true;
            case 'sync_provider_request': {
              providerRequests += 1;
              if (options.gateProvider && !providerReleased) await new Promise<void>(resolve => { providerRelease = resolve; });
              if (mock.providerMode === 'fail') throw { code: 'provider-request-failed', message: 'provider text' };
              const request = args.request as { method: string; url: string };
              if (request.url.endsWith('/download')) {
                return { status: 409, headers: {}, body: JSON.stringify({ error: { '.tag': 'path', path: { '.tag': 'not_found' } } }) };
              }
              if (request.url.endsWith('/upload')) return { status: 200, headers: {}, body: JSON.stringify({ rev: 'revision-1' }) };
              if (request.method === 'GET') return { status: 404, headers: {}, body: '' };
              return { status: 201, headers: {}, body: '' };
            }
            default:
              throw new Error('Unexpected native command: ' + command);
          }
        },
      },
    });
  }, { options, categories: CATEGORIES, destination: DESTINATION });
}

const calls = (page: Page) => page.evaluate(() => window.__mock.calls);
const names = async (page: Page) => (await calls(page)).map(call => call.name);

/** The commands recorded after `from` (a call count taken earlier), restricted to `only`. */
async function since(page: Page, from: number, only: string[]) {
  return (await calls(page)).slice(from).filter(call => only.includes(call.name));
}

/** Waits until the command log stops growing, so a count taken afterwards is not racing the startup reads. */
async function quiet(page: Page) {
  let last = -1;
  for (let stable = 0; stable < 3;) {
    const length = (await calls(page)).length;
    stable = length === last ? stable + 1 : 0;
    last = length;
    await page.evaluate(() => new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
  }
}

const gear = (page: Page) => page.getByRole('button', { name: 'Settings', exact: true });
const pageBack = (page: Page) => settingsPage(page).getByRole('button', { name: 'Back', exact: true });
const providerRow = (page: Page) => settingsPage(page).locator('button.settings-row[data-provider-state]');
const lastRow = (page: Page) => settingsPage(page).locator('[data-last-synchronized]');
const disconnectButton = (page: Page) => settingsPage(page).getByRole('button', { name: 'Disconnect', exact: true });
const confirmDialog = (page: Page) => page.locator('dialog.confirm-dialog');
const confirmButton = (page: Page) => confirmDialog(page).getByRole('button', { name: 'Disconnect', exact: true });
const statusRegion = (page: Page) => page.locator('section[aria-label="Synchronization status"] [role="status"]');

/** Opens the app with the mock installed and waits for the library. */
async function start(page: Page, options: MockOptions) {
  await install(page, options);
  await page.goto('/');
  await expect(page.getByRole('heading', { name: 'minima' })).toBeVisible();
}

async function fillWebdav(page: Page, secret = 'local-only-password') {
  const form = syncPanel(page);
  await form.getByLabel('Provider', { exact: true }).selectOption('webdav');
  await form.getByLabel('WebDAV folder', { exact: true }).fill(DESTINATION);
  await form.getByLabel('WebDAV user name', { exact: true }).fill('reader');
  await form.getByLabel('WebDAV password', { exact: true }).fill(secret);
}

/**
 * The page draws the Removed books row and no other row: no provider row, no Last synchronized row. It is the one
 * row that needs neither a provider nor a read snapshot (bible 6.8).
 */
async function expectOnlyRemovedBooksRow(page: Page) {
  await expect(settingsPage(page).locator('.settings-row')).toHaveCount(1);
  await expect(settingsPage(page).getByRole('button', { name: REMOVED_BOOKS_ROW })).toBeVisible();
  await expect(providerRow(page)).toHaveCount(0);
  await expect(lastRow(page)).toHaveCount(0);
}

/** No Tab press moves the focus behind the modal; it stays inside `container`: the modal keeps what is behind it out of reach. */
async function expectTabStaysInside(page: Page, container: Locator, presses = 8) {
  for (let press = 0; press < presses; press += 1) {
    await page.keyboard.press('Tab');
    // Past the last control the focus may leave the page for the browser itself (the body), never for what is behind.
    expect(await container.evaluate(element => element.contains(document.activeElement) || document.activeElement === document.body)).toBe(true);
  }
}

test.describe('the gear', () => {
  test('the gear follows Synchronize now and Import EPUB in the header, in DOM and Tab order', async ({ page }) => {
    await start(page, { snapshot: NONE });

    const labels = await page.locator('header button').evaluateAll(buttons => buttons.map(button => button.getAttribute('aria-label')));
    expect(labels).toEqual(['Synchronize now', 'Import EPUB', 'Settings']);
    await syncNow(page).focus();
    await page.keyboard.press('Tab');
    await page.keyboard.press('Tab');
    await expect(gear(page)).toBeFocused();
  });

  test('the gear is absent in the reader and comes back when the book closes', async ({ page }) => {
    const fixture = Buffer.from(zipSync({
      mimetype: [strToU8('application/epub+zip'), { level: 0 }],
      'META-INF/container.xml': strToU8('<container xmlns="urn:oasis:names:tc:opendocument:xmlns:container" version="1.0"><rootfiles><rootfile full-path="book.opf" media-type="application/oebps-package+xml"/></rootfiles></container>'),
      'book.opf': strToU8('<package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="id"><metadata xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:identifier id="id">urn:uuid:minima-gear</dc:identifier><dc:title>Gear Fixture</dc:title><dc:language>en</dc:language><meta property="dcterms:modified">2026-01-01T00:00:00Z</meta></metadata><manifest><item id="nav" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav"/><item id="one" href="one.xhtml" media-type="application/xhtml+xml"/></manifest><spine><itemref idref="one"/></spine></package>'),
      'nav.xhtml': strToU8('<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops"><head><title>Contents</title></head><body><nav epub:type="toc"><ol><li><a href="one.xhtml">Chapter 1</a></li></ol></nav></body></html>'),
      'one.xhtml': strToU8('<html xmlns="http://www.w3.org/1999/xhtml"><head><title>One</title></head><body><h1>Chapter 1</h1><p>A quiet page for the gear test.</p></body></html>'),
    }));
    await page.goto('/');
    await expect(gear(page)).toBeVisible();

    await page.locator('input[type=file]').setInputFiles({ name: 'gear.epub', mimeType: 'application/epub+zip', buffer: fixture });
    const status = page.getByRole('button', { name: /(min left in chapter|End of chapter|Chapter time unavailable)/ });
    await expect(status).toBeVisible({ timeout: 15000 });
    await expect(gear(page)).toHaveCount(0);

    await page.getByRole('button', { name: 'Reading controls', exact: true }).press('Enter');
    await page.getByRole('button', { name: 'Library', exact: true }).click();
    await expect(gear(page)).toBeVisible();
  });

  test('the gear stays enabled during a foreground run and during a settings change', async ({ page }) => {
    await start(page, { snapshot: snapshotOf('webdav'), gateProvider: true });
    await openSyncPanel(page);
    await expect(statusRegion(page)).toHaveAttribute('data-sync-state', 'idle');
    await page.getByRole('button', { name: 'Synchronize now', exact: true }).click();
    await expect(statusRegion(page)).toHaveAttribute('data-sync-state', 'synchronizing');

    await expect(gear(page)).toBeEnabled();

    await page.evaluate(() => { window.__mock.disconnectMode = 'hold'; window.__mock.releaseProvider(); });
    await openSettings(page);
    await confirmDisconnect(page);
    await expect(disconnectButton(page)).toBeDisabled();
    await expect(page.locator('header button[aria-label="Settings"]')).toBeEnabled();
    await page.evaluate(() => window.__mock.releaseDisconnect());
    await expect(providerRow(page)).toHaveAttribute('data-provider-state', 'inactive');
  });
});

/** The calls but the two local reads of the Obsidian section, which it makes each time the page is drawn. */
const callsBeyondExport = async (page: Page) => (await names(page)).filter(name => name !== 'settings_load' && name !== 'read_vault');

test.describe('the page', () => {
  test('opens one modal page with Back, the title, the device-local sentence, the Synchronization section and the three inert sections', async ({ page }) => {
    await start(page, { snapshot: snapshotOf('dropbox') });

    await openSettings(page);

    await expect(page.locator('dialog[open]')).toHaveCount(1);
    await expect(page.getByRole('dialog', { name: 'Settings' })).toBeVisible();
    await expect(settingsPage(page).getByRole('heading', { level: 2 })).toHaveText('Settings');
    await expect(settingsPage(page).getByText('These settings stay on this device.', { exact: true })).toBeVisible();
    await expect(settingsPage(page).getByRole('heading', { level: 3 })).toHaveText([...SETTINGS_SECTIONS]);
    await expect(settingsPage(page).getByRole('button', { name: REMOVED_BOOKS_ROW })).toBeVisible();
    await expect(pageBack(page)).toBeFocused();
    await expectTabStaysInside(page, settingsPage(page));
  });

  test('opening Settings and its sub-page sends no call but the export reads when the snapshot is ready', async ({ page }) => {
    await start(page, { snapshot: snapshotOf('dropbox') });
    await expect(page.getByRole('button', { name: /^Local 0 / })).toBeVisible();
    await quiet(page);
    const before = (await callsBeyondExport(page)).length;

    await openSyncSetup(page);
    await pageBack(page).click();
    await closeSettings(page);

    expect((await callsBeyondExport(page)).length).toBe(before);
  });

  test('a failed startup read is read once more on opening, shown as unreadable and never retried by itself', async ({ page }) => {
    await page.clock.install();
    await start(page, { snapshot: snapshotOf('dropbox'), readMode: 'fail' });
    await expect(page.getByRole('button', { name: /^Local 0 / })).toBeVisible();
    await quiet(page);
    const reads = async () => (await names(page)).filter(name => name === 'read_sync_settings').length;
    const atStartup = await reads();

    await openSettings(page);

    await expect(settingsPage(page).getByText(UNREADABLE, { exact: true })).toBeVisible();
    await expectOnlyRemovedBooksRow(page);
    expect(await reads()).toBe(atStartup + 1);
    await page.clock.runFor(5000);
    expect(await reads()).toBe(atStartup + 1);

    await page.evaluate(() => { window.__mock.readMode = 'ok'; });
    await closeSettings(page);
    await openSettings(page);
    await expect(providerRow(page)).toHaveAttribute('data-provider-state', 'connected');
    await expect(settingsPage(page).getByText(UNREADABLE, { exact: true })).toHaveCount(0);
  });

  test('no row is inserted before the snapshot is read, and the rows appear in place when it is', async ({ page }) => {
    await start(page, { snapshot: snapshotOf('dropbox'), readMode: 'hold' });

    await openSettings(page);

    await expect(settingsPage(page).getByRole('heading', { level: 3 })).toHaveText([...SETTINGS_SECTIONS]);
    await expectOnlyRemovedBooksRow(page);
    await expect(disconnectButton(page)).toHaveCount(0);
    await expect(settingsPage(page).getByText(SETTINGS.notConnected)).toHaveCount(0);
    expect(await page.evaluate(() => window.__inserted)).toEqual([SETTINGS.removedBooks]);

    await page.evaluate(() => window.__mock.releaseReads());

    await expect(providerRow(page)).toHaveAttribute('data-provider-state', 'connected');
    await expect(lastRow(page)).toBeVisible();
    await expect(disconnectButton(page)).toBeVisible();
    // The Removed books row was drawn before the read and stayed where it was: it is inserted exactly once.
    expect((await page.evaluate(() => window.__inserted)).filter(name => name === SETTINGS.removedBooks)).toHaveLength(1);
  });
});

interface StateCase {
  state: string;
  disconnect: boolean;
  build(kind: Kind): MockSnapshot;
  title(name: string): string;
  detail(name: string, kind: Kind): string;
}

const NAME = { dropbox: 'Dropbox', webdav: 'WebDAV' } as const;

const STATE_CASES: StateCase[] = [
  {
    state: 'secure-storage-unavailable', disconnect: false,
    build: kind => snapshotOf(kind, { secureStorage: 'unavailable' }),
    title: name => name, detail: () => 'Secure storage isn’t available on this device.',
  },
  {
    state: 'failed', disconnect: false,
    build: kind => snapshotOf(kind, { provider: { verification: 'failed' } }),
    title: name => name, detail: () => 'The last synchronization didn’t work.',
  },
  {
    state: 'inactive', disconnect: false,
    build: kind => snapshotOf(kind, { provider: { active: false, credentialPresent: false }, consent: null }),
    title: () => 'Not connected', detail: name => name + ' · connect again to synchronize',
  },
  {
    state: 'needs-authorization', disconnect: true,
    build: kind => snapshotOf(kind, { provider: { credentialPresent: false } }),
    title: name => name, detail: () => 'Authorization is needed. Connect again to continue.',
  },
  {
    state: 'needs-approval', disconnect: true,
    build: kind => snapshotOf(kind, { consent: null }),
    title: name => name, detail: () => 'Your approval is needed before minima can synchronize.',
  },
  {
    state: 'needs-approval', disconnect: true,
    build: kind => snapshotOf(kind, { consent: { destination: 'https://other.example.test/', disclosureVersion: 4, categories: CATEGORIES } }),
    title: name => name, detail: () => 'Your approval is needed before minima can synchronize.',
  },
  {
    state: 'connected', disconnect: true,
    build: kind => snapshotOf(kind, kind === 'webdav' ? { provider: { destination: 'https://sentinel-user:sentinel-pass@' + DESTINATION_LABEL.replace('/books', '/books/') } } : {}),
    title: name => name,
    detail: (_name, kind) => (kind === 'dropbox' ? 'Connected · its own folder in Dropbox (Apps)' : 'Connected · ' + DESTINATION_LABEL),
  },
];

test.describe('provider row and Disconnect per state', () => {
  test('with no provider the row reads Not connected on one line and Disconnect is absent', async ({ page }) => {
    await start(page, { snapshot: NONE });

    await openSettings(page);

    await expect(providerRow(page)).toHaveAttribute('data-provider-state', 'none');
    await expect(providerRow(page).locator('.settings-row-text > span')).toHaveText(['Not connected']);
    await expect(disconnectButton(page)).toHaveCount(0);
    await expect(lastRow(page).locator('.settings-detail')).toHaveText('Not yet synchronized');
  });

  for (const kind of ['dropbox', 'webdav'] as const) {
    STATE_CASES.forEach((entry, index) => {
      test(kind + ' ' + entry.state + ' (case ' + index + '): row text, "Connected" only when connected, Disconnect ' + (entry.disconnect ? 'present' : 'absent'), async ({ page }) => {
        const name = NAME[kind];
        const snapshot = entry.build(kind);
        if (kind === 'webdav' && entry.state === 'connected' && snapshot.provider && snapshot.consent) {
          snapshot.consent = { ...snapshot.consent, destination: snapshot.provider.destination };
        }
        await start(page, { snapshot });

        await openSettings(page);

        const row = providerRow(page);
        await expect(row).toHaveAttribute('data-provider-state', entry.state);
        await expect(row.locator('.settings-row-text > span').nth(0)).toHaveText(entry.title(name));
        await expect(row.locator('.settings-detail')).toHaveText(entry.detail(name, kind));
        const rowText = await row.innerText();
        expect(/Connected/.test(rowText)).toBe(entry.state === 'connected');
        expect(await settingsPage(page).innerText()).not.toContain('sentinel');
        await expect(disconnectButton(page)).toHaveCount(entry.disconnect ? 1 : 0);
      });
    });
  }

  test('Disconnect is drawn in the Paper danger colour with its text label', async ({ page }) => {
    await start(page, { snapshot: snapshotOf('dropbox') });

    await openSettings(page);

    await expect(disconnectButton(page)).toHaveCSS('color', 'rgb(158, 47, 34)');
  });
});

test.describe('Last synchronized', () => {
  const NOW = '2026-12-23T14:30:00Z';

  async function open(page: Page, options: Partial<MockOptions> & { completedAt: string | null; snapshot?: MockSnapshot }) {
    await page.clock.install({ time: new Date(NOW) });
    const base = options.snapshot ?? snapshotOf('webdav');
    base.lastSuccess = options.completedAt === null ? null : successAt('webdav', options.completedAt);
    await start(page, { ...options, snapshot: base });
    await expect(page.getByRole('heading', { name: 'minima' })).toBeVisible();
    await openSettings(page);
  }

  const detail = (page: Page) => lastRow(page).locator('.settings-detail');

  test('today reads as the time and the shelf counts, taken from local and cloud cards', async ({ page }) => {
    await open(page, { completedAt: '2026-12-23T14:12:00Z', localBooks: 7, journalBooks: 2 });

    await expect(lastRow(page).locator('.settings-row-text > span').nth(0)).toHaveText('Last synchronized');
    await expect(detail(page)).toHaveText('Today at 14:12 · 9 books, 2 not on this device');
  });

  test('one local book and no cloud card read as 1 book with no second clause', async ({ page }) => {
    await open(page, { completedAt: '2026-12-23T14:12:00Z', localBooks: 1, journalBooks: 0 });

    await expect(detail(page)).toHaveText('Today at 14:12 · 1 book');
  });

  test('an empty shelf after a success reads as 0 books', async ({ page }) => {
    await open(page, { completedAt: '2026-12-23T14:12:00Z', localBooks: 0, journalBooks: 0 });

    await expect(detail(page)).toHaveText('Today at 14:12 · 0 books');
  });

  test('an earlier day reads as a localized date and time, never as an ISO timestamp', async ({ page }) => {
    await open(page, { completedAt: '2026-12-20T09:05:00Z', localBooks: 3, journalBooks: 0 });

    await expect(detail(page)).toHaveText(/^20 Dec 2026.*09:05 · 3 books$/);
    expect(await detail(page).innerText()).not.toMatch(/\d{4}-\d{2}-\d{2}T/);
  });

  // An unparseable completedAt (EC-20) cannot reach the page: the IPC boundary refuses it and the section reads as
  // unreadable instead. The text rule for it is covered by the sync-section unit tests.
  test('no success yet reads Not yet synchronized with no counts', async ({ page }) => {
    await open(page, { completedAt: null, localBooks: 3, journalBooks: 1 });

    await expect(detail(page)).toHaveText('Not yet synchronized');
  });

  test('a snapshot without consent carries no time and reads Not yet synchronized', async ({ page }) => {
    await open(page, { completedAt: null, snapshot: snapshotOf('webdav', { consent: null }) });

    await expect(detail(page)).toHaveText('Not yet synchronized');
  });

  // EC-21. App.svelte advances `now` on a minute timer only while a book is open with the clock extra on, so in the
  // library the page keeps "Today at" after midnight: reported as a UI defect, the expectation is the spec's.
  test('past midnight with the page open the time turns into a dated one without reopening', async ({ page }) => {
    await page.clock.install({ time: new Date('2026-12-23T23:58:30Z') });
    const snapshot = snapshotOf('webdav', { lastSuccess: successAt('webdav', '2026-12-23T23:58:00Z') });
    await start(page, { snapshot, localBooks: 2 });
    await openSettings(page);
    await expect(detail(page)).toHaveText('Today at 23:58 · 2 books');

    await page.clock.fastForward(2 * 60 * 1000);

    await expect(detail(page)).toHaveText(/^23 Dec 2026.*23:58 · 2 books$/);
  });

  test('a run that finishes while Settings is open updates the time in place and leaves the provider row alone', async ({ page }) => {
    await page.clock.install({ time: new Date(NOW) });
    const snapshot = snapshotOf('webdav', { lastSuccess: successAt('webdav', '2026-12-23T14:12:00Z') });
    await start(page, { snapshot, localBooks: 2, gateProvider: true, runCompletedAt: '2026-12-23T14:29:00Z' });
    await openSyncPanel(page);
    await expect(statusRegion(page)).toHaveAttribute('data-sync-state', 'idle');
    await page.getByRole('button', { name: 'Synchronize now', exact: true }).click();
    await expect(statusRegion(page)).toHaveAttribute('data-sync-state', 'synchronizing');
    await openSettings(page);
    await expect(detail(page)).toHaveText('Today at 14:12 · 2 books');
    const row = await providerRow(page).elementHandle();

    await page.evaluate(() => window.__mock.releaseProvider());

    await expect(detail(page)).toHaveText('Today at 14:29 · 2 books');
    expect(await row?.evaluate(element => element.isConnected && element.getAttribute('data-provider-state'))).toBe('connected');
  });

  test('a failed run leaves the previous time', async ({ page }) => {
    await page.clock.install({ time: new Date(NOW) });
    const snapshot = snapshotOf('webdav', { lastSuccess: successAt('webdav', '2026-12-23T14:12:00Z') });
    await start(page, { snapshot, localBooks: 2, gateProvider: true, providerMode: 'fail' });
    await openSyncPanel(page);
    await expect(statusRegion(page)).toHaveAttribute('data-sync-state', 'idle');
    await page.getByRole('button', { name: 'Synchronize now', exact: true }).click();
    await expect(statusRegion(page)).toHaveAttribute('data-sync-state', 'synchronizing');
    await openSettings(page);

    await page.evaluate(() => window.__mock.releaseProvider());
    await expect.poll(async () => (await page.evaluate(() => window.__mock.finishTerminals)).length).toBe(1);

    expect(await page.evaluate(() => window.__mock.finishTerminals)).not.toContain('reconciled');
    await expect(detail(page)).toHaveText('Today at 14:12 · 2 books');
  });
});

test.describe('Disconnect dialog', () => {
  test('opens a modal dialog naming the consequence, with Cancel focused and no native call yet', async ({ page }) => {
    await start(page, { snapshot: snapshotOf('dropbox') });
    await openSettings(page);

    await disconnectButton(page).click();

    await expect(confirmDialog(page)).toBeVisible();
    await expect(confirmDialog(page).getByRole('heading')).toHaveText('Disconnect Dropbox?');
    await expect(confirmDialog(page)).toContainText('Your books, highlights and notes stay on this device. Nothing is deleted from the sync folder.');
    await expect(confirmDialog(page).getByRole('button', { name: 'Cancel', exact: true })).toBeFocused();
    expect(await names(page)).not.toContain('disconnect_sync_provider');
  });

  test('names the configured provider in its title', async ({ page }) => {
    await start(page, { snapshot: snapshotOf('webdav') });
    await openSettings(page);

    await disconnectButton(page).click();

    await expect(confirmDialog(page).getByRole('heading')).toHaveText('Disconnect WebDAV?');
  });

  test('Cancel closes only the dialog, returns the focus to Disconnect and sends no call', async ({ page }) => {
    await start(page, { snapshot: snapshotOf('dropbox') });
    await openSettings(page);
    await disconnectButton(page).click();

    await confirmDialog(page).getByRole('button', { name: 'Cancel', exact: true }).click();

    await expect(confirmDialog(page)).toHaveCount(0);
    await expect(settingsPage(page)).toBeVisible();
    await expect(disconnectButton(page)).toBeFocused();
    expect(await names(page)).not.toContain('disconnect_sync_provider');
  });

  test('Escape closes only the dialog, returns the focus to Disconnect and sends no call', async ({ page }) => {
    await start(page, { snapshot: snapshotOf('dropbox') });
    await openSettings(page);
    await disconnectButton(page).click();

    await page.keyboard.press('Escape');

    await expect(confirmDialog(page)).toHaveCount(0);
    await expect(settingsPage(page)).toBeVisible();
    await expect(disconnectButton(page)).toBeFocused();
    expect(await names(page)).not.toContain('disconnect_sync_provider');
  });
});

test.describe('confirmed Disconnect', () => {
  test('sends one call with no credential on screen, re-reads, shows Not connected and focuses the same provider row', async ({ page }) => {
    await start(page, { snapshot: snapshotOf('dropbox') });
    await openSettings(page);
    const row = await providerRow(page).elementHandle();
    await quiet(page);
    const from = (await calls(page)).length;

    await disconnectButton(page).click();
    await confirmButton(page).click();

    await expect(providerRow(page)).toHaveAttribute('data-provider-state', 'inactive');
    const relevant = await since(page, from, ['disconnect_sync_provider', 'read_sync_settings']);
    expect(relevant.map(call => call.name)).toEqual(['disconnect_sync_provider', 'read_sync_settings']);
    expect(relevant[0].secrets).toBe('');
    await expect(providerRow(page).locator('.settings-row-text > span').nth(0)).toHaveText('Not connected');
    await expect(providerRow(page).locator('.settings-detail')).toHaveText('Dropbox · connect again to synchronize');
    await expect(disconnectButton(page)).toHaveCount(0);
    await expect(providerRow(page)).toBeFocused();
    expect(await row?.evaluate(element => element.isConnected)).toBe(true);
  });

  test('settles the admitted run before the native call, and its stale completion never writes Last synchronized', async ({ page }) => {
    await start(page, { snapshot: snapshotOf('webdav'), gateProvider: true, runCompletedAt: '2026-12-23T14:29:00Z' });
    await openSyncPanel(page);
    await expect(statusRegion(page)).toHaveAttribute('data-sync-state', 'idle');
    await page.getByRole('button', { name: 'Synchronize now', exact: true }).click();
    await expect(statusRegion(page)).toHaveAttribute('data-sync-state', 'synchronizing');
    await openSettings(page);
    const from = (await calls(page)).length;

    await disconnectButton(page).click();
    await confirmButton(page).click();
    await expect.poll(async () => (await since(page, from, ['cancel_sync_run'])).length).toBe(1);
    await page.evaluate(() => window.__mock.releaseProvider());

    await expect(providerRow(page)).toHaveAttribute('data-provider-state', 'inactive');
    const order = (await since(page, from, ['cancel_sync_run', 'disconnect_sync_provider', 'read_sync_settings'])).map(call => call.name);
    expect(order).toEqual(['cancel_sync_run', 'disconnect_sync_provider', 'read_sync_settings']);
    expect(await page.evaluate(() => window.__mock.finishTerminals)).toEqual(['cancelled']);
    await expect(lastRow(page).locator('.settings-detail')).toHaveText('Not yet synchronized');
  });

  test('a double confirmation sends exactly one call', async ({ page }) => {
    await start(page, { snapshot: snapshotOf('dropbox'), disconnectMode: 'hold' });
    await openSettings(page);
    await disconnectButton(page).click();

    await confirmButton(page).dblclick();
    await page.keyboard.press('Enter');
    await page.keyboard.press('Enter');
    await page.evaluate(() => window.__mock.releaseDisconnect());

    await expect(providerRow(page)).toHaveAttribute('data-provider-state', 'inactive');
    expect((await names(page)).filter(name => name === 'disconnect_sync_provider')).toHaveLength(1);
  });
});

test.describe('Disconnect failure', () => {
  test('shows the fixed sentence only, still re-reads, keeps the row and focuses Disconnect; a second try clears the line first', async ({ page }) => {
    await start(page, { snapshot: snapshotOf('dropbox'), disconnectMode: 'reject' });
    await openSettings(page);
    await quiet(page);
    const from = (await calls(page)).length;

    await disconnectButton(page).click();
    await confirmButton(page).click();

    const alert = settingsPage(page).locator('p[role=alert]');
    await expect(alert).toHaveText(DISCONNECT_FAILED);
    expect(await settingsPage(page).innerText()).not.toContain('SENTINEL');
    await expect(confirmDialog(page)).toHaveCount(0);
    const relevant = (await since(page, from, ['disconnect_sync_provider', 'read_sync_settings'])).map(call => call.name);
    expect(relevant).toEqual(['disconnect_sync_provider', 'read_sync_settings']);
    await expect(providerRow(page)).toHaveAttribute('data-provider-state', 'connected');
    await expect(disconnectButton(page)).toBeFocused();

    await page.evaluate(() => { window.__mock.disconnectMode = 'hold'; });
    await disconnectButton(page).click();
    await confirmButton(page).click();
    await expect(alert).toHaveCount(0);
    await page.evaluate(() => window.__mock.releaseDisconnect());
    await expect(providerRow(page)).toHaveAttribute('data-provider-state', 'inactive');
  });

  test('a credential that could not be deleted after the revocation says the provider is disconnected and focuses the provider row', async ({ page }) => {
    await start(page, { snapshot: snapshotOf('dropbox'), disconnectMode: 'reject-after-revoke' });
    await openSettings(page);

    await disconnectButton(page).click();
    await confirmButton(page).click();

    const alert = settingsPage(page).locator('p[role=alert]');
    await expect(alert).toHaveText(DISCONNECT_CREDENTIAL_KEPT);
    expect(await settingsPage(page).innerText()).not.toContain('SENTINEL');
    await expect(providerRow(page)).toHaveAttribute('data-provider-state', 'inactive');
    await expect(disconnectButton(page)).toHaveCount(0);
    await expect(providerRow(page)).toBeFocused();
  });

  test('a secure-storage code other than a delete failure still says nothing was changed', async ({ page }) => {
    await start(page, { snapshot: snapshotOf('dropbox'), disconnectMode: 'reject-storage-unavailable' });
    await openSettings(page);

    await disconnectButton(page).click();
    await confirmButton(page).click();

    await expect(settingsPage(page).locator('p[role=alert]')).toHaveText(DISCONNECT_FAILED);
    await expect(disconnectButton(page)).toBeFocused();
  });

  test('the credential-kept line is gone when Settings is reopened', async ({ page }) => {
    await start(page, { snapshot: snapshotOf('dropbox'), disconnectMode: 'reject-after-revoke' });
    await openSettings(page);
    await disconnectButton(page).click();
    await confirmButton(page).click();
    await expect(settingsPage(page).locator('p[role=alert]')).toHaveText(DISCONNECT_CREDENTIAL_KEPT);

    await pageBack(page).click();
    await openSettings(page);

    await expect(providerRow(page)).toHaveAttribute('data-provider-state', 'inactive');
    await expect(settingsPage(page).locator('p[role=alert]')).toHaveCount(0);
  });

  test('the credential-kept line is gone after the setup sub-page is entered and left', async ({ page }) => {
    await start(page, { snapshot: snapshotOf('dropbox'), disconnectMode: 'reject-after-revoke' });
    await openSettings(page);
    await disconnectButton(page).click();
    await confirmButton(page).click();
    await expect(settingsPage(page).locator('p[role=alert]')).toHaveText(DISCONNECT_CREDENTIAL_KEPT);

    await providerRow(page).click();
    await pageBack(page).click();

    await expect(providerRow(page)).toBeFocused();
    await expect(settingsPage(page).locator('p[role=alert]')).toHaveCount(0);
  });

  test('a failed re-read replaces the rows by the unreadable sentence and focuses the page Back button', async ({ page }) => {
    await start(page, { snapshot: snapshotOf('dropbox') });
    await openSettings(page);
    await page.evaluate(() => { window.__mock.readMode = 'fail'; });

    await disconnectButton(page).click();
    await confirmButton(page).click();

    await expect(settingsPage(page).getByText(UNREADABLE, { exact: true })).toBeVisible();
    await expectOnlyRemovedBooksRow(page);
    await expect(pageBack(page)).toBeFocused();
  });
});

test.describe('the setup sub-page', () => {
  for (const [label, activate] of [
    ['a pointer click', (row: Locator) => row.click()],
    ['Enter', async (row: Locator) => { await row.focus(); await row.press('Enter'); }],
    ['Space', async (row: Locator) => { await row.focus(); await row.press('Space'); }],
  ] as const) {
    test('the provider row opens the sub-page with ' + label + ', focus on Back and no Close button', async ({ page }) => {
      await start(page, { snapshot: NONE });
      await openSettings(page);

      await activate(providerRow(page));

      await expect(syncPanel(page)).toBeVisible();
      await expect(settingsPage(page).getByRole('heading', { level: 2 })).toHaveText('Synchronization');
      await expect(pageBack(page)).toBeFocused();
      await expect(settingsPage(page).getByRole('button', { name: /^close$/i })).toHaveCount(0);
      await expect(providerRow(page)).toHaveCount(0);
      await expectTabStaysInside(page, settingsPage(page));
    });
  }

  test('with no provider the form shows the choice, the app key, the five categories in order and Connect', async ({ page }) => {
    await start(page, { snapshot: NONE });

    await openSyncSetup(page);

    await expect(syncPanel(page).getByLabel('Provider', { exact: true })).toBeVisible();
    await expect(syncPanel(page).getByLabel('Dropbox app key', { exact: true })).toBeVisible();
    const categories = syncPanel(page).locator('[data-sync-disclosure] [data-disclosure-category]');
    expect(await categories.evaluateAll(items => items.map(item => item.getAttribute('data-disclosure-category')))).toEqual(CATEGORIES);
    await expect(categories.last()).toHaveText('Cover images of your books');
    await expect(syncPanel(page).getByRole('button', { name: 'Connect', exact: true })).toBeVisible();
  });

  test('a connected WebDAV setup offers Reauthorize and Switch, shows the WebDAV fields only and no disclosure', async ({ page }) => {
    await start(page, { snapshot: snapshotOf('webdav') });

    await openSyncSetup(page);

    await expect(syncPanel(page).getByRole('button', { name: 'Reauthorize', exact: true })).toBeVisible();
    await expect(syncPanel(page).getByRole('button', { name: 'Switch provider or destination', exact: true })).toBeVisible();
    await expect(syncPanel(page).getByLabel('WebDAV folder', { exact: true })).toBeVisible();
    await expect(syncPanel(page).getByLabel('Dropbox app key', { exact: true })).toHaveCount(0);
    await expect(syncPanel(page).locator('[data-sync-disclosure]')).toHaveCount(0);
  });

  test('the provider choice follows the configured kind and the new kind after a switch', async ({ page }) => {
    await start(page, { snapshot: snapshotOf('webdav') });
    await openSyncSetup(page);
    const choice = syncPanel(page).getByLabel('Provider', { exact: true });
    await expect(choice).toHaveValue('webdav');

    await choice.selectOption('dropbox');
    await syncPanel(page).getByLabel('Dropbox app key', { exact: true }).fill('demo-app-key');
    await syncPanel(page).getByRole('button', { name: 'Switch provider or destination', exact: true }).click();
    await syncPanel(page).getByRole('button', { name: 'Confirm switch', exact: true }).click();

    await expect(choice).toHaveValue('dropbox');
    await expect(syncPanel(page).getByLabel('Dropbox app key', { exact: true })).toBeVisible();
    await expect(syncPanel(page).getByLabel('WebDAV folder', { exact: true })).toHaveCount(0);
    await expect(syncPanel(page).locator('[data-sync-disclosure]')).toHaveCount(0);
    await pageBack(page).click();
    await expect(providerRow(page).locator('.settings-detail')).toHaveText('Connected · its own folder in Dropbox (Apps)');
  });
});

test.describe('the change lifecycle of the setup actions', () => {
  const OWN = ['connect_sync_provider', 'reauthorize_sync_provider', 'disconnect_sync_provider', 'read_sync_settings'];

  async function expectBracketed(page: Page, from: number, expected: string[]) {
    await expect.poll(async () => (await since(page, from, OWN)).map(call => call.name)).toEqual(expected);
    // Every native call of the change found the credential already cleared.
    for (const call of (await since(page, from, OWN)).filter(entry => entry.name !== 'read_sync_settings')) expect(call.secrets).toBe('');
  }

  for (const mode of ['ok', 'reject'] as const) {
    test('Connect ' + (mode === 'ok' ? 'succeeding' : 'failing natively') + ' calls native with the credential cleared, then re-reads', async ({ page }) => {
      await start(page, { snapshot: NONE, connectMode: mode });
      await openSyncSetup(page);
      await fillWebdav(page);
      await quiet(page);
      const from = (await calls(page)).length;

      await syncPanel(page).getByRole('button', { name: 'Connect', exact: true }).click();

      await expectBracketed(page, from, ['connect_sync_provider', 'read_sync_settings']);
      await expect(syncPanel(page).getByLabel('WebDAV password', { exact: true })).toHaveValue('');
      if (mode === 'reject') await expect(syncPanel(page).getByRole('alert')).toHaveText('The provider request failed; check the connection and retry.');
    });
  }

  test('a failed verification shows the same sentence once, not twice', async ({ page }) => {
    await start(page, { snapshot: NONE, connectMode: 'verification-failed' });
    await openSyncSetup(page);
    await syncPanel(page).getByLabel('Dropbox app key', { exact: true }).fill('demo-app-key');
    await syncPanel(page).getByRole('button', { name: 'Connect', exact: true }).click();

    const sentence = 'Provider verification failed; reconnect the provider to retry.';
    await expect(syncPanel(page).getByRole('alert')).toHaveText(sentence);
    await expect(syncPanel(page).getByText(sentence, { exact: true })).toHaveCount(1);
  });

  for (const mode of ['ok', 'reject'] as const) {
    test('Reauthorize ' + (mode === 'ok' ? 'succeeding' : 'failing natively') + ' gates the foreground action around the call and offers it again after the re-read', async ({ page }) => {
      await start(page, { snapshot: snapshotOf('webdav'), reauthorizeMode: mode });
      await openSyncSetup(page);
      await syncPanel(page).getByLabel('WebDAV user name', { exact: true }).fill('reader');
      await syncPanel(page).getByLabel('WebDAV password', { exact: true }).fill('local-only-password');
      await quiet(page);
      const from = (await calls(page)).length;

      await syncPanel(page).getByRole('button', { name: 'Reauthorize', exact: true }).click();

      await expectBracketed(page, from, ['reauthorize_sync_provider', 'read_sync_settings']);
      expect((await since(page, from, ['reauthorize_sync_provider']))[0].reason).toBe(true);
      await expect(syncPanel(page).getByLabel('WebDAV password', { exact: true })).toHaveValue('');
      await openSyncPanel(page);
      await expect(page.getByRole('button', { name: 'Synchronize now', exact: true })).toBeEnabled();
    });
  }

  test('Switch disconnects the former provider, connects the new one and re-reads, with the gate on and the credential cleared', async ({ page }) => {
    await start(page, { snapshot: snapshotOf('dropbox') });
    await openSyncSetup(page);
    await fillWebdav(page);
    await quiet(page);
    const from = (await calls(page)).length;

    await syncPanel(page).getByRole('button', { name: 'Switch provider or destination', exact: true }).click();
    await syncPanel(page).getByRole('button', { name: 'Confirm switch', exact: true }).click();

    await expectBracketed(page, from, ['disconnect_sync_provider', 'connect_sync_provider', 'read_sync_settings']);
    expect((await since(page, from, ['disconnect_sync_provider']))[0].reason).toBe(true);
  });

  test('Disconnect from the page calls native once and re-reads', async ({ page }) => {
    await start(page, { snapshot: snapshotOf('webdav') });
    await openSettings(page);
    await quiet(page);
    const from = (await calls(page)).length;

    await confirmDisconnect(page);

    await expectBracketed(page, from, ['disconnect_sync_provider', 'read_sync_settings']);
  });
});

test.describe('Back and Escape, one layer at a time', () => {
  test('the Back arrows step sub-page, page, library, with the focus on the provider row and then the gear', async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 600 });
    await start(page, { snapshot: snapshotOf('dropbox'), localBooks: 40 });
    await expect(page.getByRole('button', { name: /^Local 0 / })).toBeVisible();
    await page.evaluate(() => window.scrollTo(0, 150));
    const scrolled = await page.evaluate(() => window.scrollY);
    await openSyncSetup(page);

    await pageBack(page).click();
    await expect(settingsPage(page)).toBeVisible();
    await expect(syncPanel(page)).toBeHidden();
    await expect(providerRow(page)).toBeFocused();

    await pageBack(page).click();
    await expect(settingsPage(page)).toBeHidden();
    await expect(gear(page)).toBeFocused();
    expect(await page.evaluate(() => window.scrollY)).toBe(scrolled);
    await expect(page.locator('dialog[open]')).toHaveCount(0);
  });

  test('Escape alone steps sub-page, page, library with the same focus targets', async ({ page }) => {
    await start(page, { snapshot: snapshotOf('dropbox') });
    await openSyncSetup(page);

    await page.keyboard.press('Escape');
    await expect(settingsPage(page)).toBeVisible();
    await expect(syncPanel(page)).toBeHidden();
    await expect(providerRow(page)).toBeFocused();

    await page.keyboard.press('Escape');
    await expect(settingsPage(page)).toBeHidden();
    await expect(gear(page)).toBeFocused();
  });

  test('a dialog over the page closes first on Escape, then the page on the next Escape', async ({ page }) => {
    await start(page, { snapshot: snapshotOf('dropbox') });
    await openSettings(page);
    await disconnectButton(page).click();

    await page.keyboard.press('Escape');
    await expect(confirmDialog(page)).toHaveCount(0);
    await expect(settingsPage(page)).toBeVisible();
    await expect(disconnectButton(page)).toBeFocused();

    await page.keyboard.press('Escape');
    await expect(settingsPage(page)).toBeHidden();
    await expect(gear(page)).toBeFocused();
  });

  test('Escape with a pending switch declines only the switch, then leaves the sub-page', async ({ page }) => {
    await start(page, { snapshot: snapshotOf('dropbox') });
    await openSyncSetup(page);
    await fillWebdav(page);
    await syncPanel(page).getByRole('button', { name: 'Switch provider or destination', exact: true }).click();
    await expect(syncPanel(page).locator('[data-switch-confirmation]')).toBeVisible();

    await page.keyboard.press('Escape');
    await expect(syncPanel(page).locator('[data-switch-confirmation]')).toHaveCount(0);
    await expect(syncPanel(page)).toBeVisible();
    expect(await names(page)).not.toContain('disconnect_sync_provider');

    await page.keyboard.press('Escape');
    await expect(syncPanel(page)).toBeHidden();
    await expect(providerRow(page)).toBeFocused();
  });

  test('Escape from a text field applies the step and discards what was typed with the unmounted form', async ({ page }) => {
    await start(page, { snapshot: NONE });
    await openSyncSetup(page);
    const appKey = syncPanel(page).getByLabel('Dropbox app key', { exact: true });
    await appKey.fill('typed-app-key');
    await expect(appKey).toBeFocused();

    await page.keyboard.press('Escape');
    await expect(syncPanel(page)).toBeHidden();
    await expect(providerRow(page)).toBeFocused();

    await providerRow(page).click();
    await expect(syncPanel(page).getByLabel('Dropbox app key', { exact: true })).toHaveValue('');
  });

  test('Escape with nothing open over the library does nothing', async ({ page }) => {
    await start(page, { snapshot: snapshotOf('dropbox') });
    await expect(page.getByRole('button', { name: /^Local 0 / })).toBeVisible();
    await quiet(page);
    const before = (await calls(page)).length;

    await page.keyboard.press('Escape');
    await quiet(page);

    await expect(page.locator('dialog[open]')).toHaveCount(0);
    await expect(page.getByRole('heading', { name: 'minima' })).toBeVisible();
    expect((await calls(page)).length).toBe(before);
  });

  test('after the deepest sequence, twice over, no dialog stays open', async ({ page }) => {
    await start(page, { snapshot: snapshotOf('dropbox') });

    for (let visit = 0; visit < 2; visit += 1) {
      await openSyncSetup(page);
      await page.keyboard.press('Escape');
      await disconnectButton(page).click();
      await expect(confirmDialog(page)).toBeVisible();
      await page.keyboard.press('Escape');
      await expect(confirmDialog(page)).toHaveCount(0);
      await page.keyboard.press('Escape');
      await expect(settingsPage(page)).toBeHidden();
      await expect(gear(page)).toBeFocused();
    }
    expect(await page.evaluate(() => document.querySelectorAll('dialog[open]').length)).toBe(0);
  });
});

test.describe('Android Back through the Tauri mock', () => {
  const pressBack = (page: Page) => page.evaluate(() => window.__mock.backPress());

  test('registers while only Settings is open, closes one layer per event and unregisters after the last', async ({ page }) => {
    await start(page, { snapshot: snapshotOf('dropbox'), android: true });
    expect(await page.evaluate(() => window.__mock.registered)).toBe(0);

    await openSettings(page);
    await expect.poll(() => page.evaluate(() => window.__mock.registered)).toBe(1);
    await providerRow(page).click();
    await expect(syncPanel(page)).toBeVisible();
    await pressBack(page);
    await expect(syncPanel(page)).toBeHidden();
    await expect(providerRow(page)).toBeFocused();
    await disconnectButton(page).click();
    await expect(confirmDialog(page)).toBeVisible();

    await pressBack(page);
    await expect(confirmDialog(page)).toHaveCount(0);
    await expect(settingsPage(page)).toBeVisible();
    await expect(disconnectButton(page)).toBeFocused();

    await pressBack(page);
    await expect(settingsPage(page)).toBeHidden();
    await expect(gear(page)).toBeFocused();
    await expect.poll(() => page.evaluate(() => window.__mock.removed)).toBe(1);
    expect(await page.evaluate(() => window.__mock.registered)).toBe(1);
    await expect(page.locator('dialog[open]')).toHaveCount(0);
  });

  test('holds during a pending connect and leaves the sub-page once the change has settled', async ({ page }) => {
    await start(page, { snapshot: NONE, android: true, connectMode: 'hold' });
    await openSyncSetup(page);
    await fillWebdav(page);
    await syncPanel(page).getByRole('button', { name: 'Connect', exact: true }).click();
    await expect(syncPanel(page).getByRole('status')).toHaveText('Connecting to the provider…');

    await pressBack(page);
    await expect(syncPanel(page)).toBeVisible();
    await syncPanel(page).getByRole('button', { name: 'Cancel', exact: true }).click();
    await expect(syncPanel(page).getByRole('status')).toHaveCount(0);

    await pressBack(page);
    await expect(syncPanel(page)).toBeHidden();
    await expect(providerRow(page)).toBeFocused();
  });
});

test.describe('hold during a change', () => {
  test('Escape and Back close nothing while a connect is pending; Cancel settles it and Escape works again', async ({ page }) => {
    await start(page, { snapshot: NONE, connectMode: 'hold' });
    await openSyncSetup(page);
    await fillWebdav(page);

    await syncPanel(page).getByRole('button', { name: 'Connect', exact: true }).click();
    await expect(syncPanel(page).getByRole('status')).toHaveText('Connecting to the provider…');

    await page.keyboard.press('Escape');
    await pageBack(page).click();
    await expect(settingsPage(page)).toBeVisible();
    await expect(syncPanel(page)).toBeVisible();
    await expect(syncPanel(page).getByRole('status')).toBeVisible();
    await expect(page.locator('dialog.settings-page[open]')).toHaveCount(1);

    await syncPanel(page).getByRole('button', { name: 'Cancel', exact: true }).click();
    await expect.poll(async () => (await names(page)).includes('cancel_sync_connect')).toBe(true);
    await expect(syncPanel(page).getByRole('status')).toHaveCount(0);

    await page.keyboard.press('Escape');
    await expect(syncPanel(page)).toBeHidden();
    await expect(providerRow(page)).toBeFocused();
  });

  test('Escape and Back close nothing while a confirmed Disconnect is pending', async ({ page }) => {
    await start(page, { snapshot: snapshotOf('dropbox'), disconnectMode: 'hold' });
    await openSettings(page);
    await disconnectButton(page).click();
    await confirmButton(page).click();
    await expect(disconnectButton(page)).toBeDisabled();

    await page.keyboard.press('Escape');
    await pageBack(page).click();
    await expect(settingsPage(page)).toBeVisible();

    await page.evaluate(() => window.__mock.releaseDisconnect());
    await expect(providerRow(page)).toHaveAttribute('data-provider-state', 'inactive');
    await page.keyboard.press('Escape');
    await expect(settingsPage(page)).toBeHidden();
  });
});

test.describe('notices under the modal', () => {
  test('an app error raised while Settings is open shows inside the dialog and its Dismiss works', async ({ page }) => {
    await start(page, { snapshot: snapshotOf('dropbox') });
    await openSettings(page);

    await page.locator('input[type=file]').setInputFiles({ name: 'broken.epub', mimeType: 'application/epub+zip', buffer: Buffer.from('not an epub') });

    const notice = settingsPage(page).locator('.notice');
    await expect(notice).toContainText('could not be opened as an EPUB');
    await notice.getByRole('button', { name: 'Dismiss', exact: true }).click();
    await expect(notice).toHaveCount(0);
    await expect(settingsPage(page)).toBeVisible();
  });
});

test.describe('privacy sweep', () => {
  const PASSWORD = 'sentinel-password-7f3a';
  const TOKEN = 'sentinel-token-91c2';

  async function storageDump(page: Page): Promise<string> {
    return page.evaluate(async () => {
      const parts = [JSON.stringify({ ...localStorage }), JSON.stringify({ ...sessionStorage })];
      const databases = indexedDB.databases ? await indexedDB.databases() : [];
      for (const info of databases) {
        if (!info.name) continue;
        const db = await new Promise<IDBDatabase>((resolve, reject) => {
          const request = indexedDB.open(info.name as string);
          request.onsuccess = () => resolve(request.result);
          request.onerror = () => reject(request.error);
        });
        for (const store of Array.from(db.objectStoreNames)) {
          const rows = await new Promise<unknown[]>((resolve, reject) => {
            const request = db.transaction(store).objectStore(store).getAll();
            request.onsuccess = () => resolve(request.result);
            request.onerror = () => reject(request.error);
          });
          parts.push(JSON.stringify(rows));
        }
        db.close();
      }
      return parts.join('\n');
    });
  }

  async function sweep(page: Page, consoleLines: string[]) {
    const dom = await page.evaluate(() =>
      document.documentElement.outerHTML + '\n' + document.body.innerText + '\n' +
      [...document.querySelectorAll('input')].map(field => field.value).join('\n'));
    const haystack = [dom, consoleLines.join('\n'), await storageDump(page)].join('\n');
    expect(haystack).not.toContain(PASSWORD);
    expect(haystack).not.toContain(TOKEN);
  }

  test('no password or token sentinel survives connect, reauthorize, switch or disconnect, failing or not', async ({ page }) => {
    const consoleLines: string[] = [];
    page.on('console', message => consoleLines.push(message.text()));
    page.on('pageerror', error => consoleLines.push(error.message));
    await start(page, { snapshot: NONE, connectMode: 'reject' });

    // A failing Connect with a bearer token.
    await openSyncSetup(page);
    await syncPanel(page).getByLabel('Provider', { exact: true }).selectOption('webdav');
    await syncPanel(page).getByLabel('WebDAV folder', { exact: true }).fill(DESTINATION);
    await syncPanel(page).getByLabel('WebDAV authentication', { exact: true }).selectOption('bearer');
    await syncPanel(page).getByLabel('WebDAV bearer token', { exact: true }).fill(TOKEN);
    await syncPanel(page).getByRole('button', { name: 'Connect', exact: true }).click();
    await expect(syncPanel(page).getByRole('alert')).toBeVisible();
    await sweep(page, consoleLines);

    // A successful Connect with a password.
    await page.evaluate(() => { window.__mock.connectMode = 'ok'; });
    await syncPanel(page).getByLabel('WebDAV authentication', { exact: true }).selectOption('basic');
    await syncPanel(page).getByLabel('WebDAV user name', { exact: true }).fill('reader');
    await syncPanel(page).getByLabel('WebDAV password', { exact: true }).fill(PASSWORD);
    await syncPanel(page).getByRole('button', { name: 'Connect', exact: true }).click();
    await expect(syncPanel(page).getByRole('button', { name: 'Reauthorize', exact: true })).toBeVisible();
    await sweep(page, consoleLines);

    // Reauthorize with a password, failing.
    await page.evaluate(() => { window.__mock.reauthorizeMode = 'reject'; });
    await syncPanel(page).getByLabel('WebDAV user name', { exact: true }).fill('reader');
    await syncPanel(page).getByLabel('WebDAV password', { exact: true }).fill(PASSWORD);
    await syncPanel(page).getByRole('button', { name: 'Reauthorize', exact: true }).click();
    await expect(syncPanel(page).getByRole('alert')).toBeVisible();
    await sweep(page, consoleLines);

    // Switch to another destination with a password.
    await syncPanel(page).getByLabel('WebDAV folder', { exact: true }).fill('https://other.example.test/books');
    await syncPanel(page).getByLabel('WebDAV user name', { exact: true }).fill('reader');
    await syncPanel(page).getByLabel('WebDAV password', { exact: true }).fill(PASSWORD);
    await syncPanel(page).getByRole('button', { name: 'Switch provider or destination', exact: true }).click();
    await syncPanel(page).getByRole('button', { name: 'Confirm switch', exact: true }).click();
    await expect(syncPanel(page).getByRole('button', { name: 'Switch provider or destination', exact: true })).toBeEnabled();
    await sweep(page, consoleLines);

    // Disconnect.
    await confirmDisconnect(page);
    await expect(providerRow(page)).toHaveAttribute('data-provider-state', 'inactive');
    await sweep(page, consoleLines);
  });
});

/** The three removed books the lists below are drawn from; their titles sort Alpha, Beta, then the file name. */
const ALPHA: RemovedSeed = { title: 'Alpha journal', author: 'Al Writer', filename: 'alpha.epub', source: 'journal' };
const BETA: RemovedSeed = { title: 'Beta native', author: 'Bea Writer', filename: 'beta.epub', source: 'native' };
const UNTITLED: RemovedSeed = { title: '', author: '', filename: 'untitled-book.epub', source: 'journal' };

const removedRow = (page: Page) => settingsPage(page).getByRole('button', { name: REMOVED_BOOKS_ROW });
const restoreOf = (page: Page, seed: RemovedSeed) =>
  removedBookRows(page).filter({ hasText: seed.title }).getByRole('button', { name: SETTINGS.restore, exact: true });
const restoreRequests = (page: Page) => page.evaluate(() => window.__mock.restores);
const alertOf = (page: Page) => settingsPage(page).getByRole('alert');
const statusOf = (page: Page) => settingsPage(page).getByRole('status');

test.describe('the Removed books row', () => {
  test('sits after Last synchronized and before Disconnect', async ({ page }) => {
    await start(page, { snapshot: snapshotOf('dropbox') });
    await openSettings(page);

    const order = await settingsPage(page).locator('.settings-row, .settings-danger').evaluateAll(elements => elements.map(element =>
      element.hasAttribute('data-provider-state') ? 'provider'
        : element.hasAttribute('data-last-synchronized') ? 'last synchronized'
          : element.classList.contains('settings-danger') ? 'disconnect' : (element.textContent ?? '').trim()));

    expect(order).toEqual(['provider', 'last synchronized', SETTINGS.removedBooks, 'disconnect']);
  });

  test('has no detail line when nothing is removed', async ({ page }) => {
    await start(page, { snapshot: snapshotOf('dropbox') });
    await openSettings(page);

    await expect(removedRow(page).locator('.settings-detail')).toHaveCount(0);
  });

  test('says 1 book for one removed book', async ({ page }) => {
    await start(page, { snapshot: snapshotOf('dropbox'), removed: [ALPHA] });
    await openSettings(page);

    await expect(removedRow(page).locator('.settings-detail')).toHaveText(SETTINGS.removedBookCount(1));
    expect(SETTINGS.removedBookCount(1)).toBe('1 book');
  });

  test('says N books for several removed books', async ({ page }) => {
    await start(page, { snapshot: snapshotOf('dropbox'), removed: [ALPHA, BETA, UNTITLED] });
    await openSettings(page);

    await expect(removedRow(page).locator('.settings-detail')).toHaveText('3 books');
  });

  test('is drawn with no provider and offers no Disconnect', async ({ page }) => {
    await start(page, { snapshot: NONE });
    await openSettings(page);

    await expect(removedRow(page)).toBeVisible();
    await expect(disconnectButton(page)).toHaveCount(0);
  });

  test('is drawn with its count while the settings read is still held', async ({ page }) => {
    await start(page, { snapshot: snapshotOf('dropbox'), readMode: 'hold', removed: [ALPHA, BETA] });
    await openSettings(page);

    await expect(removedRow(page).locator('.settings-detail')).toHaveText('2 books');
    await expect(providerRow(page)).toHaveCount(0);
  });

  test('is drawn with its count after a failed settings read', async ({ page }) => {
    await start(page, { snapshot: snapshotOf('dropbox'), readMode: 'fail', removed: [ALPHA] });
    await openSettings(page);

    await expect(settingsPage(page).getByText(UNREADABLE, { exact: true })).toBeVisible();
    await expect(removedRow(page).locator('.settings-detail')).toHaveText('1 book');
  });
});

test.describe('the Removed books level', () => {
  test('opens as a third level of the one dialog, with Back focused and the heading', async ({ page }) => {
    await start(page, { snapshot: snapshotOf('dropbox'), removed: [ALPHA] });

    await openRemovedBooks(page);

    await expect(page.locator('dialog[open]')).toHaveCount(1);
    await expect(pageBack(page)).toBeFocused();
  });

  test('lists native and journal rows in title order, the file name for an untitled book, the author only when there is one', async ({ page }) => {
    await start(page, { snapshot: snapshotOf('dropbox'), removed: [UNTITLED, BETA, ALPHA] });
    await openRemovedBooks(page);

    const rows = await removedBookRows(page).evaluateAll(items => items.map(item => ({
      title: item.querySelector('.settings-row-text > span')?.textContent ?? null,
      author: item.querySelector('.settings-detail')?.textContent ?? null,
    })));

    expect(rows).toEqual([
      { title: ALPHA.title, author: ALPHA.author },
      { title: BETA.title, author: BETA.author },
      { title: UNTITLED.filename, author: null },
    ]);
  });

  test('gives every row a Restore control of at least 48 px', async ({ page }) => {
    await start(page, { snapshot: snapshotOf('dropbox'), removed: [ALPHA, BETA] });
    await openRemovedBooks(page);

    const sizes = await removedBookRows(page).getByRole('button', { name: SETTINGS.restore, exact: true })
      .evaluateAll(buttons => buttons.map(button => { const box = button.getBoundingClientRect(); return Math.min(box.width, box.height); }));

    expect(sizes.filter(size => size < 47.5)).toEqual([]);
  });

  test('with nothing removed shows the one muted note', async ({ page }) => {
    await start(page, { snapshot: snapshotOf('dropbox') });
    await openRemovedBooks(page);

    await expect(settingsPage(page).getByText(SETTINGS.removedBooksEmpty, { exact: true })).toBeVisible();
    await expect(removedBookRows(page)).toHaveCount(0);
  });

  test('with nothing removed leaves Back as the only focusable element', async ({ page }) => {
    await start(page, { snapshot: snapshotOf('dropbox') });
    await openRemovedBooks(page);

    const focusable = await settingsPage(page).locator('button, a[href], input, select, textarea, [tabindex]').evaluateAll(
      elements => elements.map(element => element.getAttribute('aria-label')));

    expect(focusable).toEqual([SETTINGS.back]);
  });

  test('lists the rows while the settings read is held, with no provider row behind it', async ({ page }) => {
    await start(page, { snapshot: snapshotOf('dropbox'), readMode: 'hold', removed: [ALPHA] });

    await openRemovedBooks(page);

    await expect(removedBookRows(page)).toHaveCount(1);
  });

  test('lists the rows after a failed settings read', async ({ page }) => {
    await start(page, { snapshot: snapshotOf('dropbox'), readMode: 'fail', removed: [ALPHA, BETA] });

    await openRemovedBooks(page);

    await expect(removedBookRows(page)).toHaveCount(2);
  });

  test('opening the level and stepping back adds no call but the export reads and no provider request (NFR-01)', async ({ page }) => {
    await start(page, { snapshot: snapshotOf('dropbox'), removed: [ALPHA, BETA] });
    await expect(page.getByRole('button', { name: /^Local 0 / })).toBeVisible();
    await quiet(page);
    const before = (await callsBeyondExport(page)).length;

    await openRemovedBooks(page);
    await expect(removedBookRows(page)).toHaveCount(2);
    await pageBack(page).click();
    await closeSettings(page);

    expect((await callsBeyondExport(page)).length).toBe(before);
  });
});

test.describe('Restore', () => {
  test('announces the fixed sentence in a status region when a journal-only row is restored', async ({ page }) => {
    await start(page, { snapshot: snapshotOf('dropbox'), removed: [ALPHA, BETA] });
    await openRemovedBooks(page);

    await restoreRemoved(page, ALPHA.title);

    await expect(statusOf(page)).toHaveText(SETTINGS.restoreSuccess);
  });

  test('removes the restored row from the list and keeps the other', async ({ page }) => {
    await start(page, { snapshot: snapshotOf('dropbox'), removed: [ALPHA, BETA] });
    await openRemovedBooks(page);

    await restoreRemoved(page, ALPHA.title);

    await expect(removedBookRows(page)).toHaveText([new RegExp(BETA.title)]);
  });

  test('moves the focus to the Restore of the row that took its place', async ({ page }) => {
    await start(page, { snapshot: snapshotOf('dropbox'), removed: [ALPHA, BETA] });
    await openRemovedBooks(page);

    await restoreRemoved(page, ALPHA.title);

    await expect(restoreOf(page, BETA)).toBeFocused();
  });

  test('moves the focus to Back when the last row is restored', async ({ page }) => {
    await start(page, { snapshot: snapshotOf('dropbox'), removed: [ALPHA] });
    await openRemovedBooks(page);

    await restoreRemoved(page, ALPHA.title);

    await expect(pageBack(page)).toBeFocused();
    await expect(settingsPage(page).getByText(SETTINGS.removedBooksEmpty, { exact: true })).toBeVisible();
  });

  test('sends one guarded request for the displayed tombstone and asks no confirmation', async ({ page }) => {
    await start(page, { snapshot: snapshotOf('dropbox'), removed: [ALPHA] });
    await openRemovedBooks(page);

    await restoreRemoved(page, ALPHA.title);
    await expect(statusOf(page)).toHaveText(SETTINGS.restoreSuccess);

    const requests = await restoreRequests(page);
    expect(requests).toEqual([{ bookId: '7001'.padStart(64, '0'), reviewedHeads: ['00000000-0000-4000-8000-000000000102'] }]);
    await expect(page.locator('dialog.confirm-dialog')).toHaveCount(0);
  });

  test('restores a native row with the same request and puts the book back on the shelf', async ({ page }) => {
    await start(page, { snapshot: snapshotOf('dropbox'), removed: [ALPHA, BETA] });
    await openRemovedBooks(page);

    await restoreRemoved(page, BETA.title);
    await expect(statusOf(page)).toHaveText(SETTINGS.restoreSuccess);
    await closeSettings(page);

    expect((await restoreRequests(page)).map(request => request.bookId)).toEqual(['7002'.padStart(64, '0')]);
    await expect(page.getByRole('button', { name: new RegExp('^' + BETA.title) })).toBeVisible();
  });

  test('lowers the count on the Removed books row once the level is left', async ({ page }) => {
    await start(page, { snapshot: snapshotOf('dropbox'), removed: [ALPHA, BETA] });
    await openRemovedBooks(page);
    await restoreRemoved(page, ALPHA.title);
    await expect(statusOf(page)).toHaveText(SETTINGS.restoreSuccess);

    await pageBack(page).click();

    await expect(removedRow(page).locator('.settings-detail')).toHaveText('1 book');
  });

  test('calls no provider and lists nothing', async ({ page }) => {
    await start(page, { snapshot: snapshotOf('dropbox'), removed: [ALPHA, BETA] });
    await quiet(page);
    const before = (await calls(page)).length;
    await openRemovedBooks(page);

    await restoreRemoved(page, ALPHA.title);
    await expect(statusOf(page)).toHaveText(SETTINGS.restoreSuccess);

    expect(await since(page, before, ['sync_provider_request', 'acquire_sync_session', 'download_remote_object'])).toEqual([]);
  });

  for (const mode of ['refused', 'reject'] as const) {
    test('keeps the row and raises the fixed alert when the native side ' + mode + 's it', async ({ page }) => {
      await start(page, { snapshot: snapshotOf('dropbox'), removed: [ALPHA, BETA], restoreMode: mode });
      await openRemovedBooks(page);

      await restoreRemoved(page, ALPHA.title);

      await expect(alertOf(page)).toHaveText(SETTINGS.restoreFailed);
      await expect(removedBookRows(page)).toHaveCount(2);
    });

    test('returns the focus to that row\'s Restore when the native side ' + mode + 's it', async ({ page }) => {
      await start(page, { snapshot: snapshotOf('dropbox'), removed: [ALPHA, BETA], restoreMode: mode });
      await openRemovedBooks(page);

      await restoreRemoved(page, BETA.title);

      await expect(alertOf(page)).toBeVisible();
      await expect(restoreOf(page, BETA)).toBeFocused();
    });
  }

  test('replaces the alert by the status when a second try works', async ({ page }) => {
    await start(page, { snapshot: snapshotOf('dropbox'), removed: [ALPHA], restoreMode: 'refused' });
    await openRemovedBooks(page);
    await restoreRemoved(page, ALPHA.title);
    await expect(alertOf(page)).toHaveText(SETTINGS.restoreFailed);
    await page.evaluate(() => { window.__mock.restoreMode = 'ok'; });

    await restoreRemoved(page, ALPHA.title);

    await expect(statusOf(page)).toHaveText(SETTINGS.restoreSuccess);
    await expect(alertOf(page)).toHaveCount(0);
  });
});

test.describe('a Restore in flight (FR-03)', () => {
  /** Opens the level with two rows and a Restore held natively, and waits until the request has arrived. */
  async function pendingRestore(page: Page) {
    await start(page, { snapshot: snapshotOf('dropbox'), removed: [ALPHA, BETA], restoreMode: 'hold', android: true });
    await openRemovedBooks(page);
    await restoreRemoved(page, ALPHA.title);
    await expect.poll(async () => (await restoreRequests(page)).length).toBe(1);
  }

  test('holds every Restore of the list', async ({ page }) => {
    await pendingRestore(page);

    await expect(restoreOf(page, ALPHA)).toBeDisabled();
    await expect(restoreOf(page, BETA)).toBeDisabled();
  });

  test('sends one request however often the held Restore is activated', async ({ page }) => {
    await pendingRestore(page);

    await restoreOf(page, ALPHA).evaluate(button => { button.click(); button.click(); });
    await restoreOf(page, BETA).evaluate(button => button.click());
    await quiet(page);

    expect(await restoreRequests(page)).toHaveLength(1);
  });

  test('holds the Back arrow', async ({ page }) => {
    await pendingRestore(page);

    await pageBack(page).click();

    await expect(removedBooksLevel(page)).toBeVisible();
  });

  test('holds Escape', async ({ page }) => {
    await pendingRestore(page);

    await page.keyboard.press('Escape');

    await expect(removedBooksLevel(page)).toBeVisible();
  });

  test('holds Android Back', async ({ page }) => {
    await pendingRestore(page);

    await page.evaluate(() => window.__mock.backPress());

    await expect(removedBooksLevel(page)).toBeVisible();
  });

  test('lets the level step back once the Restore has settled', async ({ page }) => {
    await pendingRestore(page);
    await page.evaluate(() => window.__mock.releaseRestore());
    await expect(statusOf(page)).toHaveText(SETTINGS.restoreSuccess);

    await page.keyboard.press('Escape');

    await expect(removedBooksLevel(page)).toBeHidden();
    await expect(settingsPage(page)).toBeVisible();
  });
});

test.describe('Back, Escape and Android Back from the Removed books level', () => {
  test('the Back arrow steps from the level to the page, not to the library', async ({ page }) => {
    await start(page, { snapshot: snapshotOf('dropbox'), removed: [ALPHA] });
    await openRemovedBooks(page);

    await pageBack(page).click();

    await expect(removedBooksLevel(page)).toBeHidden();
    await expect(settingsPage(page).getByRole('heading', { level: 2, name: SETTINGS.pageTitle })).toBeVisible();
  });

  test('the Back arrow returns the focus to the Removed books row', async ({ page }) => {
    await start(page, { snapshot: snapshotOf('dropbox'), removed: [ALPHA] });
    await openRemovedBooks(page);

    await pageBack(page).click();

    await expect(removedRow(page)).toBeFocused();
  });

  test('Escape steps from the level to the page and focuses the Removed books row', async ({ page }) => {
    await start(page, { snapshot: snapshotOf('dropbox'), removed: [ALPHA] });
    await openRemovedBooks(page);

    await page.keyboard.press('Escape');

    await expect(removedBooksLevel(page)).toBeHidden();
    await expect(removedRow(page)).toBeFocused();
  });

  test('a second Escape leaves Settings and focuses the gear', async ({ page }) => {
    await start(page, { snapshot: snapshotOf('dropbox'), removed: [ALPHA] });
    await openRemovedBooks(page);
    await page.keyboard.press('Escape');

    await page.keyboard.press('Escape');

    await expect(settingsPage(page)).toBeHidden();
    await expect(gear(page)).toBeFocused();
  });

  test('Android Back closes one level per event and then leaves Settings', async ({ page }) => {
    await start(page, { snapshot: snapshotOf('dropbox'), removed: [ALPHA], android: true });
    await openRemovedBooks(page);

    await page.evaluate(() => window.__mock.backPress());
    await expect(removedBooksLevel(page)).toBeHidden();
    await expect(settingsPage(page)).toBeVisible();

    await page.evaluate(() => window.__mock.backPress());
    await expect(settingsPage(page)).toBeHidden();
  });

  test('Android Back from the level returns the focus to the Removed books row', async ({ page }) => {
    await start(page, { snapshot: snapshotOf('dropbox'), removed: [ALPHA], android: true });
    await openRemovedBooks(page);

    await page.evaluate(() => window.__mock.backPress());

    await expect(removedRow(page)).toBeFocused();
  });
});

test.describe('the inert export sections', () => {
  test('follow Obsidian as Book map and Quote export, each with the one muted note', async ({ page }) => {
    await start(page, { snapshot: snapshotOf('dropbox') });
    await openSettings(page);

    await expect(settingsPage(page).getByRole('heading', { level: 3 })).toHaveText([...SETTINGS_SECTIONS]);
    await expect(settingsPage(page).getByText(SETTINGS.placeholderNote, { exact: true })).toHaveCount(PLACEHOLDER_SECTIONS.length);
  });

  test('hold no button, link, field or focus stop', async ({ page }) => {
    await start(page, { snapshot: snapshotOf('dropbox') });
    await openSettings(page);

    const interactive = await settingsPage(page).locator('section.settings-section').evaluateAll(sections => sections.slice(2).map(section =>
      section.querySelectorAll('button, a[href], input, select, textarea, summary, [tabindex], [contenteditable], [role=button], [role=link], [role=textbox], [role=switch], [role=checkbox]').length));

    expect(interactive).toEqual([0, 0]);
  });

  test('add no focus stop to the page: Back, the provider row, Removed books, Disconnect and the template reset only', async ({ page }) => {
    await start(page, { snapshot: snapshotOf('dropbox') });
    await openSettings(page);

    await expect(settingsPage(page).locator('button:not([disabled])')).toHaveCount(5);
  });

  test('stay inert with no provider, in the same order, with only Back, the provider row, Removed books and the template reset to focus', async ({ page }) => {
    await start(page, { snapshot: NONE });
    await openSettings(page);

    await expect(settingsPage(page).getByRole('heading', { level: 3 })).toHaveText([...SETTINGS_SECTIONS]);
    await expect(settingsPage(page).locator('button:not([disabled])')).toHaveCount(4);
  });

  test('are drawn before the settings read has finished', async ({ page }) => {
    await start(page, { snapshot: snapshotOf('dropbox'), readMode: 'hold' });
    await openSettings(page);

    await expect(settingsPage(page).getByRole('heading', { level: 3 })).toHaveText([...SETTINGS_SECTIONS]);
  });

  test('read only the export settings and the vault when the page opens (NFR-01)', async ({ page }) => {
    await start(page, { snapshot: snapshotOf('dropbox') });
    await expect(page.getByRole('button', { name: /^Local 0 / })).toBeVisible();
    await quiet(page);
    const before = (await calls(page)).length;

    await openSettings(page);
    await expect(settingsPage(page).getByRole('heading', { level: 3, name: SETTINGS.placeholderQuoteExport })).toBeVisible();

    await expect(settingsPage(page).getByRole('textbox')).toHaveCount(2);
    expect((await names(page)).slice(before).sort()).toEqual(['read_vault', 'settings_load']);
  });

  test('store no setting through the Removed books level and the sub-page', async ({ page }) => {
    await start(page, { snapshot: snapshotOf('dropbox'), removed: [ALPHA] });
    await quiet(page);
    const before = (await calls(page)).length;

    await openRemovedBooks(page);
    await pageBack(page).click();
    await openSyncSetup(page);
    await pageBack(page).click();

    expect((await names(page)).slice(before).filter(name => /^settings_(save|reset)$/.test(name))).toEqual([]);
  });
});
