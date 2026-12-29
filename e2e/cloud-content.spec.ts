/* SPDX-License-Identifier: MPL-2.0 */
import { createHash } from 'node:crypto';
import { test, expect, type Page } from '@playwright/test';
import { strToU8, zipSync } from 'fflate';
import { SETTINGS } from './support/names';
import { closeSettings, cloudRow, confirmButton, confirmDialog, levelHeading, openSyncMenu, openSyncPanel, syncDetails, syncNow, syncPanelAction } from './support/sync-ui';

/**
 * Settings → Synchronization → Books in the cloud (bible §6.8, LIB-018, LIB-019) over a fake native layer
 * with a WebDAV folder of its own: the list by title, the permanent deletion, the restart and the
 * choice a device gets when another one started the cloud over. It proves the frontend only.
 */

const DESTINATION = 'https://dav.example.test/books';
const uuid = (serial: number) => '00000000-0000-4000-8000-' + String(serial).padStart(12, '0');
const EPUB = Buffer.from(zipSync({
  mimetype: [strToU8('application/epub+zip'), { level: 0 }],
  'META-INF/container.xml': strToU8('<container xmlns="urn:oasis:names:tc:opendocument:xmlns:container" version="1.0"><rootfiles><rootfile full-path="book.opf" media-type="application/oebps-package+xml"/></rootfiles></container>'),
  'book.opf': strToU8('<package><title>Emma</title></package>'),
}));
const EMMA = createHash('sha256').update(EPUB).digest('hex'), DUNE = 'b'.repeat(64), GONE = 'c'.repeat(64), OLD = 'd'.repeat(64);

const value = (title: string) => ({
  title, author: 'Author of ' + title, filename: title + '.epub', subtitle: null, titleSort: title, authors: [{ name: 'Author of ' + title, sort: title }],
  published: null, series: null, seriesIndex: null, publisher: null, language: 'en', isbn10: null, isbn13: null, subjects: [], pages: null,
});
const book = (serial: number, bookId: string, title: string | null, parents: string[] = []) =>
  ({ kind: 'book', id: uuid(serial), bookId, parents, value: title === null ? null : value(title) });
const OPERATIONS = [
  book(1, EMMA, 'Emma'), book(2, DUNE, 'Dune'),
  book(3, GONE, 'Gone'), book(4, GONE, null, [uuid(3)]), book(5, OLD, 'Old'), book(6, OLD, null, [uuid(5)]),
];

interface Mock { document: string; revision: number; folder: { content: string; etag: number }; deleted: string[]; replaced: any[]; failDelete: boolean }
declare global { interface Window { __cloud: Mock } }

