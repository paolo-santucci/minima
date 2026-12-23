/* SPDX-License-Identifier: MPL-2.0 */
import { test, expect, type Page } from '@playwright/test';
import { zipSync, strToU8 } from 'fflate';
import { closeSettings, openSyncPanel, openSyncSetup } from './support/sync-ui';

/**
 * The header cloud panel (spec FR-24 to FR-28, EC-23): the status, Synchronize now, the
 * Materialization lines and the Synchronized books list, never a setup control. The native side is a
 * fake `__TAURI_INTERNALS__`: it proves the frontend behaviour only.
 */

const DESTINATION = 'https://dav.example.test/books';
const CATEGORIES = ['library-metadata', 'highlights-and-notes', 'per-device-progress', 'referenced-epub-files', 'book-covers'];
const BOOK = { id: 'a'.repeat(64), title: 'Minima Fixture', author: 'Test Author', filename: 'fixture.epub' };

/** A one-chapter publication, so a book opens and the reader's own sync panel can be read. */
const FIXTURE = Buffer.from(zipSync({
  mimetype: [strToU8('application/epub+zip'), { level: 0 }],
  'META-INF/container.xml': strToU8('<container xmlns="urn:oasis:names:tc:opendocument:xmlns:container" version="1.0"><rootfiles><rootfile full-path="book.opf" media-type="application/oebps-package+xml"/></rootfiles></container>'),
  'book.opf': strToU8('<package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="id"><metadata xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:identifier id="id">urn:uuid:minima-panel</dc:identifier><dc:title>Minima Fixture</dc:title><dc:language>en</dc:language><meta property="dcterms:modified">2026-01-01T00:00:00Z</meta></metadata><manifest><item id="nav" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav"/><item id="one" href="one.xhtml" media-type="application/xhtml+xml"/></manifest><spine><itemref idref="one"/></spine></package>'),
  'nav.xhtml': strToU8('<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops"><head><title>Contents</title></head><body><nav epub:type="toc"><ol><li><a href="one.xhtml">Chapter 1</a></li></ol></nav></body></html>'),
  'one.xhtml': strToU8('<html xmlns="http://www.w3.org/1999/xhtml"><head><title>One</title></head><body><h1>Chapter 1</h1><p>A quiet page.</p></body></html>'),
}));

type Provider = {
  kind: 'dropbox' | 'webdav'; destination: string; verification: 'verified'; active: boolean;
  appKey: string | null; webdavAuthMode: 'basic' | null; credentialPresent: boolean;
};

interface MockOptions {
  /** The stored provider row; null means no setup at all. */
  provider?: Provider | null;
  /** One local change waits in the outbox, so a run publishes and can meet a contended journal. */
  pending?: boolean;
  /** How the provider answers a foreground run. */
  providerFailure?: 'offline' | 'error' | 'conflict';
  /** The provider reply is held until the test releases it. */
  gateProvider?: boolean;
  /** The native credential replacement is held until the test releases it. */
  deferReauthorize?: boolean;
}

declare global {
  interface Window { __panel: { commands: string[]; releaseProvider(): void; releaseReauthorize(): void } }
}

const WEBDAV: Provider = {
  kind: 'webdav', destination: DESTINATION, verification: 'verified', active: true,
  appKey: null, webdavAuthMode: 'basic', credentialPresent: true,
};
const DROPBOX: Provider = {
  kind: 'dropbox', destination: '/', verification: 'verified', active: true,
  appKey: 'appkey1234567890', webdavAuthMode: null, credentialPresent: true,
};

