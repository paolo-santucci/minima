/* SPDX-License-Identifier: MPL-2.0 */
import { test, expect, type Locator, type Page } from '@playwright/test';
import { zipSync, strToU8 } from 'fflate';
import {
  closeSettings, cloudRow, confirmDialog, confirmDisconnect, levelHeading, openConnect, openRemovedBooks, openService, openSettings,
  openSignIn, openSyncMenu, openSyncPanel, removedBookRows, restoreRemoved, serviceRow, settingsPage, settingsProviderRow, syncNow,
  syncPanel, syncSettingsRow,
} from './support/sync-ui';
import { EXPORT, SETTINGS, SETTINGS_SECTIONS, SYNC } from './support/names';
import { importAndOpen } from './support/import';

/**
 * The Settings page (bible §6.8): the gear, the page, the Synchronization menu and the page of the cloud in use,
 * Disconnect and its Dialog, the connect and sign-in pages, the lifecycle order of the setup actions, the
 * one-layer-at-a-time Back and Escape model, the hold during a change, the notices under the modal and the
 * privacy sweep.
 *
 * The native side is a fake `__TAURI_INTERNALS__`: it proves the frontend only. The mock records every command
 * together with two facts read from the DOM at the moment the command arrives (the credential fields and the
 * cloud button refusing a run), so the order and the gating of a lifecycle change are observed, not assumed. The English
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
  /** The journal also holds the books of this device, as after a synchronization. */
  localSynchronized?: boolean;
  readMode?: 'ok' | 'hold' | 'fail';
  connectMode?: 'ok' | 'hold' | 'deaf' | 'reject' | 'verification-failed';
  disconnectMode?: 'ok' | 'hold' | 'reject' | 'reject-after-revoke' | 'reject-storage-unavailable';
  reauthorizeMode?: 'ok' | 'reject';
  /** The provider reply of a foreground run is held until the test releases it. */
  gateProvider?: boolean;
  providerMode?: 'ok' | 'fail';
  /** The completion time a successful foreground run reports. */
  runCompletedAt?: string;
  /** Nothing on the device opens an email. */
  noEmailApp?: boolean;
  /** Nothing on the device opens a web page. */
  noBrowser?: boolean;
  /** Pretend to be the Android WebView and let the test fire the system Back event. */
  android?: boolean;
}

