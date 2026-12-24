/* SPDX-License-Identifier: MPL-2.0 */
import { test, expect, type Page } from '@playwright/test';
import { closeSettings, openRemovedBooks, openSettings, openSyncPanel, settingsPage, syncPanel } from './support/sync-ui';
import { PLACEHOLDER_SECTIONS, REMOVED_BOOKS_ROW, SETTINGS } from './support/names';
import { createHash } from 'node:crypto';
import { zipSync, strToU8 } from 'fflate';

const FIXTURE = Buffer.from(
  zipSync({
    mimetype: [strToU8('application/epub+zip'), { level: 0 }],
    'META-INF/container.xml': strToU8(
      '<container xmlns="urn:oasis:names:tc:opendocument:xmlns:container" version="1.0"><rootfiles><rootfile full-path="book.opf" media-type="application/oebps-package+xml"/></rootfiles></container>',
    ),
    'book.opf': strToU8(
      '<package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="id"><metadata xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:identifier id="id">urn:uuid:minima-native-storage</dc:identifier><dc:title>Native Book</dc:title><dc:language>en</dc:language><meta property="dcterms:modified">2026-01-01T00:00:00Z</meta></metadata><manifest><item id="nav" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav"/><item id="one" href="one.xhtml" media-type="application/xhtml+xml"/></manifest><spine><itemref idref="one"/></spine></package>',
    ),
    'nav.xhtml': strToU8(
      '<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops"><head><title>Contents</title></head><body><nav epub:type="toc"><ol><li><a href="one.xhtml">Chapter 1</a></li></ol></nav></body></html>',
    ),
    'one.xhtml': strToU8(
      '<html xmlns="http://www.w3.org/1999/xhtml"><head><title>One</title></head><body><h1>Chapter 1</h1><p>Only the native store holds this.</p></body></html>',
    ),
  }),
);

const NATIVE = {
  id: createHash('sha256').update(FIXTURE).digest('hex'),
  title: 'Native Book',
  author: 'Native Author',
  filename: 'native.epub',
};
const JOURNAL_ONLY = {
  id: 'b'.repeat(64),
  title: 'Journal Book',
  author: 'Journal Author',
  filename: 'journal.epub',
};

/** Scripted answers of `backfill_catalog_metadata`, one per call; once drained it reports nothing to do. */
type BackfillScript = ('fail' | { updated: number; remaining: number; failed: number })[];

/**
 * One native book, a merged journal that also knows a second book, and a spy on
 * `indexedDB.open`. Every command outside this list throws.
 */