/** Installs the native mock; every command outside its list throws, so an unexpected one fails the test. */
async function installNative(page: Page, options: MockOptions = {}) {
  await page.addInitScript(({ options, book, fixtureBase64, destination, categories }) => {
    const mock: Window['__panel'] = { commands: [], releaseProvider: () => {}, releaseReauthorize: () => {} };
    const provider = options.provider === undefined ? null : options.provider;
    const consent = provider ? { destination: provider.destination, disclosureVersion: 4, categories } : null;
    let revision = 1;
    let documentText = JSON.stringify({
      version: 1, deviceId: '00000000-0000-4000-8000-000000000001', observed: {}, journal: { version: 1, operations: [] },
    });
    let providerGate: Promise<void> | null = options.gateProvider
      ? new Promise<void>(resolve => { mock.releaseProvider = resolve; })
      : null;
    const reauthorizeGate = options.deferReauthorize
      ? new Promise<void>(resolve => { mock.releaseReauthorize = resolve; })
      : null;
    let runActive = false;
    let pendingLeft = options.pending ? 130 : 0;
    let lease: string | null = null;
    const bytes = () => Uint8Array.from(atob(fixtureBase64), char => char.charCodeAt(0)).buffer;
    const scope = { configurationId: 'configuration-1', kind: provider?.kind ?? 'webdav', destination: provider?.destination ?? destination };
    const invoke = async (command: string, args: any = {}): Promise<unknown> => {
      mock.commands.push(command);
      switch (command) {
        case 'list_reading_marks': return { items: [] };
        case 'list_library': return [book];
        case 'backfill_catalog_metadata': return { updated: 0, remaining: 0, failed: 0 };
        case 'supports_obsidian_file_export': return false;
        case 'list_materialization_catalog': return { revision, pendingCapture: false, items: [] };
        case 'read_cover_thumbnail':
        case 'write_cover_thumbnail': return null;
        case 'read_sync_settings':
          return { secureStorage: 'available', provider, consent, lastSuccess: null, admissionWatermark: '0' };
        case 'reauthorize_sync_provider':
          await reauthorizeGate;
          return { kind: provider?.kind, session: 2, destination: provider?.destination };
        case 'acquire_sync_session':
          runActive = true;
          return {
            requestId: args.input.requestId, runId: 'run-1',
            provider: { kind: scope.kind, session: 1, destination: scope.destination }, scope, lastSuccess: null,
          };
        case 'cancel_sync_run': return { cancelRequested: true };
        case 'finish_sync_run':
          runActive = false;
          return args.input.terminal === 'reconciled'
            ? { terminal: 'reconciled', lastSuccess: { scope, completedAt: '2026-01-02T03:04:05Z' } }
            : { terminal: args.input.terminal };
        case 'read_sync_snapshot': {
          const waiting = args.includePending === true && runActive && pendingLeft > 0;
          if (waiting) pendingLeft -= 1;
          const pending = waiting
            ? {
                sequence: 1, kind: 'state', bookId: book.id, capturedAt: '2026-01-01T00:00:00Z',
                payload: JSON.stringify({ id: book.id, cfi: '/6/4', wordsPerMinute: 250, highlights: [] }),
              }
            : null;
          return { revision, document: documentText, pending };
        }
        case 'commit_sync_snapshot':
          if (args.revision !== revision) return false;
          documentText = String(args.document);
          revision += 1;
          return true;
        case 'sync_provider_request': {
          if (options.providerFailure === 'offline') throw { code: 'offline', message: 'provider unreachable' };
          if (args.request.method === 'GET') {
            if (providerGate) await providerGate;
            providerGate = null;
            return options.providerFailure === 'error'
              ? { status: 500, headers: {}, body: 'provider failure' }
              : { status: 404, headers: {}, body: '' };
          }
          return options.providerFailure === 'conflict' ? { status: 412, headers: {}, body: '' } : { status: 201, headers: {}, body: '' };
        }
        case 'upload_cover_object': return { status: 'no-thumbnail' };
        case 'download_cover_object': return { status: 'held' };
        case 'acquire_book_lease':
          if (lease !== null) return { kind: 'deferred', reason: 'reader-busy' };
          lease = '00000000-0000-4000-8000-0000000000ee';
          return { kind: 'acquired', leaseId: lease };
        case 'release_book_lease':
          lease = null;
          return { released: true };
        case 'read_publication_v2':
        case 'read_publication': return bytes();
        case 'read_reading_state_v2': return null;
        case 'write_leased_reading_state': return { saved: true };
        default: throw new Error('Unexpected native command: ' + command);
      }
    };
    Object.assign(window, { isTauri: true, __panel: mock, __TAURI_INTERNALS__: { invoke, transformCallback: () => 0 } });
  }, { options, book: BOOK, fixtureBase64: FIXTURE.toString('base64'), destination: DESTINATION, categories: CATEGORIES });
  await page.goto('/');
  await expect(page.getByRole('button', { name: /Minima Fixture/ })).toBeVisible();
}

