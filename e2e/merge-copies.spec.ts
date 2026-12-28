/* SPDX-License-Identifier: MPL-2.0 */
import { createHash } from 'node:crypto';
import { test, expect, type Page } from '@playwright/test';
import { strToU8, zipSync } from 'fflate';
import { LIBRARY } from './support/names';
import { bookActionsSheet, confirmButton, confirmDialog, openBookActions, sheetRow } from './support/sync-ui';

/**
 * Merging the copies of one book from its actions (bible §6.6), over a fake native layer that stages
 * edits like the real one: a written reading state waits in the outbox until it is captured.
 */

const sentence = 'Reading is the quiet beginning.';
const chapter = (body: string) => '<html xmlns="http://www.w3.org/1999/xhtml"><head><title>One</title></head><body><h1>Chapter 1</h1>' + body + '</body></html>';
function epub(cover: string, body: string): Buffer {
  return Buffer.from(zipSync({
    mimetype: [strToU8('application/epub+zip'), { level: 0 }],
    'META-INF/container.xml': strToU8('<container xmlns="urn:oasis:names:tc:opendocument:xmlns:container" version="1.0"><rootfiles><rootfile full-path="book.opf" media-type="application/oebps-package+xml"/></rootfiles></container>'),
    'book.opf': strToU8('<package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="id"><metadata xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:identifier id="id">urn:uuid:emma</dc:identifier><dc:title>Emma</dc:title><dc:language>en</dc:language><dc:description>' + cover + '</dc:description><meta property="dcterms:modified">2026-01-01T00:00:00Z</meta></metadata><manifest><item id="nav" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav"/><item id="one" href="one.xhtml" media-type="application/xhtml+xml"/></manifest><spine><itemref idref="one"/></spine></package>'),
    'nav.xhtml': strToU8('<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops"><head><title>Contents</title></head><body><nav epub:type="toc"><ol><li><a href="one.xhtml">Chapter 1</a></li></ol></nav></body></html>'),
    'one.xhtml': strToU8(chapter(body)),
  }));
}
/** The other copy, which only the cloud holds, was `<p>` right after the heading. */
const MADE_AT = 'epubcfi(/6/2!/4/4,/1:15,/1:30)';
const OTHER = 'b'.repeat(64);
const HIGHLIGHT = {
  id: '10000000-0000-4000-8000-000000000001', cfi: MADE_AT, section: 0, chapter: 'Chapter 1', offset: 24,
  text: 'quiet beginning', note: 'Mine', createdAt: '2026-01-02T03:04:05.000Z',
};
const uuid = (serial: number) => '00000000-0000-4000-8000-' + String(serial).padStart(12, '0');

interface Mock { document: string; revision: number; pending: any; states: Record<string, any>; removed: string[]; commands: string[] }
declare global { interface Window { __merge: Mock } }

/** `body` is the chapter of the copy on this device. */
async function install(page: Page, body: string): Promise<string> {
  const bytes = epub('new cover', body);
  const kept = createHash('sha256').update(bytes).digest('hex');
  const value = (filename: string) => ({
    title: 'Emma', author: 'Jane Austen', filename, subtitle: null, titleSort: 'Emma', authors: [{ name: 'Jane Austen', sort: 'Austen, Jane' }],
    published: null, series: null, seriesIndex: null, publisher: null, language: 'en', isbn10: null, isbn13: null, subjects: [], pages: null,
  });
  const operations = [
    { kind: 'book', id: uuid(1), bookId: kept, parents: [], value: value('emma.epub') },
    { kind: 'book', id: uuid(2), bookId: OTHER, parents: [], value: value('emma-2.epub') },
    { kind: 'highlight', id: uuid(3), bookId: OTHER, highlightId: HIGHLIGHT.id, parents: [], value: HIGHLIGHT },
  ];
  await page.addInitScript(({ encoded, kept, operations, observed }) => {
    const metadata = { id: kept, title: 'Emma', author: 'Jane Austen', filename: 'emma.epub' };
    const mock: Mock = window.__merge = {
      document: JSON.stringify({ version: 1, deviceId: '00000000-0000-4000-8000-000000000010', observed: { [kept + '/book']: observed }, journal: { version: 2, operations } }),
      revision: 1, pending: null, states: {}, removed: [], commands: [],
    };
    const invoke = async (command: string, args: any = {}): Promise<unknown> => {
      mock.commands.push(command);
      switch (command) {
        case 'list_library': return [{ ...metadata, titleSort: 'Emma', authors: [{ name: 'Jane Austen', sort: 'Austen, Jane' }], published: null, series: null, seriesIndex: null, language: 'en' }];
        case 'list_reading_marks': return { items: [] };
        case 'read_reading_state_v2': return mock.states[args.input.bookId] ?? null;
        case 'read_publication_v2': return Uint8Array.from(atob(encoded), character => character.charCodeAt(0)).buffer;
        case 'write_leased_reading_state': {
          const { state } = args.input;
          mock.states[state.id] = state;
          mock.pending = { sequence: 1, kind: 'state', bookId: state.id, payload: JSON.stringify(state), capturedAt: '2026-02-01T00:00:00.000Z' };
          return { saved: true };
        }
        case 'read_sync_snapshot': return { revision: mock.revision, document: mock.document, pending: args.includePending ? mock.pending : null };
        case 'commit_sync_snapshot':
          if (args.revision !== mock.revision) return false;
          mock.document = args.document;
          mock.revision += 1;
          if (args.acknowledge !== null) mock.pending = null;
          return true;
        case 'list_materialization_catalog': return { revision: mock.revision, pendingCapture: mock.pending !== null, items: [{
          metadata, content: { kind: 'present', generation: 1, byteLength: 1024 }, removed: false, recoverability: { kind: 'missing' },
        }] };
        case 'remove_sync_publication': {
          const { bookId, revision, reviewedHeads, operationId } = args.input;
          if (mock.pending || revision !== mock.revision) return { kind: 'deferred', reason: 'pending-capture' };
          const document_ = JSON.parse(mock.document);
          document_.journal.operations.push({ kind: 'book', id: operationId, bookId, parents: reviewedHeads, value: null });
          mock.document = JSON.stringify(document_);
          mock.removed.push(bookId);
          mock.revision += 1;
          return { kind: 'applied', revision: mock.revision };
        }
        case 'acquire_book_lease': return { kind: 'acquired', leaseId: '00000000-0000-4000-8000-0000000000ee' };
        case 'release_book_lease': return { released: true };
        case 'backfill_catalog_metadata': return { updated: 0, remaining: 0, failed: 0 };
        case 'take_highlight_link': return null;
        case 'supports_obsidian_file_export': return false;
        case 'read_sync_settings': return { secureStorage: 'available', provider: null, consent: null, lastSuccess: null, admissionWatermark: '0' };
        case 'read_cover_thumbnail': case 'write_cover_thumbnail': return null;
        default: throw new Error('Unexpected native command: ' + command);
      }
    };
    Object.assign(window, { isTauri: true, __TAURI_INTERNALS__: { invoke, transformCallback: () => 0 } });
  }, { encoded: bytes.toString('base64'), kept, operations, observed: uuid(1) });
  await page.goto('/');
  await expect(cards(page)).toHaveCount(2);
  return kept;
}