async function installNativeMock(page: Page, backfill: BackfillScript = []): Promise<void> {
  await page.addInitScript(
    ({ native, journalOnly, fixtureBase64, backfill: script }) => {
      const backfills = [...script];
      const commands: string[] = [];
      const opened: string[] = [];
      const open = indexedDB.open.bind(indexedDB);
      indexedDB.open = (name: string, version?: number) => {
        opened.push(name);
        return open(name, version);
      };
      const operations = [native, journalOnly].map(({ id, title, author, filename }, index) => ({
        kind: 'book',
        id: `00000000-0000-4000-8000-00000000000${index + 1}`,
        bookId: id,
        parents: [],
        value: { title, author, filename },
      }));
      const document = JSON.stringify({
        version: 1,
        deviceId: '00000000-0000-4000-8000-000000000010',
        observed: { [`${native.id}/book`]: operations[0].id },
        journal: { version: 1, operations },
      });
      const bytes = () => Uint8Array.from(atob(fixtureBase64), char => char.charCodeAt(0)).buffer;

      Object.assign(window, {
        isTauri: true,
        __nativeCommands: commands,
        __idbOpens: opened,
        __TAURI_INTERNALS__: {
          transformCallback: () => 0,
          invoke: async (command: string, args: Record<string, unknown> = {}) => {
            commands.push(command);
            switch (command) {
              case 'list_reading_marks': return { items: [] };
              case 'list_library':
                return [native];
              case 'supports_obsidian_file_export':
                return false;
              case 'read_sync_settings':
                return { secureStorage: 'available', provider: null };
              case 'read_sync_snapshot':
                return { revision: 1, document, pending: null };
              case 'list_materialization_catalog':
                return {
                  revision: 1,
                  pendingCapture: false,
                  items: [{
                    metadata: native,
                    content: { kind: 'present', generation: 1, byteLength: bytes().byteLength },
                    removed: false,
                    recoverability: { kind: 'missing' },
                  }],
                };
              case 'acquire_book_lease':
                return { kind: 'acquired', leaseId: '00000000-0000-4000-8000-0000000000ee' };
              case 'release_book_lease':
                return { released: true };
              case 'read_reading_state_v2':
                return null;
              case 'read_publication_v2':
                return bytes();
              case 'write_leased_reading_state':
                return { saved: true };
              case 'backfill_catalog_metadata': {
                const next = backfills.shift();
                if (next === 'fail') throw { code: 'storage-error', message: 'native detail that must not be shown' };
                return next ?? { updated: 0, remaining: 0, failed: 0 };
              }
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
    { native: NATIVE, journalOnly: JOURNAL_ONLY, fixtureBase64: FIXTURE.toString('base64'), backfill },
  );
}

const recorded = (page: Page) =>
  page.evaluate(() => {
    const spy = window as unknown as { __nativeCommands: string[]; __idbOpens: string[] };
    return { commands: spy.__nativeCommands, opened: spy.__idbOpens };
  });

test('native run never opens IndexedDB', async ({ page }) => {
  await installNativeMock(page);
  await page.goto('/');

  await page.getByRole('button', { name: /Native Book/ }).click();
  const reader = page.getByRole('region', { name: 'Reader' });
  await expect(reader).toBeVisible();
  await expect.poll(async () => (await recorded(page)).commands).toContain('write_leased_reading_state');
  await page.getByRole('button', { name: 'Reading controls', exact: true }).press('Enter');
  await page.getByRole('button', { name: 'Library', exact: true }).click();
  await expect.poll(async () => (await recorded(page)).commands).toContain('release_book_lease');

  const catalogReads = async () =>
    (await recorded(page)).commands.filter(command => command === 'list_materialization_catalog').length;
  const readsBefore = await catalogReads();
  await openSyncPanel(page);
  await page.getByRole('button', { name: 'Synchronized books', exact: true }).click();
  const journalRow = page.locator('[data-catalog-row]').filter({ hasText: JOURNAL_ONLY.title });
  await expect(journalRow).toContainText('Not downloaded');
  await expect(page.getByText('Possible legacy copy')).toHaveCount(0);
  // One catalog load composes the native availability once.
  expect((await catalogReads()) - readsBefore).toBe(1);

  const { commands, opened } = await recorded(page);
  expect(opened).toEqual([]);
  expect(commands).not.toContain('migrate_reading_state');
  expect(commands).not.toContain('import_publication');
});

test('native run drains the catalog metadata backfill after the shelf shows and lists the library again', async ({ page }) => {
  await installNativeMock(page, [
    { updated: 1, remaining: 1, failed: 0 },
    { updated: 0, remaining: 0, failed: 1 },
  ]);
  await page.goto('/');

  await expect(page.getByRole('button', { name: /Native Book/ })).toBeVisible();
  const backfills = async () =>
    (await recorded(page)).commands.filter(command => command === 'backfill_catalog_metadata').length;
  await expect.poll(backfills).toBe(2);
  // A fill that updated books lists the shelf again; it does not read the materialization catalog again.
  const lists = async () =>
    (await recorded(page)).commands.filter(command => command === 'list_library').length;
  await expect.poll(lists).toBe(2);
  const catalogReads = async () =>
    (await recorded(page)).commands.filter(command => command === 'list_materialization_catalog').length;
  await expect.poll(catalogReads).toBe(1);
  const { commands } = await recorded(page);
  expect(commands.filter(command => command === 'list_materialization_catalog')).toHaveLength(1);
  expect(commands.indexOf('backfill_catalog_metadata')).toBeGreaterThan(commands.indexOf('list_library'));
  expect(commands.lastIndexOf('list_library')).toBeGreaterThan(commands.lastIndexOf('backfill_catalog_metadata'));
  await expect(page.getByRole('alert')).toHaveCount(0);
});

test('a failed catalog metadata backfill reaches the notice and leaves the shelf usable', async ({ page }) => {
  await installNativeMock(page, ['fail']);
  await page.goto('/');

  await expect(page.getByRole('button', { name: /Native Book/ })).toBeVisible();
  const notice = page.getByRole('alert');
  await expect(notice).toContainText('Book details could not be read; the library still works.');
  await expect(notice).not.toContainText('settings store');
  await expect(notice).not.toContainText('native detail');
  await expect(page.getByRole('button', { name: /Native Book/ })).toBeEnabled();
});

test('browser preview shows the gear and the preview sentence, and invokes no native command', async ({ page }) => {
  // A spy on the native bridge without the Tauri flag: the app stays in the preview, so any call it made would be recorded.
  await page.addInitScript(() => {
    const commands: string[] = [];
    Object.assign(window, {
      __previewInvokes: commands,
      __TAURI_INTERNALS__: {
        transformCallback: () => 0,
        invoke: async (command: string) => { commands.push(command); return null; },
      },
    });
  });
  await page.goto('/');
  const invokes = () => page.evaluate(() => (window as unknown as { __previewInvokes: string[] }).__previewInvokes);

  await openSettings(page);
  await expect(settingsPage(page)).toContainText('Synchronization is available in the minima app, not in this preview.');
  await expect(settingsPage(page).getByRole('button', { name: 'Disconnect' })).toHaveCount(0);
  // The preview draws no provider row; the Removed books row needs no provider and is the one row left.
  await expect(settingsPage(page).locator('button.settings-row')).toHaveCount(1);
  await expect(settingsPage(page).getByRole('button', { name: REMOVED_BOOKS_ROW })).toBeVisible();
  await expect(settingsPage(page).getByRole('heading', { level: 3, name: SETTINGS.placeholderObsidian })).toBeVisible();
  await expect(settingsPage(page).getByText(SETTINGS.placeholderNote, { exact: true })).toHaveCount(PLACEHOLDER_SECTIONS.length);
  await expect(syncPanel(page)).toHaveCount(0);
  await openRemovedBooks(page);
  await expect(settingsPage(page).getByText(SETTINGS.removedBooksEmpty, { exact: true })).toBeVisible();
  await closeSettings(page);

  await openSyncPanel(page);
  await expect(page.locator('div.sync-panel').locator('[data-sync-state="disabled"]')).toBeVisible();
  await expect(page.locator('div.sync-panel').getByRole('textbox')).toHaveCount(0);
  await expect(page.locator('div.sync-panel').getByRole('button', { name: /Connect|Reauthorize|Disconnect/ })).toHaveCount(0);
  expect(await invokes()).toEqual([]);
});