const cloudButton = (page: Page) => page.getByRole('button', { name: 'Synchronization', exact: true });
const panel = (page: Page) => page.locator('div.sync-panel');
const statusRegion = (page: Page) => panel(page).locator('section[aria-label="Synchronization status"] [role="status"]');
const synchronizeNow = (page: Page) => panel(page).getByRole('button', { name: 'Synchronize now', exact: true });
const reviewTrigger = (page: Page) => panel(page).getByRole('button', { name: 'Synchronized books', exact: true });
const commandCount = (page: Page, command: string) =>
  page.evaluate(name => window.__panel.commands.filter(item => item === name).length, command);

test.describe('the cloud icon', () => {
  test('keeps its name, toggles aria-expanded and points at the polite status line', async ({ page }) => {
    await installNative(page, { provider: WEBDAV });
    await expect(cloudButton(page)).toHaveAttribute('aria-expanded', 'false');
    await expect(cloudButton(page)).toHaveAttribute('aria-describedby', 'sync-line');
    await expect(page.locator('#sync-line')).toHaveAttribute('aria-live', 'polite');

    await cloudButton(page).click();
    await expect(cloudButton(page)).toHaveAttribute('aria-expanded', 'true');

    await cloudButton(page).click();
    await expect(cloudButton(page)).toHaveAttribute('aria-expanded', 'false');
  });

  test('draws the synced mark once a run has completed', async ({ page }) => {
    await installNative(page, { provider: WEBDAV });
    await expect(cloudButton(page)).toHaveAttribute('data-sync-mark', 'none');

    await openSyncPanel(page);
    await synchronizeNow(page).click();

    await expect(cloudButton(page)).toHaveAttribute('data-sync-mark', 'synced');
    await expect(page.locator('#sync-line')).toContainText('Synced with WebDAV');
  });
});

/** Setup controls that live on the Settings sub-page only (FR-26). */
async function expectNoSetupControl(page: Page) {
  const inside = panel(page);
  await expect(inside.locator('section[aria-label="Synchronization settings"]')).toHaveCount(0);
  await expect(inside.getByRole('textbox')).toHaveCount(0);
  await expect(inside.getByRole('combobox')).toHaveCount(0);
  await expect(inside.getByRole('radio')).toHaveCount(0);
  await expect(inside.getByRole('button', { name: /Connect|Reauthorize|Disconnect|Switch provider/ })).toHaveCount(0);
}

const STATES: { name: string; options: MockOptions; run?: boolean; state: string }[] = [
  { name: 'no provider', options: { provider: null }, state: 'disabled' },
  { name: 'a retained inactive provider', options: { provider: { ...WEBDAV, active: false } }, state: 'disabled' },
  { name: 'a connected provider before a run', options: { provider: WEBDAV }, state: 'idle' },
  { name: 'a connected Dropbox before a run', options: { provider: DROPBOX }, state: 'idle' },
  { name: 'a provider whose credential is absent', options: { provider: { ...WEBDAV, credentialPresent: false } }, state: 'needs authorization' },
  { name: 'a run in progress', options: { provider: WEBDAV, gateProvider: true }, run: true, state: 'synchronizing' },
  { name: 'an unreachable provider', options: { provider: WEBDAV, providerFailure: 'offline' }, run: true, state: 'offline' },
  { name: 'a contended journal', options: { provider: WEBDAV, pending: true, providerFailure: 'conflict' }, run: true, state: 'conflict' },
  { name: 'an unclassified provider failure', options: { provider: WEBDAV, providerFailure: 'error' }, run: true, state: 'error' },
];