interface Call { name: string; /** Credential fields at the moment of the call. */ secrets: string; /** The cloud of the library refused a new run. */ gated: boolean }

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
  /** The arguments of every feedback email asked for. */
  feedback: unknown[];
  /** How many times the Ko-fi page was asked for. */
  supportVisits: number;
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
    const journalled = [
      ...Array.from({ length: options.journalBooks ?? 0 }, (_, index) => ({ id: idOf(5000 + index), title: 'Cloud ' + index, filename: 'cloud-' + index + '.epub' })),
      ...(options.localSynchronized ? local : []),
    ];
    const journalOperations = journalled.map(({ id, title, filename }, index) => ({
      kind: 'book', id: operationId(index), bookId: id, parents: [],
      value: {
        title, author: 'Author', filename, subtitle: null, titleSort: title,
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
      feedback: [],
      supportVisits: 0,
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
    // Every row or danger control the page inserts, named by its own title.
    const rowSelector = '.settings-row, .settings-danger';
    const inserted = (element: Element) => (element.querySelector('.settings-row-text > span') ?? element).textContent?.trim() ?? '';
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
          mock.calls.push({ name: command, secrets: secretsOnScreen(), gated: document.querySelector('button[data-sync-mark]')?.getAttribute('aria-disabled') === 'true' });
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
            case 'take_highlight_link': return null;
            case 'open_feedback_email':
              mock.feedback.push(args);
              if (options.noEmailApp) throw 'unavailable';
              return null;
            case 'open_support_page':
              mock.supportVisits += 1;
              if (options.noBrowser) throw 'unavailable';
              return null;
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
              if (mock.connectMode === 'hold' || mock.connectMode === 'deaf') {
                return await new Promise((resolve, reject) => { pendingConnect = { input: args.input, resolve, reject }; });
              }
              return applyConnect(args.input);
            }
            case 'cancel_sync_connect': {
              // A native side that takes the cancel and does not end.
              if (mock.connectMode === 'deaf') return { cancelled: true };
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
/** The Synchronization row, also while the setup has not been read and it carries no state. */
const syncRow = (page: Page) => settingsPage(page).locator('button[data-opener="sync"]');
/** The last synchronization, on the page of the cloud in use. */
const lastFact = (page: Page) => settingsPage(page).locator('[data-last-synchronized]');
const disconnectButton = (page: Page) => settingsPage(page).locator('button[data-opener="disconnect"]');
const confirmButton = (page: Page) => confirmDialog(page).getByRole('button', { name: 'Disconnect', exact: true });
const connectButton = (page: Page) => syncPanel(page).getByRole('button', { name: SYNC.connect, exact: true });
const signInButton = (page: Page) => syncPanel(page).getByRole('button', { name: SYNC.signIn, exact: true });
const statusRegion = (page: Page) => page.locator('.sync-panel [data-sync-state]');

/** Opens the app with the mock installed and waits for the library. */
async function start(page: Page, options: MockOptions) {
  await install(page, options);
  await page.goto('/');
  await expect(page.getByRole('heading', { name: 'minima' })).toBeVisible();
}

/** Starts a run whose provider reply is held (`gateProvider`), and waits until it is under way. */
async function runInFlight(page: Page) {
  await openSyncPanel(page);
  await expect(statusRegion(page)).toHaveAttribute('data-sync-state', 'idle');
  await syncNow(page).click();
  await expect(statusRegion(page)).toHaveAttribute('data-sync-state', 'synchronizing');
}

async function fillCredential(page: Page, secret = 'local-only-password') {
  await syncPanel(page).getByLabel(SYNC.webdavUser, { exact: true }).fill('reader');
  await syncPanel(page).getByLabel(SYNC.webdavPassword, { exact: true }).fill(secret);
}

async function fillWebdav(page: Page, secret?: string) {
  await syncPanel(page).getByLabel(SYNC.webdavFolder, { exact: true }).fill(DESTINATION);
  await fillCredential(page, secret);
}

/** The menu lists no cloud: which one is in use is not known. */
async function expectNoService(page: Page) {
  await expect(levelHeading(page, SETTINGS.syncSection)).toBeVisible();
  await expect(settingsPage(page).locator('[data-service]')).toHaveCount(0);
}

/** The menu is on screen and no cloud is marked as in use. */
async function expectDisconnected(page: Page, kind: Kind) {
  await expect(levelHeading(page, SETTINGS.syncSection)).toBeVisible();
  await expect(serviceRow(page, kind)).toBeVisible();
  await expect(settingsPage(page).locator('[data-service][aria-current]')).toHaveCount(0);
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

    await importAndOpen(page, 'gear.epub', fixture);
    const status = page.getByRole('button', { name: /(min left in chapter|End of chapter|Chapter time unavailable)/ });
    await expect(status).toBeVisible({ timeout: 15000 });
    await expect(gear(page)).toHaveCount(0);

    await page.getByRole('button', { name: 'Reading controls', exact: true }).press('Enter');
    await page.getByRole('button', { name: 'Library', exact: true }).click();
    await expect(gear(page)).toBeVisible();
  });

  test('the gear stays enabled during a foreground run and during a settings change', async ({ page }) => {
    await start(page, { snapshot: snapshotOf('webdav'), gateProvider: true });
    await runInFlight(page);

    await expect(gear(page)).toBeEnabled();

    await page.evaluate(() => { window.__mock.disconnectMode = 'hold'; window.__mock.releaseProvider(); });
    await confirmDisconnect(page);
    await expect(disconnectButton(page)).toBeDisabled();
    await expect(page.locator('header button[aria-label="Settings"]')).toBeEnabled();
    await page.evaluate(() => window.__mock.releaseDisconnect());
    await expectDisconnected(page, 'webdav');
  });
});

/** The calls but the two local reads of the Export section, which are made each time Settings opens. */
const callsBeyondExport = async (page: Page) => (await names(page)).filter(name => name !== 'settings_load' && name !== 'read_vault');

/** What the pages of Settings may read again when they open: the settings of the device and the local catalog. */
const LOCAL_READS = ['settings_load', 'read_vault', 'read_sync_settings', 'read_sync_snapshot', 'list_materialization_catalog', 'list_library', 'list_reading_marks'];

test.describe('the page', () => {
  test('opens one modal page with Back, the title, the device-local sentence, the Synchronization row and the Export section', async ({ page }) => {
    await start(page, { snapshot: snapshotOf('dropbox') });

    await openSettings(page);

    await expect(page.locator('dialog[open]')).toHaveCount(1);
    await expect(page.getByRole('dialog', { name: 'Settings' })).toBeVisible();
    await expect(settingsPage(page).getByRole('heading', { level: 2 })).toHaveText('Settings');
    await expect(settingsPage(page).getByText('These settings stay on this device.', { exact: true })).toBeVisible();
    await expect(syncSettingsRow(page).locator('.settings-row-text > span').nth(0)).toHaveText('Synchronization');
    await expect(settingsPage(page).getByRole('heading', { level: 3 })).toHaveText([...SETTINGS_SECTIONS]);
    await expect(pageBack(page)).toBeFocused();
    await expectTabStaysInside(page, settingsPage(page));
  });

  test('opening Settings sends no call but the export reads when the snapshot is ready', async ({ page }) => {
    await start(page, { snapshot: snapshotOf('dropbox') });
    await expect(page.getByRole('button', { name: 'Local 0', exact: true })).toBeVisible();
    await quiet(page);
    const before = (await callsBeyondExport(page)).length;

    await openSettings(page);
    await quiet(page);
    await closeSettings(page);

    expect((await callsBeyondExport(page)).length).toBe(before);
  });

  test('the Synchronization menu and the pages under it read this device only: no request leaves it', async ({ page }) => {
    await start(page, { snapshot: snapshotOf('webdav') });
    await expect(page.getByRole('button', { name: 'Local 0', exact: true })).toBeVisible();
    await quiet(page);
    const before = (await calls(page)).length;

    await openSignIn(page);
    await openConnect(page, 'webdav');
    await openConnect(page, 'dropbox');
    await quiet(page);
    await closeSettings(page);

    expect((await names(page)).slice(before).filter(name => !LOCAL_READS.includes(name))).toEqual([]);
  });

  test('a failed startup read is read once more on opening, shown as unreadable and never retried by itself', async ({ page }) => {
    await page.clock.install();
    await start(page, { snapshot: snapshotOf('dropbox'), readMode: 'fail' });
    await expect(page.getByRole('button', { name: 'Local 0', exact: true })).toBeVisible();
    await quiet(page);
    const reads = async () => (await names(page)).filter(name => name === 'read_sync_settings').length;
    const atStartup = await reads();

    await openSettings(page);

    await expect(syncRow(page).locator('.settings-detail')).toHaveText(UNREADABLE);
    await expect(syncSettingsRow(page)).toHaveCount(0);
    expect(await reads()).toBe(atStartup + 1);
    await syncRow(page).click();
    await expect(settingsPage(page).locator('.sync-state')).toContainText(SYNC.overview.unreadable);
    await expectNoService(page);
    await page.clock.runFor(5000);
    expect(await reads()).toBe(atStartup + 1);

    await page.evaluate(() => { window.__mock.readMode = 'ok'; });
    await closeSettings(page);
    await openSettings(page);
    await expect(syncSettingsRow(page)).toHaveAttribute('data-provider-state', 'connected');
    await expect(settingsPage(page).getByText(UNREADABLE, { exact: true })).toHaveCount(0);
  });

  test('no cloud is drawn before the snapshot is read, and the clouds appear in place when it is', async ({ page }) => {
    await start(page, { snapshot: snapshotOf('dropbox'), readMode: 'hold' });

    await openSettings(page);

    await expect(settingsPage(page).getByRole('heading', { level: 3 })).toHaveText([...SETTINGS_SECTIONS]);
    await expect(syncRow(page).locator('.settings-detail')).toHaveCount(0);
    await syncRow(page).click();
    await expectNoService(page);
    await expect(settingsPage(page).getByText(SETTINGS.notConnected)).toHaveCount(0);
    const exports: string[] = [EXPORT.noteSection, EXPORT.mapSection, EXPORT.quoteSection, SETTINGS.einkMode, SETTINGS.feedback, SETTINGS.support];
    expect((await page.evaluate(() => window.__inserted)).filter(name => !exports.includes(name))).toEqual([SETTINGS.syncSection]);

    await page.evaluate(() => window.__mock.releaseReads());

    await expect(serviceRow(page, 'dropbox')).toHaveAttribute('aria-current', 'true');
    await expect(serviceRow(page, 'webdav')).not.toHaveAttribute('aria-current', 'true');
  });
});

interface StateCase {
  state: string;
  /** The cloud is set up: it is marked as in use, and its page can disconnect it. */
  inUse: boolean;
  build(kind: Kind): MockSnapshot;
  /** Detail of the Synchronization row, and title of the state on the menu. */
  row(name: string): string;
  title(name: string): string;
  /** The button that answers the state, if there is one. */
  action: string | null;
  /** Detail of the service row while it is in use. */
  service(kind: Kind): string;
}

const NAME = { dropbox: 'Dropbox', webdav: 'WebDAV' } as const;
const PLACE = { dropbox: 'minima’s folder, in Apps', webdav: DESTINATION_LABEL } as const;

const STATE_CASES: StateCase[] = [
  {
    state: 'secure-storage-unavailable', inUse: false, action: null,
    build: kind => snapshotOf(kind, { secureStorage: 'unavailable' }),
    row: () => 'Synchronization isn’t available', title: () => 'Synchronization isn’t available', service: () => '',
  },
  {
    state: 'failed', inUse: false, action: null,
    build: kind => snapshotOf(kind, { provider: { verification: 'failed' } }),
    row: name => name + ' isn’t connected', title: name => name + ' isn’t connected', service: () => '',
  },
  {
    state: 'inactive', inUse: false, action: null,
    build: kind => snapshotOf(kind, { provider: { active: false, credentialPresent: false }, consent: null }),
    row: () => 'Not connected', title: () => 'Read on more devices', service: () => '',
  },
  {
    state: 'needs-authorization', inUse: true, action: 'Sign in again',
    build: kind => snapshotOf(kind, { provider: { credentialPresent: false } }),
    row: () => 'Sign in again', title: () => 'Sign in again', service: () => 'In use · sign in again',
  },
  {
    state: 'needs-approval', inUse: true, action: 'Review and connect',
    build: kind => snapshotOf(kind, { consent: null }),
    row: () => 'Your approval is needed', title: () => 'Your approval is needed', service: () => 'In use · your approval is needed',
  },
  {
    state: 'needs-approval', inUse: true, action: 'Review and connect',
    build: kind => snapshotOf(kind, { consent: { destination: 'https://other.example.test/', disclosureVersion: 4, categories: CATEGORIES } }),
    row: () => 'Your approval is needed', title: () => 'Your approval is needed', service: () => 'In use · your approval is needed',
  },
  {
    state: 'connected', inUse: true, action: null,
    build: kind => snapshotOf(kind, kind === 'webdav' ? { provider: { destination: 'https://sentinel-user:sentinel-pass@' + DESTINATION_LABEL.replace('/books', '/books/') } } : {}),
    row: name => name + ', not yet synchronized', title: () => 'Ready to synchronize', service: kind => 'In use · ' + PLACE[kind],
  },
];

test.describe('the Synchronization row and its menu, per state', () => {
  test('with no provider the row reads Not connected and the menu says what a cloud is for and lists the clouds', async ({ page }) => {
    await start(page, { snapshot: NONE });

    await openSettings(page);
    await expect(syncSettingsRow(page)).toHaveAttribute('data-provider-state', 'none');
    await expect(syncSettingsRow(page).locator('.settings-row-text > span')).toHaveText(['Synchronization', 'Not connected']);

    await openSyncMenu(page);
    await expect(settingsPage(page).locator('.sync-title')).toHaveText(SETTINGS.invite);
    await expect(settingsPage(page).getByRole('heading', { level: 3 })).toHaveText([SETTINGS.chooseService]);
    await expect(serviceRow(page, 'dropbox').locator('.settings-row-text > span')).toHaveText(['Dropbox', SETTINGS.service.dropbox.hint]);
    await expect(serviceRow(page, 'webdav').locator('.settings-row-text > span')).toHaveText(['WebDAV', SETTINGS.service.webdav.hint]);
    await expect(settingsPage(page).locator('[data-service][aria-current]')).toHaveCount(0);
  });

  for (const kind of ['dropbox', 'webdav'] as const) {
    STATE_CASES.forEach((entry, index) => {
      test(kind + ' ' + entry.state + ' (case ' + index + '): row, state and action; the cloud is ' + (entry.inUse ? '' : 'not ') + 'marked as in use', async ({ page }) => {
        const name = NAME[kind];
        const snapshot = entry.build(kind);
        if (kind === 'webdav' && entry.state === 'connected' && snapshot.provider && snapshot.consent) {
          snapshot.consent = { ...snapshot.consent, destination: snapshot.provider.destination };
        }
        await start(page, { snapshot });

        await openSettings(page);
        await expect(syncSettingsRow(page)).toHaveAttribute('data-provider-state', entry.state);
        await expect(syncSettingsRow(page).locator('.settings-detail')).toHaveText(entry.row(name));

        await openSyncMenu(page);
        await expect(settingsPage(page).locator('.sync-title')).toHaveText(entry.title(name));
        const action = settingsPage(page).locator('[data-opener="action"]');
        if (entry.action === null) await expect(action).toHaveCount(0);
        else await expect(action).toHaveText(entry.action);
        await expect(settingsPage(page).locator('[data-service][aria-current="true"]')).toHaveCount(entry.inUse ? 1 : 0);
        if (entry.inUse) await expect(serviceRow(page, kind).locator('.settings-detail')).toHaveText(entry.service(kind));
        expect(await settingsPage(page).innerText()).not.toContain('sentinel');

        if (!entry.inUse) return;
        await openService(page);
        await expect(disconnectButton(page)).toHaveText('Disconnect ' + name);
        expect(await settingsPage(page).innerText()).not.toContain('sentinel');
      });
    });
  }

  test('Disconnect is drawn in the Paper danger colour with its text label', async ({ page }) => {
    await start(page, { snapshot: snapshotOf('dropbox') });

    await openService(page);

    await expect(disconnectButton(page)).toHaveCSS('color', 'rgb(158, 47, 34)');
  });
});

test.describe('the last synchronization and the books in the cloud', () => {
  const NOW = '2026-12-23T14:30:00Z';

  async function open(page: Page, options: Partial<MockOptions> & { completedAt: string | null; snapshot?: MockSnapshot }) {
    await page.clock.install({ time: new Date(NOW) });
    const base = options.snapshot ?? snapshotOf('webdav');
    base.lastSuccess = options.completedAt === null ? null : successAt('webdav', options.completedAt);
    await start(page, { localSynchronized: true, ...options, snapshot: base });
    await openSettings(page);
  }

  const rowDetail = (page: Page) => syncSettingsRow(page).locator('.settings-detail');
  const stateText = (page: Page) => settingsPage(page).locator('.sync-text');
  const books = (page: Page) => cloudRow(page).locator('.settings-detail');

  test('today reads as the time on the row, the menu and the page of the cloud', async ({ page }) => {
    await open(page, { completedAt: '2026-12-23T14:12:00Z' });

    await expect(rowDetail(page)).toHaveText('WebDAV, synchronized today at 14:12');
    await openSyncMenu(page);
    await expect(stateText(page)).toHaveText('Today at 14:12, with WebDAV');
    await openService(page);
    await expect(lastFact(page)).toHaveText('today at 14:12');
  });

  test('the books in the cloud are counted, with the ones that are not on this device', async ({ page }) => {
    await open(page, { completedAt: '2026-12-23T14:12:00Z', localBooks: 7, journalBooks: 2 });
    await openSyncMenu(page);

    await expect(cloudRow(page).locator('.settings-row-text > span').nth(0)).toHaveText(SETTINGS.cloudBooks);
    await expect(books(page)).toHaveText('9 books, 2 not on this device');
  });

  test('one book, held here, reads as 1 book with no second clause', async ({ page }) => {
    await open(page, { completedAt: '2026-12-23T14:12:00Z', localBooks: 1, journalBooks: 0 });
    await openSyncMenu(page);

    await expect(books(page)).toHaveText('1 book');
  });

  test('an empty cloud reads as 0 books', async ({ page }) => {
    await open(page, { completedAt: '2026-12-23T14:12:00Z', localBooks: 0, journalBooks: 0 });
    await openSyncMenu(page);

    await expect(books(page)).toHaveText('0 books');
  });

  test('an earlier day reads as a localized date and time, never as an ISO timestamp', async ({ page }) => {
    await open(page, { completedAt: '2026-12-20T09:05:00Z' });

    await expect(rowDetail(page)).toHaveText(/^WebDAV, synchronized 20 Dec 2026.*09:05$/);
    expect(await rowDetail(page).innerText()).not.toMatch(/\d{4}-\d{2}-\d{2}T/);
  });

  // An unparseable completedAt (EC-20) cannot reach the page: the IPC boundary refuses it and the settings read as
  // unreadable instead. The text rule for it is covered by the sync-section unit tests.
  test('no success yet reads not yet synchronized', async ({ page }) => {
    await open(page, { completedAt: null });

    await expect(rowDetail(page)).toHaveText('WebDAV, not yet synchronized');
    await openService(page);
    await expect(lastFact(page)).toHaveText('never');
  });

  test('a snapshot without consent carries no time', async ({ page }) => {
    await open(page, { completedAt: null, snapshot: snapshotOf('webdav', { consent: null }) });

    await openService(page);
    await expect(lastFact(page)).toHaveText('never');
  });

  // EC-21.
  test('past midnight with the page open the time turns into a dated one without reopening', async ({ page }) => {
    await page.clock.install({ time: new Date('2026-12-23T23:58:30Z') });
    const snapshot = snapshotOf('webdav', { lastSuccess: successAt('webdav', '2026-12-23T23:58:00Z') });
    await start(page, { snapshot, localBooks: 2 });
    await openSettings(page);
    await expect(rowDetail(page)).toHaveText('WebDAV, synchronized today at 23:58');

    await page.clock.fastForward(2 * 60 * 1000);

    await expect(rowDetail(page)).toHaveText(/^WebDAV, synchronized 23 Dec 2026.*23:58$/);
  });

  test('a run that finishes while Settings is open updates the time in place and leaves the page alone', async ({ page }) => {
    await page.clock.install({ time: new Date(NOW) });
    const snapshot = snapshotOf('webdav', { lastSuccess: successAt('webdav', '2026-12-23T14:12:00Z') });
    await start(page, { snapshot, localBooks: 2, gateProvider: true, runCompletedAt: '2026-12-23T14:29:00Z' });
    await runInFlight(page);
    await openService(page);
    await expect(lastFact(page)).toHaveText('today at 14:12');
    const button = await disconnectButton(page).elementHandle();

    await page.evaluate(() => window.__mock.releaseProvider());

    await expect(lastFact(page)).toHaveText('today at 14:29');
    expect(await button?.evaluate(element => element.isConnected)).toBe(true);
  });

  test('a failed run leaves the previous time', async ({ page }) => {
    await page.clock.install({ time: new Date(NOW) });
    const snapshot = snapshotOf('webdav', { lastSuccess: successAt('webdav', '2026-12-23T14:12:00Z') });
    await start(page, { snapshot, localBooks: 2, gateProvider: true, providerMode: 'fail' });
    await runInFlight(page);
    await openService(page);

    await page.evaluate(() => window.__mock.releaseProvider());
    await expect.poll(async () => (await page.evaluate(() => window.__mock.finishTerminals)).length).toBe(1);

    expect(await page.evaluate(() => window.__mock.finishTerminals)).not.toContain('reconciled');
    await expect(lastFact(page)).toHaveText('today at 14:12');
  });
});

test.describe('Disconnect dialog', () => {
  test('opens a modal dialog naming the consequence, with Cancel focused and no native call yet', async ({ page }) => {
    await start(page, { snapshot: snapshotOf('dropbox') });
    await openService(page);

    await disconnectButton(page).click();

    await expect(confirmDialog(page)).toBeVisible();
    await expect(confirmDialog(page).getByRole('heading')).toHaveText('Disconnect Dropbox?');
    await expect(confirmDialog(page)).toContainText('Your books, highlights and notes stay on this device. Nothing is deleted from the sync folder.');
    await expect(confirmDialog(page).getByRole('button', { name: 'Cancel', exact: true })).toBeFocused();
    expect(await names(page)).not.toContain('disconnect_sync_provider');
  });

  test('names the configured provider in its title', async ({ page }) => {
    await start(page, { snapshot: snapshotOf('webdav') });
    await openService(page);

    await disconnectButton(page).click();

    await expect(confirmDialog(page).getByRole('heading')).toHaveText('Disconnect WebDAV?');
  });

  for (const [way, dismiss] of [
    ['Cancel', (page: Page) => confirmDialog(page).getByRole('button', { name: 'Cancel', exact: true }).click()],
    ['Escape', (page: Page) => page.keyboard.press('Escape')],
  ] as const) {
    test(way + ' closes only the dialog, returns the focus to Disconnect and sends no call', async ({ page }) => {
      await start(page, { snapshot: snapshotOf('dropbox') });
      await openService(page);
      await disconnectButton(page).click();

      await dismiss(page);

      await expect(confirmDialog(page)).toHaveCount(0);
      await expect(levelHeading(page, 'Dropbox')).toBeVisible();
      await expect(disconnectButton(page)).toBeFocused();
      expect(await names(page)).not.toContain('disconnect_sync_provider');
    });
  }
});

test.describe('confirmed Disconnect', () => {
  test('sends one call with no credential on screen, re-reads, returns to the menu and focuses the row of the cloud', async ({ page }) => {
    await start(page, { snapshot: snapshotOf('dropbox') });
    await openService(page);
    await quiet(page);
    const from = (await calls(page)).length;

    await disconnectButton(page).click();
    await confirmButton(page).click();

    await expectDisconnected(page, 'dropbox');
    const relevant = await since(page, from, ['disconnect_sync_provider', 'read_sync_settings']);
    expect(relevant.map(call => call.name)).toEqual(['disconnect_sync_provider', 'read_sync_settings']);
    expect(relevant[0].secrets).toBe('');
    await expect(serviceRow(page, 'dropbox').locator('.settings-detail')).toHaveText(SETTINGS.service.dropbox.hint);
    await expect(serviceRow(page, 'dropbox')).toBeFocused();
    await expect(await settingsProviderRow(page)).toHaveAttribute('data-provider-state', 'inactive');
    await expect(syncSettingsRow(page).locator('.settings-detail')).toHaveText('Not connected');
  });

  test('settles the admitted run before the native call, and its stale completion never writes a last synchronization', async ({ page }) => {
    await start(page, { snapshot: snapshotOf('webdav'), gateProvider: true, runCompletedAt: '2026-12-23T14:29:00Z' });
    await runInFlight(page);
    await openService(page);
    const from = (await calls(page)).length;

    await disconnectButton(page).click();
    await confirmButton(page).click();
    await expect.poll(async () => (await since(page, from, ['cancel_sync_run'])).length).toBe(1);
    await page.evaluate(() => window.__mock.releaseProvider());

    await expectDisconnected(page, 'webdav');
    const order = (await since(page, from, ['cancel_sync_run', 'disconnect_sync_provider', 'read_sync_settings'])).map(call => call.name);
    expect(order).toEqual(['cancel_sync_run', 'disconnect_sync_provider', 'read_sync_settings']);
    expect(await page.evaluate(() => window.__mock.finishTerminals)).toEqual(['cancelled']);
    expect(await settingsPage(page).innerText()).not.toContain('14:29');
    await expect((await settingsProviderRow(page)).locator('.settings-detail')).toHaveText('Not connected');
  });

  test('a double confirmation sends exactly one call', async ({ page }) => {
    await start(page, { snapshot: snapshotOf('dropbox'), disconnectMode: 'hold' });
    await openService(page);
    await disconnectButton(page).click();

    await confirmButton(page).dblclick();
    await page.keyboard.press('Enter');
    await page.keyboard.press('Enter');
    await page.evaluate(() => window.__mock.releaseDisconnect());

    await expectDisconnected(page, 'dropbox');
    expect((await names(page)).filter(name => name === 'disconnect_sync_provider')).toHaveLength(1);
  });
});

test.describe('Disconnect failure', () => {
  const alert = (page: Page) => settingsPage(page).locator('p[role=alert]');

  test('shows the fixed sentence only, still re-reads, keeps the page and focuses Disconnect; a second try clears the line first', async ({ page }) => {
    await start(page, { snapshot: snapshotOf('dropbox'), disconnectMode: 'reject' });
    await openService(page);
    await quiet(page);
    const from = (await calls(page)).length;

    await disconnectButton(page).click();
    await confirmButton(page).click();

    await expect(alert(page)).toHaveText(DISCONNECT_FAILED);
    expect(await settingsPage(page).innerText()).not.toContain('SENTINEL');
    await expect(confirmDialog(page)).toHaveCount(0);
    const relevant = (await since(page, from, ['disconnect_sync_provider', 'read_sync_settings'])).map(call => call.name);
    expect(relevant).toEqual(['disconnect_sync_provider', 'read_sync_settings']);
    await expect(levelHeading(page, 'Dropbox')).toBeVisible();
    await expect(disconnectButton(page)).toBeFocused();

    await page.evaluate(() => { window.__mock.disconnectMode = 'hold'; });
    await disconnectButton(page).click();
    await confirmButton(page).click();
    await expect(alert(page)).toHaveCount(0);
    await page.evaluate(() => window.__mock.releaseDisconnect());
    await expectDisconnected(page, 'dropbox');
  });

  test('a credential that could not be deleted after the revocation says the provider is disconnected and focuses its row', async ({ page }) => {
    await start(page, { snapshot: snapshotOf('dropbox'), disconnectMode: 'reject-after-revoke' });

    await confirmDisconnect(page);

    await expect(alert(page)).toHaveText(DISCONNECT_CREDENTIAL_KEPT);
    expect(await settingsPage(page).innerText()).not.toContain('SENTINEL');
    await expectDisconnected(page, 'dropbox');
    await expect(serviceRow(page, 'dropbox')).toBeFocused();
  });

  test('a secure-storage code other than a delete failure still says nothing was changed', async ({ page }) => {
    await start(page, { snapshot: snapshotOf('dropbox'), disconnectMode: 'reject-storage-unavailable' });

    await confirmDisconnect(page);

    await expect(alert(page)).toHaveText(DISCONNECT_FAILED);
    await expect(disconnectButton(page)).toBeFocused();
  });

  test('the credential-kept line is gone when Settings is reopened', async ({ page }) => {
    await start(page, { snapshot: snapshotOf('dropbox'), disconnectMode: 'reject-after-revoke' });
    await confirmDisconnect(page);
    await expect(alert(page)).toHaveText(DISCONNECT_CREDENTIAL_KEPT);

    await closeSettings(page);
    await openSyncMenu(page);

    await expect(serviceRow(page, 'dropbox')).toBeVisible();
    await expect(alert(page)).toHaveCount(0);
  });

  test('the credential-kept line is gone after a connect page is entered and left', async ({ page }) => {
    await start(page, { snapshot: snapshotOf('dropbox'), disconnectMode: 'reject-after-revoke' });
    await confirmDisconnect(page);
    await expect(alert(page)).toHaveText(DISCONNECT_CREDENTIAL_KEPT);

    await serviceRow(page, 'dropbox').click();
    await pageBack(page).click();

    await expect(serviceRow(page, 'dropbox')).toBeFocused();
    await expect(alert(page)).toHaveCount(0);
  });

  test('a failed re-read replaces the clouds by the unreadable sentence and focuses the page Back button', async ({ page }) => {
    await start(page, { snapshot: snapshotOf('dropbox') });
    await openService(page);
    await page.evaluate(() => { window.__mock.readMode = 'fail'; });

    await disconnectButton(page).click();
    await confirmButton(page).click();

    await expect(settingsPage(page).getByText(SYNC.overview.unreadable, { exact: true })).toBeVisible();
    await expectNoService(page);
    await expect(pageBack(page)).toBeFocused();
  });
});

test.describe('the connect and sign-in pages', () => {
  for (const [label, activate] of [
    ['a pointer click', (row: Locator) => row.click()],
    ['Enter', async (row: Locator) => { await row.focus(); await row.press('Enter'); }],
    ['Space', async (row: Locator) => { await row.focus(); await row.press('Space'); }],
  ] as const) {
    test('the Synchronization row opens the menu and a cloud its connect page with ' + label + ', focus on Back and no Close button', async ({ page }) => {
      await start(page, { snapshot: NONE });
      await openSettings(page);

      await activate(syncSettingsRow(page));
      await expect(levelHeading(page, 'Synchronization')).toBeVisible();
      await expect(pageBack(page)).toBeFocused();

      await activate(serviceRow(page, 'dropbox'));
      await expect(syncPanel(page)).toBeVisible();
      await expect(levelHeading(page, 'Connect Dropbox')).toBeVisible();
      await expect(pageBack(page)).toBeFocused();
      await expect(settingsPage(page).getByRole('button', { name: /^close$/i })).toHaveCount(0);
      await expect(serviceRow(page, 'dropbox')).toHaveCount(0);
      await expectTabStaysInside(page, settingsPage(page));
    });
  }

  test('connecting Dropbox shows the app key, the five categories in order and Connect', async ({ page }) => {
    await start(page, { snapshot: NONE });

    await openConnect(page, 'dropbox');

    await expect(syncPanel(page).getByLabel('Dropbox app key', { exact: true })).toBeVisible();
    await expect(syncPanel(page).getByLabel(SYNC.webdavFolder, { exact: true })).toHaveCount(0);
    const categories = syncPanel(page).locator('[data-sync-disclosure] [data-disclosure-category]');
    expect(await categories.evaluateAll(items => items.map(item => item.getAttribute('data-disclosure-category')))).toEqual(CATEGORIES);
    await expect(categories.last()).toHaveText('Cover images of your books');
    await expect(connectButton(page)).toBeVisible();
    await expect(syncPanel(page).locator('[data-sync-replaces]')).toHaveCount(0);
  });

  test('signing in again to WebDAV asks for the credential only: no folder and no disclosure', async ({ page }) => {
    await start(page, { snapshot: snapshotOf('webdav') });

    await openSignIn(page);

    await expect(levelHeading(page, 'Sign in to WebDAV')).toBeVisible();
    await expect(syncPanel(page).getByLabel(SYNC.webdavUser, { exact: true })).toBeVisible();
    await expect(syncPanel(page).getByLabel(SYNC.webdavPassword, { exact: true })).toBeVisible();
    await expect(syncPanel(page).getByLabel(SYNC.webdavFolder, { exact: true })).toHaveCount(0);
    await expect(syncPanel(page).locator('[data-sync-disclosure]')).toHaveCount(0);
    await expect(signInButton(page)).toBeVisible();
  });

  test('only a WebDAV folder can be changed, with the disclosure before it', async ({ page }) => {
    await start(page, { snapshot: snapshotOf('webdav') });

    await openConnect(page, 'webdav');

    await expect(syncPanel(page).locator('[data-sync-replaces]')).toHaveText(SYNC.replacesFolder);
    await expect(syncPanel(page).locator('[data-disclosure-category]')).toHaveCount(CATEGORIES.length);
  });

  test('the page of Dropbox offers no other folder', async ({ page }) => {
    await start(page, { snapshot: snapshotOf('dropbox') });

    await openService(page);

    await expect(settingsPage(page).locator('[data-opener="sign-in"]')).toBeVisible();
    await expect(settingsPage(page).locator('[data-opener="folder"]')).toHaveCount(0);
  });

  test('another cloud says what it takes the place of, and is the one in use after it is connected', async ({ page }) => {
    await start(page, { snapshot: snapshotOf('webdav') });
    await openConnect(page, 'dropbox');
    await expect(syncPanel(page).locator('[data-sync-replaces]')).toHaveText(SYNC.replaces('WebDAV'));

    await syncPanel(page).getByLabel('Dropbox app key', { exact: true }).fill('demo-app-key');
    await connectButton(page).click();

    await expect(serviceRow(page, 'dropbox')).toHaveAttribute('aria-current', 'true');
    await expect(serviceRow(page, 'dropbox')).toBeFocused();
    await expect(serviceRow(page, 'webdav')).not.toHaveAttribute('aria-current', 'true');
    await expect(serviceRow(page, 'dropbox').locator('.settings-detail')).toHaveText('In use · ' + PLACE.dropbox);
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
      await openConnect(page, 'webdav');
      await fillWebdav(page);
      await quiet(page);
      const from = (await calls(page)).length;

      await connectButton(page).click();

      await expectBracketed(page, from, ['connect_sync_provider', 'read_sync_settings']);
      if (mode === 'ok') {
        await expect(serviceRow(page, 'webdav')).toHaveAttribute('aria-current', 'true');
        return;
      }
      await expect(syncPanel(page).getByRole('alert')).toHaveText('The provider request failed; check the connection and retry.');
      await expect(syncPanel(page).getByLabel(SYNC.webdavPassword, { exact: true })).toHaveValue('');
      await expect(connectButton(page)).toBeFocused();
    });
  }

  test('a failed verification shows the same sentence once, not twice', async ({ page }) => {
    await start(page, { snapshot: NONE, connectMode: 'verification-failed' });
    await openConnect(page, 'dropbox');
    await syncPanel(page).getByLabel('Dropbox app key', { exact: true }).fill('demo-app-key');
    await connectButton(page).click();

    const sentence = 'Provider verification failed; reconnect the provider to retry.';
    await expect(syncPanel(page).getByRole('alert')).toHaveText(sentence);
    await expect(settingsPage(page).getByText(sentence, { exact: true })).toHaveCount(1);
  });

  for (const mode of ['ok', 'reject'] as const) {
    test('Sign in ' + (mode === 'ok' ? 'succeeding' : 'failing natively') + ' gates the foreground action around the call and offers it again after the re-read', async ({ page }) => {
      await start(page, { snapshot: snapshotOf('webdav'), reauthorizeMode: mode });
      await openSignIn(page);
      await fillCredential(page);
      await quiet(page);
      const from = (await calls(page)).length;

      await signInButton(page).click();

      await expectBracketed(page, from, ['reauthorize_sync_provider', 'read_sync_settings']);
      expect((await since(page, from, ['reauthorize_sync_provider']))[0].gated).toBe(true);
      if (mode === 'ok') await expect(serviceRow(page, 'webdav')).toBeFocused();
      else await expect(syncPanel(page).getByLabel(SYNC.webdavPassword, { exact: true })).toHaveValue('');
      await closeSettings(page);
      await expect(syncNow(page)).toHaveAttribute('aria-disabled', 'false');
    });
  }

  test('connecting another cloud disconnects the former one, connects the new one and re-reads, with the gate on and the credential cleared', async ({ page }) => {
    await start(page, { snapshot: snapshotOf('dropbox') });
    await openConnect(page, 'webdav');
    await fillWebdav(page);
    await quiet(page);
    const from = (await calls(page)).length;

    await connectButton(page).click();

    await expectBracketed(page, from, ['disconnect_sync_provider', 'connect_sync_provider', 'read_sync_settings']);
    expect((await since(page, from, ['disconnect_sync_provider']))[0].gated).toBe(true);
  });

  test('Disconnect calls native once and re-reads', async ({ page }) => {
    await start(page, { snapshot: snapshotOf('webdav') });
    await openService(page);
    await quiet(page);
    const from = (await calls(page)).length;

    await disconnectButton(page).click();
    await confirmButton(page).click();

    await expectBracketed(page, from, ['disconnect_sync_provider', 'read_sync_settings']);
  });
});