const cards = (page: Page) => page.locator('.library-row .book');
const inCloud = (page: Page) => page.getByRole('button', { name: LIBRARY.stateNotOnDevice }).and(cards(page));
const local = (page: Page) => page.locator('.library-row').filter({ hasNot: page.getByRole('button', { name: LIBRARY.stateNotOnDevice }) }).locator('.book');
const status = (page: Page) => page.locator('[data-lifecycle-status]');
const mock = (page: Page) => page.evaluate(() => window.__merge);
async function askMerge(page: Page) {
  await openBookActions(page, local(page));
  await sheetRow(page, LIBRARY.bookMenuMerge(1)).click();
  await expect(confirmDialog(page)).toHaveAccessibleName(LIBRARY.mergeTitle('Emma'));
}

test('merging moves the highlight as it is when the chapters are the same, and leaves one book', async ({ page }) => {
  const kept = await install(page, '<p>' + sentence + '</p>');
  await askMerge(page);
  await expect(confirmDialog(page)).toHaveAccessibleDescription(LIBRARY.mergeBody(1));
  await confirmButton(page, LIBRARY.mergeConfirm).click();
  await expect(status(page)).toHaveText(LIBRARY.merged('Emma'));
  await expect(cards(page)).toHaveCount(1);
  await expect(bookActionsSheet(page)).toHaveCount(0);
  const after = await mock(page);
  expect(after.states[kept].highlights).toEqual([HIGHLIGHT]);
  expect(after.removed).toEqual([OTHER]);
  // The moved highlight is in the journal, so it reaches the other devices with the removal.
  expect(JSON.parse(after.document).journal.operations).toContainEqual(expect.objectContaining({ kind: 'highlight', bookId: kept, value: HIGHLIGHT }));
  expect(after.commands.filter(name => /provider|remote|download|upload/.test(name))).toEqual([]);
});

test('a passage that moved in the kept copy is found by its text, counted as the reader counts it', async ({ page }) => {
  // The page is read without its form, so the locator must not count it.
  const kept = await install(page, '<form></form><p>An added line.</p><p>Reading is the <em>quiet</em> beginning.</p>');
  await askMerge(page);
  await confirmButton(page, LIBRARY.mergeConfirm).click();
  await expect(status(page)).toHaveText(LIBRARY.merged('Emma'));
  const [moved] = (await mock(page)).states[kept].highlights;
  expect(moved).toMatchObject({ id: HIGHLIGHT.id, text: 'quiet beginning', note: 'Mine', section: 0 });
  expect(moved.cfi).toBe('epubcfi(/6/2!/4/6,/2/1:0,/3:10)');
});

test('a passage missing from the kept copy stops the merge and changes nothing', async ({ page }) => {
  await install(page, '<p>Another edition.</p>');
  await askMerge(page);
  await confirmButton(page, LIBRARY.mergeConfirm).click();
  await expect(status(page)).toHaveText(LIBRARY.mergeUnplaced(1));
  await expect(cards(page)).toHaveCount(2);
  expect(await mock(page)).toMatchObject({ states: {}, removed: [] });
});

test('Cancel changes nothing and returns to the row; the copy that is not here offers no merge', async ({ page }) => {
  await install(page, '<p>' + sentence + '</p>');
  await askMerge(page);
  await expect(confirmButton(page, LIBRARY.cancel)).toBeFocused();
  await confirmButton(page, LIBRARY.cancel).click();
  await expect(confirmDialog(page)).toHaveCount(0);
  await expect(sheetRow(page, LIBRARY.bookMenuMerge(1))).toBeFocused();
  expect(await mock(page)).toMatchObject({ states: {}, removed: [] });

  await page.keyboard.press('Escape');
  await openBookActions(page, inCloud(page));
  await expect(sheetRow(page, LIBRARY.bookMenuMerge(1))).toHaveCount(0);
});