/** `remote` is what the folder holds when it is not this device's own history. */
async function install(page: Page, remote: object = { version: 2, operations: OPERATIONS }) {
  await page.addInitScript(({ encoded, emma, operations, observed, destination, remote }) => {
    const metadata = { id: emma, title: 'Emma', author: 'Author of Emma', filename: 'Emma.epub' };
    const mock: Mock = window.__cloud = {
      document: JSON.stringify({ version: 1, deviceId: '00000000-0000-4000-8000-000000000099', observed: { [emma + '/book']: observed }, journal: { version: 2, operations } }),
      revision: 1, folder: { content: JSON.stringify(remote), etag: 1 }, deleted: [], replaced: [], failDelete: false,
    };
    let watermark = 0;
    let held = true;
    const scope = { configurationId: 'configuration-1', kind: 'webdav', destination };
    const settings = () => ({
      secureStorage: 'available', admissionWatermark: String(watermark), lastSuccess: null,
      provider: { kind: 'webdav', destination, verification: 'verified', active: true, appKey: null, webdavAuthMode: 'basic', credentialPresent: true },
      consent: { destination, disclosureVersion: 4, categories: ['library-metadata', 'highlights-and-notes', 'per-device-progress', 'referenced-epub-files', 'book-covers'] },
    });
    const invoke = async (command: string, args: any = {}): Promise<unknown> => {
      switch (command) {
        case 'list_library': return held ? [{ ...metadata, titleSort: 'Emma', authors: null, published: null, series: null, seriesIndex: null, language: 'en' }] : [];
        case 'list_reading_marks': return { items: [] };
        case 'read_reading_state_v2': return null;
        case 'read_publication': case 'read_publication_v2': return Uint8Array.from(atob(encoded), character => character.charCodeAt(0)).buffer;
        case 'read_sync_snapshot': return { revision: mock.revision, document: mock.document, pending: null };
        case 'commit_sync_snapshot':
          if (args.revision !== mock.revision) return false;
          mock.document = args.document; mock.revision += 1;
          return true;
        case 'replace_sync_library':
          mock.replaced.push({ keep: args.input.keep, source: args.input.source });
          mock.document = args.input.document; mock.revision += 1;
          held = args.input.keep.includes(emma);
          return { outcome: 'applied', revision: mock.revision };
        case 'delete_cloud_book':
          if (mock.failDelete) throw { code: 'offline', message: 'SENTINEL' };
          mock.deleted.push(args.bookId);
          return { status: 'deleted' };
        case 'list_materialization_catalog': return { revision: mock.revision, pendingCapture: false, items: held ? [{
          metadata, content: { kind: 'present', generation: 1, byteLength: 1024 }, removed: false, recoverability: { kind: 'missing' },
        }] : [] };
        case 'read_sync_settings': return settings();
        case 'acquire_sync_session':
          watermark = Number(args.input.requestId);
          return { requestId: args.input.requestId, runId: 'run-1', provider: { kind: 'webdav', session: 1, destination }, scope, lastSuccess: null };
        case 'cancel_sync_run': return { cancelRequested: true };
        case 'finish_sync_run': return args.input.terminal === 'reconciled'
          ? { terminal: 'reconciled', lastSuccess: { scope, completedAt: '2026-01-02T03:04:05Z' } } : { terminal: args.input.terminal };
        case 'sync_provider_request': {
          const { method, url, headers, body } = args.request;
          if (!url.endsWith('minima-journal-v2.json')) return { status: 404, headers: {}, body: '' };
          const etag = '"' + mock.folder.etag + '"';
          if (method === 'GET') return { status: 200, headers: { etag }, body: mock.folder.content };
          if (headers['If-Match'] !== etag) return { status: 412, headers: {}, body: '' };
          mock.folder = { content: body, etag: mock.folder.etag + 1 };
          return { status: 204, headers: { etag: '"' + mock.folder.etag + '"' }, body: '' };
        }
        case 'sync_provider_binary': return args.request.method === 'GET'
          ? { status: 200, encoded } : { status: 412, encoded: '' };
        case 'upload_cover_object': return { status: 'no-thumbnail' };
        case 'download_cover_object': return { status: 'missing' };
        case 'acquire_book_lease': return { kind: 'acquired', leaseId: '00000000-0000-4000-8000-0000000000ee' };
        case 'release_book_lease': return { released: true };
        case 'backfill_catalog_metadata': return { updated: 0, remaining: 0, failed: 0 };
        case 'take_highlight_link': return null;
        case 'supports_obsidian_file_export': return false;
        case 'settings_load': return [];
        case 'read_vault': return { supported: false, name: null, reachable: false, folderPicker: false };
        case 'read_cover_thumbnail': case 'write_cover_thumbnail': return null;
        case 'read_book_description': return null;
        default: throw new Error('Unexpected native command: ' + command);
      }
    };
    Object.assign(window, { isTauri: true, __TAURI_INTERNALS__: { invoke, transformCallback: () => 0 } });
  }, { encoded: EPUB.toString('base64'), emma: EMMA, operations: OPERATIONS, observed: uuid(1), destination: DESTINATION, remote });
  await page.goto('/');
}

const mock = (page: Page) => page.evaluate(() => window.__cloud);
const row = (page: Page, title: string) => page.getByRole('listitem').filter({ hasText: title });
const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true });
async function openCloud(page: Page) {
  await openSyncMenu(page);
  await cloudRow(page).click();
  await expect(levelHeading(page, SETTINGS.cloudBooks)).toBeVisible();
}

test('lists the books of the cloud by title and says where they are', async ({ page }) => {
  await install(page);
  await openCloud(page);
  const list = (name: string) => page.getByRole('list', { name, exact: true }).getByRole('listitem');
  await expect(list(SETTINGS.cloudOnly(1))).toHaveText([/Dune/]);
  await expect(list(SETTINGS.cloudOnDevice(1))).toHaveText([/Emma/]);
  await expect(list(SETTINGS.cloudRemoved(2))).toHaveCount(2);
  await expect(button(page, SETTINGS.back)).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(cloudRow(page)).toBeFocused();
});