test.describe('Back and Escape, one layer at a time', () => {
  for (const [way, step] of [
    ['the Back arrows', (page: Page) => pageBack(page).click()],
    ['Escape alone', (page: Page) => page.keyboard.press('Escape')],
  ] as const) {
    test(way + ' step from the sign-in page to the cloud, the menu, the page and the library, each time on what opened it', async ({ page }) => {
      await page.setViewportSize({ width: 390, height: 600 });
      await start(page, { snapshot: snapshotOf('dropbox'), localBooks: 40 });
      await expect(page.getByRole('button', { name: 'Local 0', exact: true })).toBeVisible();
      await page.evaluate(() => window.scrollTo(0, 150));
      const scrolled = await page.evaluate(() => window.scrollY);
      await openSignIn(page);

      await step(page);
      await expect(syncPanel(page)).toBeHidden();
      await expect(settingsPage(page).locator('[data-opener="sign-in"]')).toBeFocused();

      await step(page);
      await expect(levelHeading(page, 'Synchronization')).toBeVisible();
      await expect(serviceRow(page, 'dropbox')).toBeFocused();

      await step(page);
      await expect(levelHeading(page, 'Settings')).toBeVisible();
      await expect(syncSettingsRow(page)).toBeFocused();

      await step(page);
      await expect(settingsPage(page)).toBeHidden();
      await expect(gear(page)).toBeFocused();
      expect(await page.evaluate(() => window.scrollY)).toBe(scrolled);
      await expect(page.locator('dialog[open]')).toHaveCount(0);
    });
  }

  test('a dialog over the page closes first on Escape, then the page on the next Escape', async ({ page }) => {
    await start(page, { snapshot: snapshotOf('dropbox') });
    await openService(page);
    await disconnectButton(page).click();

    await page.keyboard.press('Escape');
    await expect(confirmDialog(page)).toHaveCount(0);
    await expect(disconnectButton(page)).toBeFocused();

    await page.keyboard.press('Escape');
    await expect(disconnectButton(page)).toHaveCount(0);
    await expect(serviceRow(page, 'dropbox')).toBeFocused();
  });

  test('leaving the connect page of another cloud changes nothing', async ({ page }) => {
    await start(page, { snapshot: snapshotOf('dropbox') });
    await openConnect(page, 'webdav');
    await fillWebdav(page);

    await page.keyboard.press('Escape');

    await expect(syncPanel(page)).toBeHidden();
    await expect(serviceRow(page, 'webdav')).toBeFocused();
    await expect(serviceRow(page, 'dropbox')).toHaveAttribute('aria-current', 'true');
    expect(await names(page)).not.toContain('disconnect_sync_provider');
  });

  test('Escape from a text field applies the step and discards what was typed with the unmounted form', async ({ page }) => {
    await start(page, { snapshot: NONE });
    await openConnect(page, 'dropbox');
    const appKey = syncPanel(page).getByLabel('Dropbox app key', { exact: true });
    await appKey.fill('typed-app-key');
    await expect(appKey).toBeFocused();

    await page.keyboard.press('Escape');
    await expect(syncPanel(page)).toBeHidden();
    await expect(serviceRow(page, 'dropbox')).toBeFocused();

    await serviceRow(page, 'dropbox').click();
    await expect(syncPanel(page).getByLabel('Dropbox app key', { exact: true })).toHaveValue('');
  });

  test('Escape with nothing open over the library does nothing', async ({ page }) => {
    await start(page, { snapshot: snapshotOf('dropbox') });
    await expect(page.getByRole('button', { name: 'Local 0', exact: true })).toBeVisible();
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
      await openSignIn(page);
      await page.keyboard.press('Escape');
      await disconnectButton(page).click();
      await expect(confirmDialog(page)).toBeVisible();
      await page.keyboard.press('Escape');
      await expect(confirmDialog(page)).toHaveCount(0);
      await page.keyboard.press('Escape');
      await expect(serviceRow(page, 'dropbox')).toBeFocused();
      await page.keyboard.press('Escape');
      await expect(syncSettingsRow(page)).toBeFocused();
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
    await openService(page);
    await disconnectButton(page).click();
    await expect(confirmDialog(page)).toBeVisible();

    await pressBack(page);
    await expect(confirmDialog(page)).toHaveCount(0);
    await expect(disconnectButton(page)).toBeFocused();

    await pressBack(page);
    await expect(serviceRow(page, 'dropbox')).toBeFocused();

    await pressBack(page);
    await expect(syncSettingsRow(page)).toBeFocused();

    await pressBack(page);
    await expect(settingsPage(page)).toBeHidden();
    await expect(gear(page)).toBeFocused();
    await expect.poll(() => page.evaluate(() => window.__mock.removed)).toBe(1);
    expect(await page.evaluate(() => window.__mock.registered)).toBe(1);
    await expect(page.locator('dialog[open]')).toHaveCount(0);
  });

  test('holds during a pending connect and leaves the page once the change has settled', async ({ page }) => {
    await start(page, { snapshot: NONE, android: true, connectMode: 'hold' });
    await openConnect(page, 'webdav');
    await fillWebdav(page);
    await connectButton(page).click();
    await expect(syncPanel(page).getByRole('status')).toContainText(SETTINGS.service.webdav.waiting);

    await pressBack(page);
    await expect(syncPanel(page)).toBeVisible();
    await syncPanel(page).getByRole('button', { name: 'Cancel', exact: true }).click();
    await expect(syncPanel(page).getByRole('status')).toHaveCount(0);

    await pressBack(page);
    await expect(syncPanel(page)).toBeHidden();
    await expect(serviceRow(page, 'webdav')).toBeFocused();
  });
});

