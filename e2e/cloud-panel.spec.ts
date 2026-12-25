/* SPDX-License-Identifier: MPL-2.0 */
import { test, expect, type Page } from '@playwright/test';
import { zipSync, strToU8 } from 'fflate';
import {
  bookActionsSheet, closeSettings, confirmButton, confirmDialog, openBookActions, openRemovedBooks, openSyncPanel, openSyncSetup,
  removedBookRows, sheetRow, syncDetails, syncNow,
} from './support/sync-ui';
import { BOOK_ACTIONS, LIBRARY, SETTINGS } from './support/names';

/**
 * The sync cloud, which synchronizes, and the details behind the header's sync line (spec FR-24 to
 * FR-28, EC-23): the status, the Materialization lines and the Synchronized books list, never a setup control. The native side is a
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
  /** The catalog lists the library book as downloaded and verified, so the sheet offers the lifecycle rows. */
  catalogBook?: boolean;
  /** The shelf holds no copy: the journal book is a cloud card. */
  cloudOnly?: boolean;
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
    const bookOperation = '00000000-0000-4000-8000-000000000011';
    const journalBook = options.catalogBook || options.cloudOnly;
    let documentText = JSON.stringify({
      version: 1, deviceId: '00000000-0000-4000-8000-000000000001',
      observed: journalBook ? { [book.id + '/book']: bookOperation } : {},
      journal: {
        version: 1,
        operations: journalBook
          ? [{ id: bookOperation, kind: 'book', bookId: book.id, parents: [], value: { title: book.title, author: book.author, filename: book.filename } }]
          : [],
      },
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
    let removedBook = false;
    let evictedBook = false;
    const bytes = () => Uint8Array.from(atob(fixtureBase64), char => char.charCodeAt(0)).buffer;
    const scope = { configurationId: 'configuration-1', kind: provider?.kind ?? 'webdav', destination: provider?.destination ?? destination };
    const invoke = async (command: string, args: any = {}): Promise<unknown> => {
      mock.commands.push(command);
      switch (command) {
        case 'list_reading_marks': return { items: [] };
        case 'list_library': return options.cloudOnly || removedBook || evictedBook ? [] : [book];
        case 'backfill_catalog_metadata': return { updated: 0, remaining: 0, failed: 0 };
        case 'supports_obsidian_file_export': return false;
        case 'list_materialization_catalog':
          return {
            revision, pendingCapture: false,
            items: options.catalogBook || options.cloudOnly
              ? [{
                  metadata: { id: book.id, title: book.title, author: book.author, filename: book.filename },
                  content: options.cloudOnly || evictedBook ? { kind: 'absent', generation: 2 } : { kind: 'present', generation: 1, byteLength: 10 },
                  removed: removedBook,
                  recoverability: { kind: 'verified', evidenceId: '00000000-0000-4000-8000-0000000000ee' },
                }]
              : [],
          };
        case 'remove_sync_publication': {
          // Native removal appends one tombstone over the book's live heads, as the journal repository reads it back.
          const held = JSON.parse(documentText);
          held.journal.operations.push({ id: '00000000-0000-4000-8000-000000000012', kind: 'book', bookId: book.id, parents: [bookOperation], value: null });
          held.observed[book.id + '/book'] = '00000000-0000-4000-8000-000000000012';
          documentText = JSON.stringify(held);
          removedBook = true;
          revision += 1;
          return { kind: 'applied', revision };
        }
        case 'evict_sync_content':
          evictedBook = true;
          revision += 1;
          return { kind: 'applied', revision };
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
  // A cloud card is drawn only once the catalog has been read, which the tests below trigger themselves.
  if (!options.cloudOnly) await expect(page.getByRole('button', { name: /Minima Fixture/ })).toBeVisible();
}

/** Every native command that reaches the provider, or could delete or move a remote object. */
const PROVIDER_COMMANDS = ['sync_provider_request', 'sync_provider_binary', 'upload_cover_object', 'download_remote_object', 'download_cover_object'];

const detailsButton = (page: Page) => syncDetails(page);
const panel = (page: Page) => page.locator('div.sync-panel');
const statusRegion = (page: Page) => panel(page).locator('section[aria-label="Synchronization status"] [role="status"]');
const reviewTrigger = (page: Page) => panel(page).getByRole('button', { name: 'Synchronized books', exact: true });
const commandCount = (page: Page, command: string) =>
  page.evaluate(name => window.__panel.commands.filter(item => item === name).length, command);

test.describe('the cloud icon', () => {
  test('a tap synchronizes at once, opens nothing and draws the synced mark', async ({ page }) => {
    await installNative(page, { provider: WEBDAV });
    await expect(syncNow(page)).toHaveAttribute('data-sync-mark', 'none');
    await expect(syncNow(page)).toHaveAttribute('aria-describedby', 'sync-line');
    await expect(syncNow(page)).toBeEnabled();

    await syncNow(page).click();

    await expect(syncNow(page)).toHaveAttribute('data-sync-mark', 'synced');
    await expect(page.locator('#sync-line')).toContainText('Synced with WebDAV');
    await expect(panel(page)).toBeHidden();
    expect(await commandCount(page, 'acquire_sync_session')).toBe(1);
  });

  test('a failed run says so on the line and still opens nothing', async ({ page }) => {
    await installNative(page, { provider: WEBDAV, providerFailure: 'offline' });
    await expect(syncNow(page)).toBeEnabled();
    await syncNow(page).click();

    await expect(page.locator('#sync-line')).toHaveText('Provider unreachable');
    await expect(syncNow(page)).toHaveAttribute('data-sync-mark', 'attention');
    await expect(panel(page)).toBeHidden();
  });

  test('explains itself when sync is off: it starts nothing and shows the reason', async ({ page }) => {
    await installNative(page, { provider: null });
    await expect(page.locator('#sync-line')).toHaveText('Sync off');
    await expect(syncNow(page)).toBeDisabled();

    // Still focusable and operable, so the reader learns why instead of meeting a dead control.
    await syncNow(page).press('Enter');

    await expect(statusRegion(page)).toHaveAttribute('data-sync-state', 'disabled');
    await expect(statusRegion(page)).toContainText('No provider is set up yet');
    expect(await commandCount(page, 'acquire_sync_session')).toBe(0);
  });
});

test.describe('the sync line', () => {
  test('is a polite live region whose button toggles the details and takes the focus back', async ({ page }) => {
    await installNative(page, { provider: WEBDAV });
    await expect(page.locator('#sync-line')).toHaveAttribute('aria-live', 'polite');
    await expect(detailsButton(page)).toHaveAccessibleName('Not synced yet. Show synchronization status');
    await expect(detailsButton(page)).toHaveAttribute('aria-expanded', 'false');

    await detailsButton(page).click();
    await expect(detailsButton(page)).toHaveAttribute('aria-expanded', 'true');
    await expect(panel(page)).toBeVisible();

    await page.keyboard.press('Escape');
    await expect(panel(page)).toBeHidden();
    await expect(detailsButton(page)).toHaveAttribute('aria-expanded', 'false');
    await expect(detailsButton(page)).toBeFocused();
    expect(await commandCount(page, 'acquire_sync_session')).toBe(0);
  });

  test('is a full touch target that does not overlap the header icons', async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await installNative(page, { provider: WEBDAV });
    const line = (await detailsButton(page).boundingBox())!;
    const cloud = (await syncNow(page).boundingBox())!;
    expect(line.height).toBeGreaterThanOrEqual(48);
    expect(line.y).toBeGreaterThanOrEqual(cloud.y + cloud.height - 0.5);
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

test.describe('the sync details', () => {
  for (const [name, viewport] of [['phone', { width: 390, height: 844 }], ['desktop', { width: 1280, height: 800 }], ['short', { width: 844, height: 390 }]] as const) {
    test('float over the library without moving it, inside the window: ' + name, async ({ page }) => {
      await page.setViewportSize(viewport);
      await installNative(page, { provider: WEBDAV });
      const below = page.locator('.library > :is(.empty, .shelf-header)');
      const before = (await below.boundingBox())!;
      await openSyncPanel(page);
      expect((await below.boundingBox())!).toEqual(before);
      const card = (await panel(page).boundingBox())!;
      expect(card.y).toBeLessThan(before.y + before.height);
      expect(card.x).toBeGreaterThanOrEqual(0);
      expect(card.x + card.width).toBeLessThanOrEqual(viewport.width);
      expect(card.y + card.height).toBeLessThanOrEqual(viewport.height);
    });
  }

  test('close on a press outside, which gives the focus back and does nothing else', async ({ page }) => {
    await installNative(page, { provider: WEBDAV });
    await openSyncPanel(page);
    const size = page.viewportSize()!;
    await page.mouse.click(size.width - 20, size.height - 20);
    await expect(panel(page)).toBeHidden();
    await expect(detailsButton(page)).toBeFocused();
    await expect(page.locator('.library')).toBeVisible();
  });

  test('close when Tab moves on to the shelf, so the focus is never hidden under them', async ({ page }) => {
    await installNative(page, { provider: WEBDAV });
    await openSyncPanel(page);
    await reviewTrigger(page).focus();
    // WebKit reaches buttons with Option+Tab only, so the focus is moved and the key reported.
    await page.locator('.view-button').evaluate(button => {
      button.focus();
      button.dispatchEvent(new KeyboardEvent('keyup', { key: 'Tab', bubbles: true }));
    });
    await expect(panel(page)).toBeHidden();
    await expect(page.locator('.view-button')).toBeFocused();
  });

  test('leave the cloud in the header live while open', async ({ page }) => {
    await installNative(page, { provider: WEBDAV });
    await openSyncPanel(page);
    await syncNow(page).click();
    await expect(panel(page)).toBeVisible();
    await expect.poll(() => commandCount(page, 'acquire_sync_session')).toBe(1);
  });

  for (const { name, options, run, state } of STATES) {
    test('shows the status, Materialization and the list, no second sync action, and no setup, for ' + name, async ({ page }) => {
      await installNative(page, options);
      await openSyncPanel(page);
      if (run) await syncNow(page).click();

      await expect(statusRegion(page)).toHaveAttribute('data-sync-state', state);
      await expect(panel(page).getByRole('button', { name: 'Synchronize now' })).toHaveCount(0);
      await expect(panel(page).locator('[data-sync-materialization]')).toBeAttached();
      await expect(reviewTrigger(page)).toBeVisible();
      await expectNoSetupControl(page);
    });
  }
});

/** The six audit strings that must not appear anywhere in the app (FR-33). */
const AUDIT_STRINGS = ['Confirm eviction', 'Confirm removal', 'Adopt selected position', 'Deletion record', 'Remote journal conflict; review required', 'Confirm resolution'];

/** A run that meets a contended journal: the state the library header reports as two versions needing a choice. */
async function conflicted(page: Page, appearance?: 'paper' | 'night' | 'eink') {
  if (appearance) {
    await page.addInitScript(name => localStorage.setItem('minima.appearance.v1', JSON.stringify({ appearance: name, followSystem: false })), appearance);
  }
  await installNative(page, { provider: WEBDAV, pending: true, providerFailure: 'conflict' });
  await openSyncPanel(page);
  await syncNow(page).click();
  await expect(statusRegion(page)).toHaveAttribute('data-sync-state', 'conflict');
}

test.describe('the conflict hint (FR-31)', () => {
  test('the header line says in plain words that two versions need a choice and where to make it', async ({ page }) => {
    await conflicted(page);
    await expect(page.locator('#sync-line')).toHaveText(LIBRARY.conflictMessage);
    await expect(page.locator('#sync-line')).toContainText('Synchronized books');
  });

  test('the sync icon keeps the attention shape, which is a mark and not a colour', async ({ page }) => {
    await conflicted(page);
    await expect(syncNow(page)).toHaveAttribute('data-sync-mark', 'attention');
  });

  test('the line is one button named by its sentence, with nothing nested in it', async ({ page }) => {
    await conflicted(page);
    await expect(page.locator('#sync-line').locator('button, a, input, [role=button]')).toHaveCount(1);
    await expect(detailsButton(page)).toHaveAccessibleName(LIBRARY.conflictMessage + ' Show synchronization status');
  });

  test('none of the six audit strings is on the page in the conflict state', async ({ page }) => {
    await conflicted(page);
    await reviewTrigger(page).click();
    for (const text of AUDIT_STRINGS) await expect(page.locator('body')).not.toContainText(text);
  });

  test('the line opens the details where Synchronized books can be reached', async ({ page }) => {
    await conflicted(page);
    await detailsButton(page).click();
    await expect(panel(page)).toBeHidden();
    await detailsButton(page).click();
    await expect(panel(page)).toBeVisible();
    await expect(reviewTrigger(page)).toBeEnabled();
    await reviewTrigger(page).click();
    await expect(panel(page).getByRole('heading', { name: 'Synchronized books', exact: true })).toBeVisible();
  });

  for (const appearance of ['paper', 'night', 'eink'] as const) {
    test('the conflict line and its mark stay whole at 200% text on a 390 px screen in ' + appearance, async ({ page }) => {
      await page.setViewportSize({ width: 390, height: 844 });
      await conflicted(page, appearance);
      await page.evaluate(() => { document.documentElement.style.fontSize = '32px'; });
      const line = page.locator('#sync-line');
      await expect(line).toHaveText(LIBRARY.conflictMessage);
      const layout = await line.evaluate(el => {
        const box = el.getBoundingClientRect();
        return { inside: box.left >= -0.5 && box.right <= window.innerWidth + 0.5, clipped: el.scrollWidth > el.clientWidth + 1, pageOverflow: document.documentElement.scrollWidth > window.innerWidth };
      });
      expect(layout).toEqual({ inside: true, clipped: false, pageOverflow: false });
      await expect(syncNow(page)).toHaveAttribute('data-sync-mark', 'attention');
    });
  }

  test('the conflict mark runs no animation under reduced motion', async ({ page }) => {
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await conflicted(page, 'eink');
    expect(await page.locator('header').evaluate(el => el.getAnimations({ subtree: true }).length)).toBe(0);
  });
});

test.describe('Synchronize now', () => {
  test('issues exactly one foreground run when no transition is running', async ({ page }) => {
    await installNative(page, { provider: WEBDAV });
    await openSyncPanel(page);

    await syncNow(page).click();

    await expect(statusRegion(page)).toHaveAttribute('data-sync-state', 'idle');
    await expect(page.locator('[data-sync-outcome="journal"]')).toHaveText('Synchronized (journal only)');
    expect(await commandCount(page, 'acquire_sync_session')).toBe(1);
  });

  test('and the review list are disabled while a lifecycle change runs, and enabled once it settles', async ({ page }) => {
    await installNative(page, { provider: DROPBOX, deferReauthorize: true });
    await openSyncSetup(page);
    await page.getByRole('button', { name: 'Reauthorize', exact: true }).click();
    await expect.poll(() => commandCount(page, 'reauthorize_sync_provider')).toBe(1);

    // The Settings page is modal, so no pointer reaches the sync line: the click is dispatched to it,
    // which renders the panel behind the page so the gating can be read while the change is held.
    await detailsButton(page).evaluate(element => (element as HTMLElement).click());
    await expect(syncNow(page)).toBeDisabled();
    await expect(page.getByRole('button', { name: 'Synchronized books', exact: true, includeHidden: true })).toBeDisabled();

    await page.evaluate(() => window.__panel.releaseReauthorize());
    await closeSettings(page);
    await expect(panel(page)).toBeVisible();
    await expect(syncNow(page)).toBeEnabled();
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

    await detailsButton(page).click();
    await expect(panel(page)).toBeHidden();
    await detailsButton(page).click();

    await expect(heading).toBeVisible();
  });
});

test.describe('Settings opened beside the cloud panel (NFR-01)', () => {
  test('the Removed books level opens empty, and Settings only reads its own values', async ({ page }) => {
    await installNative(page, { provider: WEBDAV });
    // Wait until the startup reads have finished, so the commands counted below are the ones the page opening causes.
    for (let stable = 0, last = -1; stable < 3;) {
      const length = await page.evaluate(() => window.__panel.commands.length);
      stable = length === last ? stable + 1 : 0;
      last = length;
      await page.evaluate(() => new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
    }
    const before = await page.evaluate(() => window.__panel.commands.length);
    // The Obsidian section reads its settings and the vault when the page shows it, also after a sub-level closes.
    const reads = ['settings_load', 'read_vault'];

    await openRemovedBooks(page);
    await expect(page.getByText(SETTINGS.removedBooksEmpty, { exact: true })).toBeVisible();
    await closeSettings(page);

    const added = await page.evaluate(from => window.__panel.commands.slice(from), before);
    expect(added.filter(command => !reads.includes(command))).toEqual([]);
  });
});

/** Opens the library book and shows the reading controls, where the top bar with the cloud is. */
async function openReader(page: Page, options: MockOptions) {
  await installNative(page, options);
  await page.getByRole('button', { name: /Minima Fixture/ }).click();
  await page.getByRole('button', { name: 'Reading controls', exact: true }).press('Enter');
  await expect(syncNow(page)).toBeVisible();
}
const readerDetails = (page: Page) => page.getByRole('complementary', { name: 'Synchronization', exact: true });

test.describe('the reader', () => {
  test('a tap on the title shows the sync details, without a gear or a second sync action', async ({ page }) => {
    await installNative(page, { provider: WEBDAV });
    await page.getByRole('button', { name: /Minima Fixture/ }).click();
    // The title that opens the reader's panel is drawn with the reading controls.
    await page.getByRole('button', { name: 'Reading controls', exact: true }).press('Enter');
    const readerTitle = syncDetails(page);
    await expect(readerTitle).toBeVisible();
    await expect(page.getByRole('button', { name: 'Settings', exact: true })).toHaveCount(0);

    await readerTitle.click();

    await expect(readerDetails(page)).toBeVisible();
    await expect(syncNow(page)).toHaveCount(1);
  });

  test('the cloud in the top bar synchronizes at once and opens nothing over the page', async ({ page }) => {
    await openReader(page, { provider: WEBDAV, gateProvider: true });
    await expect(syncNow(page)).toHaveAttribute('data-sync-mark', 'none');

    await syncNow(page).click();

    await expect(syncNow(page)).toHaveAttribute('data-sync-mark', 'syncing');
    await expect(page.locator('#reader-sync')).toHaveText('Syncing…');
    await expect(readerDetails(page)).toHaveCount(0);
    // A second tap while the run goes on starts nothing.
    await syncNow(page).click();
    await page.evaluate(() => window.__panel.releaseProvider());
    await expect(syncNow(page)).toHaveAttribute('data-sync-mark', 'synced');
    await expect(page.locator('#reader-sync')).toHaveText('Synced');
    expect(await commandCount(page, 'acquire_sync_session')).toBe(1);
    // The book is still open and the controls are where they were.
    await expect(page.getByRole('navigation', { name: 'Reading controls' })).toBeVisible();
  });

  test('the cloud explains itself when sync is off: it starts nothing and shows the reason', async ({ page }) => {
    await openReader(page, { provider: null });
    await expect(syncNow(page)).toBeDisabled();

    await syncNow(page).press('Enter');

    await expect(readerDetails(page).locator('[data-sync-state="disabled"]')).toBeVisible();
    expect(await commandCount(page, 'acquire_sync_session')).toBe(0);
  });

  for (const appearance of ['paper', 'night', 'eink'] as const) {
    test('the top bar keeps the title centred and the cloud a full target at 200% text in ' + appearance, async ({ page }) => {
      await page.setViewportSize({ width: 390, height: 844 });
      await page.addInitScript(name => localStorage.setItem('minima.appearance.v1', JSON.stringify({ appearance: name, followSystem: false })), appearance);
      await openReader(page, { provider: WEBDAV });
      await page.evaluate(() => { document.documentElement.style.fontSize = '32px'; });
      const cloud = (await syncNow(page).boundingBox())!;
      const title = (await syncDetails(page).boundingBox())!;
      expect(cloud.width).toBeGreaterThanOrEqual(48);
      expect(cloud.height).toBeGreaterThanOrEqual(48);
      expect(cloud.x + cloud.width).toBeLessThanOrEqual(390);
      expect(title.x + title.width).toBeLessThanOrEqual(cloud.x + 0.5);
      expect(Math.abs(title.x + title.width / 2 - 195)).toBeLessThanOrEqual(1);
    });
  }
});

test.describe('the book-actions sheet beside the cloud panel (FR-18 to FR-22)', () => {
  const card = (page: Page) => page.getByRole('button', { name: /Minima Fixture/ });
  const providerCalls = (page: Page) => page.evaluate(
    names => window.__panel.commands.filter(command => names.includes(command) || /delete/i.test(command)),
    PROVIDER_COMMANDS,
  );
  /** Opens the synchronized-books list so the catalog the sheet reads its rows from is loaded, then closes the panel. */
  async function loadCatalog(page: Page) {
    await openSyncPanel(page);
    await reviewTrigger(page).click();
    await expect(panel(page).getByRole('heading', { name: 'Synchronized books', exact: true })).toBeVisible();
    await detailsButton(page).click();
  }

  test('a downloaded book evicts at once, with no dialog, and its card then says Not on this device', async ({ page }) => {
    await installNative(page, { provider: WEBDAV, catalogBook: true });
    await loadCatalog(page);
    const before = await providerCalls(page);
    await openBookActions(page, card(page));
    await expect(bookActionsSheet(page).locator('.sheet-subtitle')).toHaveText('Test Author · On this device');

    await sheetRow(page, BOOK_ACTIONS.evict).click();

    await expect(confirmDialog(page)).toHaveCount(0);
    await expect(bookActionsSheet(page)).toHaveCount(0);
    expect(await commandCount(page, 'evict_sync_content')).toBe(1);
    expect(await providerCalls(page)).toEqual(before);
  });

  test('a cloud card opens a sheet that says Not on this device and offers only Mark as finished and Remove from library', async ({ page }) => {
    await installNative(page, { provider: WEBDAV, cloudOnly: true });
    await loadCatalog(page);
    await expect(card(page)).toBeVisible();
    await openBookActions(page, card(page));

    await expect(bookActionsSheet(page).locator('.sheet-subtitle')).toHaveText('Test Author · Not on this device');
    await expect(bookActionsSheet(page).locator('.sheet-row')).toHaveText([BOOK_ACTIONS.finish, BOOK_ACTIONS.remove]);
    expect(await commandCount(page, 'acquire_book_lease')).toBe(0);
  });

  test('removing a cloud card is a journal-only removal: no provider call, no remote delete, listed in Removed books for Restore', async ({ page }) => {
    await installNative(page, { provider: WEBDAV, cloudOnly: true });
    await loadCatalog(page);
    const before = await providerCalls(page);
    await openBookActions(page, card(page));
    await sheetRow(page, BOOK_ACTIONS.remove).click();
    await expect(confirmDialog(page)).toHaveAccessibleName('Remove “Minima Fixture” from the library on all devices?');
    await confirmButton(page, BOOK_ACTIONS.removeConfirm).click();

    await expect(confirmDialog(page)).toHaveCount(0);
    await expect(card(page)).toHaveCount(0);
    expect(await commandCount(page, 'remove_sync_publication')).toBe(1);
    expect(await providerCalls(page)).toEqual(before);

    await openRemovedBooks(page);
    const listed = removedBookRows(page).filter({ hasText: 'Minima Fixture' });
    await expect(listed).toHaveCount(1);
    await expect(listed.getByRole('button', { name: SETTINGS.restore, exact: true })).toBeVisible();
  });
});