test.describe('the cloud panel contents', () => {
  for (const { name, options, run, state } of STATES) {
    test('shows the status, Synchronize now, Materialization and the list, and no setup, for ' + name, async ({ page }) => {
      await installNative(page, options);
      await openSyncPanel(page);
      if (run) await synchronizeNow(page).click();

      await expect(statusRegion(page)).toHaveAttribute('data-sync-state', state);
      await expect(synchronizeNow(page)).toBeVisible();
      await expect(panel(page).locator('[data-sync-materialization]')).toBeAttached();
      await expect(reviewTrigger(page)).toBeVisible();
      await expectNoSetupControl(page);
    });
  }
});

test.describe('Synchronize now', () => {
  test('issues exactly one foreground run when no transition is running', async ({ page }) => {
    await installNative(page, { provider: WEBDAV });
    await openSyncPanel(page);

    await synchronizeNow(page).click();

    await expect(statusRegion(page)).toHaveAttribute('data-sync-state', 'idle');
    await expect(page.locator('[data-sync-outcome="journal"]')).toHaveText('Synchronized (journal only)');
    expect(await commandCount(page, 'acquire_sync_session')).toBe(1);
  });

  test('and the review list are disabled while a lifecycle change runs, and enabled once it settles', async ({ page }) => {
    await installNative(page, { provider: DROPBOX, deferReauthorize: true });
    await openSyncSetup(page);
    await page.getByRole('button', { name: 'Reauthorize', exact: true }).click();
    await expect.poll(() => commandCount(page, 'reauthorize_sync_provider')).toBe(1);

    // The Settings page is modal, so no pointer reaches the cloud icon: the click is dispatched to it,
    // which renders the panel behind the page so the gating can be read while the change is held.
    await cloudButton(page).evaluate(element => (element as HTMLElement).click());
    await expect(synchronizeNow(page)).toBeDisabled();
    await expect(page.getByRole('button', { name: 'Synchronized books', exact: true, includeHidden: true })).toBeDisabled();

    await page.evaluate(() => window.__panel.releaseReauthorize());
    await closeSettings(page);
    await expect(panel(page)).toBeVisible();
    await expect(synchronizeNow(page)).toBeEnabled();
    await expect(reviewTrigger(page)).toBeEnabled();
  });
});

test.describe('the Synchronized books list', () => {
  test('stays expanded when the panel is closed and opened again', async ({ page }) => {
    await installNative(page, { provider: WEBDAV });
    await openSyncPanel(page);
    await reviewTrigger(page).click();
    const heading = panel(page).getByRole('heading', { name: 'Synchronized books', exact: true });
    await expect(heading).toBeVisible();

    await cloudButton(page).click();
    await expect(panel(page)).toBeHidden();
    await cloudButton(page).click();

    await expect(heading).toBeVisible();
  });
});

test.describe('the reader', () => {
  test('still offers Synchronize now in its own sync panel and has no gear', async ({ page }) => {
    await installNative(page, { provider: WEBDAV });
    await page.getByRole('button', { name: /Minima Fixture/ }).click();
    // The title that opens the reader's panel is drawn with the reading controls.
    await page.getByRole('button', { name: 'Reading controls', exact: true }).press('Enter');
    const readerTitle = page.getByRole('button', { name: /Show synchronization status/ });
    await expect(readerTitle).toBeVisible();
    await expect(page.getByRole('button', { name: 'Settings', exact: true })).toHaveCount(0);

    await readerTitle.click();

    await expect(page.getByRole('button', { name: 'Synchronize now', exact: true })).toBeVisible();
  });
});