test.describe('hold during a change', () => {
  test('Escape and Back close nothing while a connect is pending; Cancel settles it and Escape works again', async ({ page }) => {
    await start(page, { snapshot: NONE, connectMode: 'hold' });
    await openConnect(page, 'webdav');
    await fillWebdav(page);

    await connectButton(page).click();
    await expect(syncPanel(page).getByRole('status')).toContainText(SETTINGS.service.webdav.waiting);
    await expect(syncPanel(page).getByRole('button', { name: 'Cancel', exact: true })).toBeFocused();

    await page.keyboard.press('Escape');
    await pageBack(page).click();
    await expect(syncPanel(page).getByRole('status')).toBeVisible();
    await expect(page.locator('dialog.settings-page[open]')).toHaveCount(1);

    await syncPanel(page).getByRole('button', { name: 'Cancel', exact: true }).click();
    await expect.poll(async () => (await names(page)).includes('cancel_sync_connect')).toBe(true);
    await expect(syncPanel(page).getByRole('status')).toHaveCount(0);

    await page.keyboard.press('Escape');
    await expect(syncPanel(page)).toBeHidden();
    await expect(serviceRow(page, 'webdav')).toBeFocused();
  });

  test('Cancel while the setup in use is being disconnected opens no sign-in', async ({ page }) => {
    // What a connection that failed its verification leaves: the next attempt disconnects it first.
    const failed = providerOf('dropbox', { verification: 'failed', active: false, credentialPresent: false });
    await start(page, { snapshot: { ...NONE, provider: failed }, disconnectMode: 'hold' });
    await openConnect(page, 'dropbox');
    await page.locator('#sync-app-key').fill('abcdefghijklmno');
    await connectButton(page).click();
    await expect.poll(async () => (await names(page)).includes('disconnect_sync_provider')).toBe(true);

    await syncPanel(page).getByRole('button', { name: 'Cancel', exact: true }).click();
    await page.evaluate(() => window.__mock.releaseDisconnect());

    await expect(syncPanel(page).getByRole('alert')).toContainText('cancelled');
    await expect(connectButton(page)).toBeFocused();
    expect(await names(page)).not.toContain('connect_sync_provider');
  });

  test('Cancel gives the page back at once when the native side does not end', async ({ page }) => {
    await start(page, { snapshot: NONE, connectMode: 'deaf' });
    await openConnect(page, 'webdav');
    await fillWebdav(page);
    await connectButton(page).click();

    await syncPanel(page).getByRole('button', { name: 'Cancel', exact: true }).click();

    await expect(syncPanel(page).getByRole('alert')).toContainText('cancelled');
    await expect(connectButton(page)).toBeFocused();
    expect(await names(page)).toContain('cancel_sync_connect');
    await page.keyboard.press('Escape');
    await expect(serviceRow(page, 'webdav')).toBeFocused();
  });

  test('a connection that was made before the cancel arrived is shown as connected', async ({ page }) => {
    await start(page, { snapshot: NONE, connectMode: 'deaf' });
    await openConnect(page, 'webdav');
    await fillWebdav(page);
    await connectButton(page).click();
    await syncPanel(page).getByRole('button', { name: 'Cancel', exact: true }).click();
    await expect(connectButton(page)).toBeVisible();

    await page.evaluate(() => window.__mock.releaseConnect());

    // A finished connection returns to the Synchronization page, on the row of its service.
    await expect(levelHeading(page, 'Synchronization')).toBeVisible();
    await expect(serviceRow(page, 'webdav')).toContainText('In use');
    await expect(serviceRow(page, 'webdav')).toBeFocused();
  });

  test('Escape and Back close nothing while a confirmed Disconnect is pending', async ({ page }) => {
    await start(page, { snapshot: snapshotOf('dropbox'), disconnectMode: 'hold' });
    await confirmDisconnect(page);
    await expect(disconnectButton(page)).toBeDisabled();

    await page.keyboard.press('Escape');
    await pageBack(page).click();
    await expect(levelHeading(page, 'Dropbox')).toBeVisible();

    await page.evaluate(() => window.__mock.releaseDisconnect());
    await expectDisconnected(page, 'dropbox');
    await page.keyboard.press('Escape');
    await expect(levelHeading(page, 'Settings')).toBeVisible();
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

  test('no password or token sentinel survives connect, sign-in, a change of folder or disconnect, failing or not', async ({ page }) => {
    const consoleLines: string[] = [];
    page.on('console', message => consoleLines.push(message.text()));
    page.on('pageerror', error => consoleLines.push(error.message));
    await start(page, { snapshot: NONE, connectMode: 'reject' });

    // A failing Connect with a bearer token.
    await openConnect(page, 'webdav');
    await syncPanel(page).getByLabel(SYNC.webdavFolder, { exact: true }).fill(DESTINATION);
    await syncPanel(page).getByRole('button', { name: SYNC.useToken, exact: true }).click();
    await syncPanel(page).getByLabel(SYNC.webdavToken, { exact: true }).fill(TOKEN);
    await connectButton(page).click();
    await expect(syncPanel(page).getByRole('alert')).toBeVisible();
    await sweep(page, consoleLines);

    // A successful Connect with a password.
    await page.evaluate(() => { window.__mock.connectMode = 'ok'; });
    await syncPanel(page).getByRole('button', { name: SYNC.usePassword, exact: true }).click();
    await fillCredential(page, PASSWORD);
    await connectButton(page).click();
    await expect(serviceRow(page, 'webdav')).toHaveAttribute('aria-current', 'true');
    await sweep(page, consoleLines);

    // A sign-in with a password, failing.
    await page.evaluate(() => { window.__mock.reauthorizeMode = 'reject'; });
    await openSignIn(page);
    await fillCredential(page, PASSWORD);
    await signInButton(page).click();
    await expect(syncPanel(page).getByRole('alert')).toBeVisible();
    await sweep(page, consoleLines);

    // Another folder with a password.
    await openConnect(page, 'webdav');
    await syncPanel(page).getByLabel(SYNC.webdavFolder, { exact: true }).fill('https://other.example.test/books');
    await fillCredential(page, PASSWORD);
    await connectButton(page).click();
    await expect(serviceRow(page, 'webdav')).toContainText('other.example.test/books');
    await sweep(page, consoleLines);

    // Disconnect.
    await confirmDisconnect(page);
    await expectDisconnected(page, 'webdav');
    await sweep(page, consoleLines);
  });
});

/** The three removed books the lists below are drawn from; their titles sort Alpha, Beta, then the file name. */
const ALPHA: RemovedSeed = { title: 'Alpha journal', author: 'Al Writer', filename: 'alpha.epub', source: 'journal' };
const BETA: RemovedSeed = { title: 'Beta native', author: 'Bea Writer', filename: 'beta.epub', source: 'native' };
const UNTITLED: RemovedSeed = { title: '', author: '', filename: 'untitled-book.epub', source: 'journal' };

const restoreOf = (page: Page, seed: RemovedSeed) =>
  removedBookRows(page).filter({ hasText: seed.title }).getByRole('button', { name: SETTINGS.restore, exact: true });
const restoreRequests = (page: Page) => page.evaluate(() => window.__mock.restores);
const alertOf = (page: Page) => settingsPage(page).getByRole('alert');
const statusOf = (page: Page) => settingsPage(page).getByRole('status');

test.describe('the row of the books', () => {
  const detail = (page: Page) => cloudRow(page).locator('.settings-detail');

  test('sits before the clouds and is called after the cloud while one is in use', async ({ page }) => {
    await start(page, { snapshot: snapshotOf('dropbox'), removed: [ALPHA] });
    await openSyncMenu(page);

    const order = await settingsPage(page).locator('.settings-row').evaluateAll(rows => rows.map(row => row.querySelector('.settings-row-text > span')?.textContent));

    expect(order).toEqual([SETTINGS.cloudBooks, 'Dropbox', 'WebDAV']);
  });

  test('is absent with no cloud and nothing removed', async ({ page }) => {
    await start(page, { snapshot: NONE });
    await openSyncMenu(page);

    await expect(serviceRow(page, 'dropbox')).toBeVisible();
    await expect(cloudRow(page)).toHaveCount(0);
  });

  for (const [text, removed] of [['1 book', [ALPHA]], ['3 books', [ALPHA, BETA, UNTITLED]]] as const) {
    test('with no cloud it is the removed books, and says ' + text, async ({ page }) => {
      await start(page, { snapshot: NONE, removed: [...removed] });
      await openSyncMenu(page);

      await expect(cloudRow(page).locator('.settings-row-text > span')).toHaveText([SETTINGS.removedBooks, text]);
    });
  }

  test('is drawn with its count while the settings read is still held', async ({ page }) => {
    await start(page, { snapshot: snapshotOf('dropbox'), readMode: 'hold', removed: [ALPHA, BETA] });
    await openSettings(page);
    await syncRow(page).click();

    await expect(detail(page)).toHaveText('2 books');
    await expectNoService(page);
  });

  test('is drawn with its count after a failed settings read', async ({ page }) => {
    await start(page, { snapshot: snapshotOf('dropbox'), readMode: 'fail', removed: [ALPHA] });
    await openSettings(page);
    await syncRow(page).click();

    await expect(settingsPage(page).getByText(SYNC.overview.unreadable, { exact: true })).toBeVisible();
    await expect(detail(page)).toHaveText('1 book');
  });
});

test.describe('the Removed books level', () => {
  test('opens as a level of the one dialog, with Back focused and the heading of the cloud', async ({ page }) => {
    await start(page, { snapshot: snapshotOf('dropbox'), removed: [ALPHA] });

    await openRemovedBooks(page);

    await expect(page.locator('dialog[open]')).toHaveCount(1);
    await expect(levelHeading(page, SETTINGS.cloudBooks)).toBeVisible();
    await expect(settingsPage(page).getByRole('heading', { level: 3, name: SETTINGS.cloudRemoved(1), exact: true })).toBeVisible();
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

  test('with a cloud and nothing removed lists no removed book', async ({ page }) => {
    await start(page, { snapshot: snapshotOf('dropbox') });
    await openRemovedBooks(page);

    await expect(settingsPage(page).getByText(SETTINGS.cloudBooksEmpty, { exact: true })).toBeVisible();
    await expect(removedBookRows(page)).toHaveCount(0);
  });

  test('with no cloud and nothing left shows the one muted note and only Back to focus', async ({ page }) => {
    await start(page, { snapshot: NONE, removed: [ALPHA] });
    await openRemovedBooks(page);
    await expect(levelHeading(page, SETTINGS.removedBooks)).toBeVisible();

    await restoreRemoved(page, ALPHA.title);

    await expect(settingsPage(page).getByText(SETTINGS.removedBooksEmpty, { exact: true })).toBeVisible();
    const focusable = await settingsPage(page).locator('button, a[href], input, select, textarea, [tabindex]').evaluateAll(
      elements => elements.map(element => element.getAttribute('aria-label')));
    expect(focusable).toEqual([SETTINGS.back]);
  });

  test('lists the rows while the settings read is held', async ({ page }) => {
    await start(page, { snapshot: snapshotOf('dropbox'), readMode: 'hold', removed: [ALPHA] });

    await openRemovedBooks(page);

    await expect(removedBookRows(page)).toHaveCount(1);
  });

  test('lists the rows after a failed settings read', async ({ page }) => {
    await start(page, { snapshot: snapshotOf('dropbox'), readMode: 'fail', removed: [ALPHA, BETA] });

    await openRemovedBooks(page);

    await expect(removedBookRows(page)).toHaveCount(2);
  });

  test('opening the level and stepping back reads this device only (NFR-01)', async ({ page }) => {
    await start(page, { snapshot: snapshotOf('dropbox'), removed: [ALPHA, BETA] });
    await expect(page.getByRole('button', { name: 'Local 0', exact: true })).toBeVisible();
    await quiet(page);
    const before = (await calls(page)).length;

    await openRemovedBooks(page);
    await expect(removedBookRows(page)).toHaveCount(2);
    await pageBack(page).click();
    await closeSettings(page);

    expect((await names(page)).slice(before).filter(name => !LOCAL_READS.includes(name))).toEqual([]);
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
    await expect(removedBookRows(page)).toHaveCount(0);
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

  test('lowers the count on the row once the level is left', async ({ page }) => {
    await start(page, { snapshot: NONE, removed: [ALPHA, BETA] });
    await openRemovedBooks(page);
    await restoreRemoved(page, ALPHA.title);
    await expect(statusOf(page)).toHaveText(SETTINGS.restoreSuccess);

    await pageBack(page).click();

    await expect(cloudRow(page).locator('.settings-detail')).toHaveText('1 book');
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

    await expect(levelHeading(page, SETTINGS.cloudBooks)).toBeVisible();
  });

  test('holds Escape', async ({ page }) => {
    await pendingRestore(page);

    await page.keyboard.press('Escape');

    await expect(levelHeading(page, SETTINGS.cloudBooks)).toBeVisible();
  });

  test('holds Android Back', async ({ page }) => {
    await pendingRestore(page);

    await page.evaluate(() => window.__mock.backPress());

    await expect(levelHeading(page, SETTINGS.cloudBooks)).toBeVisible();
  });

  test('lets the level step back once the Restore has settled', async ({ page }) => {
    await pendingRestore(page);
    await page.evaluate(() => window.__mock.releaseRestore());
    await expect(statusOf(page)).toHaveText(SETTINGS.restoreSuccess);

    await page.keyboard.press('Escape');

    await expect(levelHeading(page, SETTINGS.cloudBooks)).toBeHidden();
    await expect(settingsPage(page)).toBeVisible();
  });
});

test.describe('Back, Escape and Android Back from the books in the cloud', () => {
  test('the Back arrow steps from the level to the menu, not to the library', async ({ page }) => {
    await start(page, { snapshot: snapshotOf('dropbox'), removed: [ALPHA] });
    await openRemovedBooks(page);

    await pageBack(page).click();

    await expect(levelHeading(page, SETTINGS.cloudBooks)).toBeHidden();
    await expect(settingsPage(page).getByRole('heading', { level: 2, name: SETTINGS.syncSection })).toBeVisible();
  });

  test('the Back arrow returns the focus to the row of the books', async ({ page }) => {
    await start(page, { snapshot: snapshotOf('dropbox'), removed: [ALPHA] });
    await openRemovedBooks(page);

    await pageBack(page).click();

    await expect(cloudRow(page)).toBeFocused();
  });

  test('Escape steps from the level to the menu and focuses the row of the books', async ({ page }) => {
    await start(page, { snapshot: snapshotOf('dropbox'), removed: [ALPHA] });
    await openRemovedBooks(page);

    await page.keyboard.press('Escape');

    await expect(levelHeading(page, SETTINGS.cloudBooks)).toBeHidden();
    await expect(cloudRow(page)).toBeFocused();
  });

  test('two more Escapes leave Settings and focus the gear', async ({ page }) => {
    await start(page, { snapshot: snapshotOf('dropbox'), removed: [ALPHA] });
    await openRemovedBooks(page);
    await page.keyboard.press('Escape');
    await expect(cloudRow(page)).toBeFocused();
    await page.keyboard.press('Escape');
    await expect(syncSettingsRow(page)).toBeFocused();

    await page.keyboard.press('Escape');

    await expect(settingsPage(page)).toBeHidden();
    await expect(gear(page)).toBeFocused();
  });

  test('Android Back closes one level per event and then leaves Settings', async ({ page }) => {
    await start(page, { snapshot: snapshotOf('dropbox'), removed: [ALPHA], android: true });
    await openRemovedBooks(page);

    await page.evaluate(() => window.__mock.backPress());
    await expect(levelHeading(page, SETTINGS.syncSection)).toBeVisible();

    await page.evaluate(() => window.__mock.backPress());
    await expect(levelHeading(page, SETTINGS.pageTitle)).toBeVisible();

    await page.evaluate(() => window.__mock.backPress());
    await expect(settingsPage(page)).toBeHidden();
  });

  test('Android Back from the level returns the focus to the row of the books', async ({ page }) => {
    await start(page, { snapshot: snapshotOf('dropbox'), removed: [ALPHA], android: true });
    await openRemovedBooks(page);

    await page.evaluate(() => window.__mock.backPress());

    await expect(cloudRow(page)).toBeFocused();
  });
});

test.describe('the feedback row', () => {
  const row = (page: Page) => settingsPage(page).getByRole('button', { name: SETTINGS.feedback });

  test('comes after the sections, says where the email goes and asks the native side for it', async ({ page }) => {
    await start(page, { snapshot: NONE });
    await openSettings(page);

    await expect(settingsPage(page).locator('button').nth(-2)).toHaveText('Send feedbackOpens an email to apps@paolosantucci.com');
    await row(page).click();

    await expect.poll(() => page.evaluate(() => window.__mock.feedback)).toEqual([
      { text: { subject: 'Feedback on minima', note: 'These lines help to understand a problem. You can delete them.' } },
    ]);
    await expect(settingsPage(page).getByRole('alert')).toHaveCount(0);
  });

  test('gives the address when no email app opened', async ({ page }) => {
    await start(page, { snapshot: NONE, noEmailApp: true });
    await page.setViewportSize({ width: 390, height: 640 });
    await openSettings(page);

    await row(page).click();

    await expect(settingsPage(page).getByRole('alert')).toHaveText('No email app opened. You can write to apps@paolosantucci.com.');
    await expect(settingsPage(page).getByRole('alert')).toBeInViewport({ ratio: 1 });
  });
});

test.describe('the support row', () => {
  const row = (page: Page) => settingsPage(page).getByRole('button', { name: SETTINGS.support });

  test('comes last, says what it opens and asks the native side for it', async ({ page }) => {
    await start(page, { snapshot: NONE });
    await openSettings(page);

    await expect(settingsPage(page).locator('button').last()).toHaveText('Support the projectOpens Ko-fi in the browser');
    await row(page).click();

    await expect.poll(() => page.evaluate(() => window.__mock.supportVisits)).toBe(1);
    await expect(settingsPage(page).getByRole('alert')).toHaveCount(0);
  });

  test('gives the address when the browser did not open', async ({ page }) => {
    await start(page, { snapshot: NONE, noBrowser: true });
    await page.setViewportSize({ width: 390, height: 640 });
    await openSettings(page);

    await row(page).click();

    await expect(settingsPage(page).getByRole('alert')).toHaveText('The browser did not open. The page is ko-fi.com/D1D31YPYRX.');
    await expect(settingsPage(page).getByRole('alert')).toBeInViewport({ ratio: 1 });
  });
});

test.describe('the Export section', () => {
  test('follows Synchronization', async ({ page }) => {
    await start(page, { snapshot: snapshotOf('dropbox') });
    await openSettings(page);

    await expect(settingsPage(page).getByRole('heading', { level: 3 })).toHaveText([...SETTINGS_SECTIONS]);
  });

  test('adds one row for each export to the buttons: Back, the Synchronization row, the three menus, the feedback and the support', async ({ page }) => {
    await start(page, { snapshot: snapshotOf('dropbox') });
    await openSettings(page);

    await expect(settingsPage(page).locator('button:not([disabled])')).toHaveCount(7);
  });

  test('is drawn with no provider, with only Back, the Synchronization row, the three menus, the feedback and the support to focus', async ({ page }) => {
    await start(page, { snapshot: NONE });
    await openSettings(page);

    await expect(settingsPage(page).getByRole('heading', { level: 3 })).toHaveText([...SETTINGS_SECTIONS]);
    await expect(settingsPage(page).locator('button:not([disabled])')).toHaveCount(7);
  });

  test('is drawn before the settings read has finished', async ({ page }) => {
    await start(page, { snapshot: snapshotOf('dropbox'), readMode: 'hold' });
    await openSettings(page);

    await expect(settingsPage(page).getByRole('heading', { level: 3 })).toHaveText([...SETTINGS_SECTIONS]);
  });

  test('reads only the export settings and the vault when the page opens (NFR-01)', async ({ page }) => {
    await start(page, { snapshot: snapshotOf('dropbox') });
    await expect(page.getByRole('button', { name: 'Local 0', exact: true })).toBeVisible();
    await quiet(page);
    const before = (await calls(page)).length;

    await openSettings(page);
    await expect(settingsPage(page).getByRole('heading', { level: 3, name: EXPORT.section })).toBeVisible();

    await expect(settingsPage(page).getByRole('button', { name: EXPORT.quoteSection })).toBeVisible();
    expect((await names(page)).slice(before).sort()).toEqual(['read_vault', 'settings_load']);
  });

  test('stores no setting through the Synchronization menu and its pages', async ({ page }) => {
    await start(page, { snapshot: snapshotOf('dropbox'), removed: [ALPHA] });
    await quiet(page);
    const before = (await calls(page)).length;

    await openRemovedBooks(page);
    await openSignIn(page);
    await closeSettings(page);

    expect((await names(page)).slice(before).filter(name => /^settings_(save|reset)$/.test(name))).toEqual([]);
  });
});