test('deletes the files of one removed book after a confirmation, and says so afterwards', async ({ page }) => {
  await install(page);
  await openCloud(page);
  const remove = row(page, 'Gone').getByRole('button', { name: SETTINGS.cloudDelete });
  await remove.click();
  await expect(confirmDialog(page)).toHaveAccessibleName(SETTINGS.cloudDeleteTitle(1, 'Gone'));
  await page.keyboard.press('Escape');
  await expect(remove).toBeFocused();
  expect((await mock(page)).deleted).toEqual([]);

  await remove.click();
  await confirmButton(page, SETTINGS.cloudDelete).click();
  await expect(page.getByText(SETTINGS.cloudPurged, { exact: true })).toBeVisible();
  expect((await mock(page)).deleted).toEqual([GONE]);
  await expect(row(page, 'Gone')).toContainText(SETTINGS.cloudDeleted);
  // It can still come back from a device that kept a copy.
  await expect(row(page, 'Gone').getByRole('button')).toHaveText([SETTINGS.restore]);
  await expect(row(page, 'Old').getByRole('button', { name: SETTINGS.cloudDelete })).toBeVisible();
});

test('deletes the files of every removed book at once', async ({ page }) => {
  await install(page);
  await openCloud(page);
  await button(page, SETTINGS.cloudDeleteAll(2)).click();
  await confirmButton(page, SETTINGS.cloudDelete).click();
  await expect(page.getByText(SETTINGS.cloudPurged, { exact: true })).toBeVisible();
  expect((await mock(page)).deleted.sort()).toEqual([GONE, OLD]);
});

test('starts the cloud over from this device, stating what is lost', async ({ page }) => {
  await install(page);
  await openCloud(page);
  await button(page, SETTINGS.cloudRestart).click();
  await expect(confirmDialog(page)).toHaveAccessibleDescription(SETTINGS.cloudRestartBody(1, 2));
  await confirmButton(page, SETTINGS.cloudRestartConfirm).click();
  await expect(page.getByText(SETTINGS.cloudRestarted, { exact: true })).toBeVisible();
  const after = await mock(page);
  expect(after.deleted.sort()).toEqual([DUNE, GONE, OLD]);
  expect(after.replaced).toEqual([{ keep: [EMMA], source: 'device' }]);
  const remote = JSON.parse(after.folder.content);
  expect(remote.epoch).toBe(JSON.parse(after.document).epoch);
  expect(remote.operations.map((operation: { bookId: string }) => operation.bookId)).toEqual([EMMA]);
  await expect(page.getByRole('dialog').getByRole('listitem')).toHaveCount(1);
});

test('a failed restart says why and leaves the journal and the library alone', async ({ page }) => {
  await install(page);
  await page.evaluate(() => { window.__cloud.failDelete = true; });
  await openCloud(page);
  await button(page, SETTINGS.cloudRestart).click();
  await confirmButton(page, SETTINGS.cloudRestartConfirm).click();
  await expect(page.getByRole('alert')).toContainText('Not finished.');
  await expect(page.getByText('SENTINEL')).toHaveCount(0);
  expect(await mock(page)).toMatchObject({ replaced: [], folder: { etag: 1 } });
});

test('a device left behind stops, and joins again with what the reader chooses', async ({ page }) => {
  await install(page, { version: 2, epoch: uuid(500), operations: [book(2, DUNE, 'Dune')] });
  await syncNow(page).click();
  await expect(syncDetails(page)).toHaveAccessibleName(/^Synchronization failed/);
  expect((await mock(page)).folder.etag).toBe(1);
  await openSyncPanel(page);
  await syncPanelAction(page).click();
  await expect(levelHeading(page, SETTINGS.cloudBooks)).toBeVisible();
  await expect(page.getByRole('heading', { name: SETTINGS.cloudRejoin })).toBeVisible();
  await page.getByRole('button', { name: SETTINGS.cloudRejoinCloud }).click();
  await expect(confirmDialog(page)).toHaveAccessibleDescription(SETTINGS.cloudRejoinCloudBody);
  await confirmButton(page, SETTINGS.cloudRejoinCloudConfirm).click();
  await expect(page.getByText(SETTINGS.cloudRejoined, { exact: true })).toBeVisible();
  await expect(page.getByRole('heading', { name: SETTINGS.cloudRejoin })).toHaveCount(0);
  await expect(page.getByRole('dialog').getByRole('listitem')).toHaveText([/Dune/]);
  const after = await mock(page);
  expect(after).toMatchObject({ replaced: [{ keep: [], source: 'cloud' }], deleted: [], folder: { etag: 1 } });
  expect(JSON.parse(after.document).epoch).toBe(uuid(500));
  await closeSettings(page);
  await expect(page.locator('.library-row .book')).toHaveCount(1);
});
