/* SPDX-License-Identifier: MPL-2.0 */
import { test, expect, type Page, type Frame } from '@playwright/test';
import { createHash } from 'node:crypto';
import { zipSync, strToU8 } from 'fflate';

/**
 * A minimal publication used by the reader branch. The bytes are built once so the
 * fingerprint stays the identity the native store would compute for them.
 */
const fixture = () =>
  Buffer.from(
    zipSync({
      mimetype: [strToU8('application/epub+zip'), { level: 0 }],
      'META-INF/container.xml': strToU8(
        '<container xmlns="urn:oasis:names:tc:opendocument:xmlns:container" version="1.0"><rootfiles><rootfile full-path="book.opf" media-type="application/oebps-package+xml"/></rootfiles></container>',
      ),
      'book.opf': strToU8(
        '<package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="id"><metadata xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:identifier id="id">urn:uuid:minima-fixture</dc:identifier><dc:title>Minima Fixture</dc:title><dc:language>en</dc:language><dc:creator>Test Author</dc:creator><meta property="dcterms:modified">2026-01-01T00:00:00Z</meta></metadata><manifest><item id="nav" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav"/><item id="one" href="one.xhtml" media-type="application/xhtml+xml"/><item id="two" href="two.xhtml" media-type="application/xhtml+xml"/></manifest><spine><itemref idref="one"/><itemref idref="two"/></spine></package>',
      ),
      'nav.xhtml': strToU8(
        '<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops"><head><title>Contents</title></head><body><nav epub:type="toc"><ol><li><a href="one.xhtml">Chapter 1</a></li><li><a href="two.xhtml">Chapter 2</a></li></ol></nav></body></html>',
      ),
      'one.xhtml': strToU8(
        '<html xmlns="http://www.w3.org/1999/xhtml"><head><title>One</title></head><body><h1>Chapter 1</h1><p>Reading is the quiet beginning.</p></body></html>',
      ),
      'two.xhtml': strToU8(
        '<html xmlns="http://www.w3.org/1999/xhtml"><head><title>Two</title></head><body><h1>Chapter 2</h1><p>Another quiet page.</p></body></html>',
      ),
    }),
  );

const FIXTURE = fixture();
const FINGERPRINT = createHash('sha256').update(FIXTURE).digest('hex');

const B_ID = 'b'.repeat(64);
const BOOK_A = { id: FINGERPRINT, title: 'Minima Fixture', author: 'Test Author', filename: 'fixture.epub' };
const BOOK_B = { id: B_ID, title: 'Second Fixture', author: 'Test Author', filename: 'second.epub' };
const OUT_OF_RANGE = 'epubcfi(/6/998!/4/2/1:0)';
const RESOLVABLE = 'epubcfi(/6/2!/4/2/1:0)';
const SECRET = 'SQLITE_secret_path_/home/user/secret.md';

type SaveMode = 'ok' | 'fail' | 'hold';
type MockOptions = {
  saveMode?: SaveMode;
  /** Stored reading-state cfi per book id. */
  cfi?: Record<string, string>;
  /** Makes the foliate view reject init(), the second step of ReaderEngine.start. */
  rejectEngineStart?: boolean;
};
type SaveRecord = { id: string; cfi: string | null; leaseId: string };
type Controls = {
  __saveMode: SaveMode;
  __saves: SaveRecord[];
  __commands: string[];
  __releaseHeld: (outcome: 'fail' | 'ok') => void;
  __heldCount: () => number;
};

/**
 * Installs a native mock that answers only the reader's commands and throws on any
 * other one. Saves are logged with their payload; their outcome is controlled by
 * window.__saveMode, and 'hold' parks each save until the test releases it.
 */
async function installReaderMock(page: Page, options: MockOptions = {}) {
  await page.addInitScript(({ options, fixtureBase64, books, secret }) => {
    const w = window as unknown as Controls & Record<string, unknown>;
    w.__saveMode = options.saveMode ?? 'ok';
    w.__saves = [];
    w.__commands = [];
    const held: ((outcome: 'fail' | 'ok') => void)[] = [];
    w.__releaseHeld = outcome => { held.splice(0).forEach(release => release(outcome)); };
    w.__heldCount = () => held.length;
    const bytes = () => {
      const binary = atob(fixtureBase64);
      const out = new Uint8Array(binary.length);
      for (let i = 0; i < binary.length; i += 1) out[i] = binary.charCodeAt(i);
      return out.buffer;
    };
    const stored: Record<string, string | null> = {};
    for (const book of books as { id: string }[]) stored[book.id] = options.cfi?.[book.id] ?? null;
    let leases = 0;
    if (options.rejectEngineStart) {
      const define = customElements.define.bind(customElements);
      customElements.define = (name: string, ctor: CustomElementConstructor, opts?: ElementDefinitionOptions) => {
        if (name === 'foliate-view') {
          (ctor.prototype as { init: () => Promise<void> }).init = () => Promise.reject(new Error('engine start rejected'));
        }
        define(name, ctor, opts);
      };
    }
    Object.assign(window, {
      isTauri: true,
      __TAURI_INTERNALS__: {
        transformCallback: () => 0,
        invoke: async (command: string, args: Record<string, unknown> = {}) => {
          w.__commands.push(command);
          switch (command) {
            case 'list_reading_marks': return { items: [] };
            case 'list_library': return books;
            case 'supports_obsidian_file_export': return false;
            case 'read_sync_settings': return { secureStorage: 'available', provider: null };
            case 'list_materialization_catalog': return { revision: 7, pendingCapture: false, items: [] };
            case 'read_publication_v2': return bytes();
            case 'read_reading_state_v2': {
              const id = (args.input as { bookId: string }).bookId;
              return { id, cfi: stored[id] ?? null, highlights: [], wordsPerMinute: 225 };
            }
            case 'acquire_book_lease': {
              leases += 1;
              return { kind: 'acquired', leaseId: '00000000-0000-4000-8000-' + String(leases).padStart(12, '0') };
            }
            case 'release_book_lease': return { released: true };
            case 'write_leased_reading_state': {
              const input = args.input as { leaseId: string; state: { id: string; cfi: string | null } };
              w.__saves.push({ id: input.state.id, cfi: input.state.cfi, leaseId: input.leaseId });
              let outcome: 'fail' | 'ok' = w.__saveMode === 'fail' ? 'fail' : 'ok';
              if (w.__saveMode === 'hold') outcome = await new Promise<'fail' | 'ok'>(resolve => { held.push(resolve); });
              if (outcome === 'fail') throw { code: 'storage-error', message: secret };
              stored[input.state.id] = input.state.cfi;
              return { saved: true };
            }
            // The catalog metadata backfill has nothing to do in this fixture.
            case 'backfill_catalog_metadata': return { updated: 0, remaining: 0, failed: 0 };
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
            default: throw new Error('Unexpected native command: ' + command);
          }
        },
      },
    });
  }, { options, fixtureBase64: FIXTURE.toString('base64'), books: [BOOK_A, BOOK_B], secret: SECRET });
}

const saves = (page: Page) => page.evaluate(() => (window as unknown as Controls).__saves);
const commands = (page: Page) => page.evaluate(() => (window as unknown as Controls).__commands);
const setSaveMode = (page: Page, mode: SaveMode) => page.evaluate(m => { (window as unknown as Controls).__saveMode = m; }, mode);
/** Waits until at least one save was attempted; relocates may repeat, so counts are never exact. */
const firstSave = (page: Page) => expect.poll(async () => (await saves(page)).length).toBeGreaterThan(0);
/** The budget for rendering a section, shared by every wait that depends on one. */
const SECTION_RENDER_MS = 15000;

/** Waits for the newest attempted save to carry a cfi other than `previous`.
 * A move can load a new section first, so the wait has the same budget as a section render. */
const savedMoveFrom = (page: Page, previous: string | null) =>
  expect.poll(async () => (await saves(page)).at(-1)?.cfi ?? previous, { timeout: SECTION_RENDER_MS }).not.toBe(previous);
const openControls = (page: Page) => page.getByRole('button', { name: 'Reading controls', exact: true }).press('Enter');
const nextPage = (page: Page) => page.getByRole('button', { name: 'Next page', exact: true }).press('Enter');
const chapterTime = (page: Page) => page.getByRole('button', { name: /(min left in chapter|End of chapter|Chapter time unavailable)/ });

async function publicationFrame(page: Page, text: string): Promise<Frame> {
  let found: Frame | undefined;
  await expect.poll(async () => {
    for (const candidate of page.frames()) {
      if (candidate === page.mainFrame()) continue;
      try {
        if (await candidate.getByText(text, { exact: true }).isVisible()) { found = candidate; return true; }
      } catch { /* a paginator frame may have been replaced */ }
    }
    return false;
  }, { message: 'Find publication text: ' + text, timeout: SECTION_RENDER_MS }).toBe(true);
  if (!found) throw new Error('Publication frame missing');
  return found;
}

async function openBook(page: Page, title: RegExp) {
  await page.getByRole('button', { name: title }).click();
  await publicationFrame(page, 'Reading is the quiet beginning.');
  await expect(chapterTime(page)).toBeVisible();
}

const saveAlert = (page: Page) => page.getByRole('alert').filter({ hasText: 'Reading position could not be saved.' });

test('failed save shows a Retry alert with controls hidden; retry clears it and the saved line lives in the controls', async ({ page }) => {
  await installReaderMock(page, { saveMode: 'fail' });
  await page.goto('/');
  await openBook(page, /Minima Fixture/);

  // The alert is visible although the temporary controls are hidden.
  await expect(saveAlert(page)).toBeVisible();
  await expect(saveAlert(page).getByRole('button', { name: 'Retry', exact: true })).toBeVisible();
  await expect(page.getByRole('navigation', { name: 'Reading controls' })).toHaveCount(0);

  // A page turn captures a new position that fails as well.
  await firstSave(page);
  const start = (await saves(page)).at(-1)?.cfi ?? null;
  await nextPage(page);
  await savedMoveFrom(page, start);
  // Chapter 2 is rendered, so its relocates have all been captured (and failed) before saves recover.
  await publicationFrame(page, 'Another quiet page.');
  await expect(saveAlert(page)).toBeVisible();

  await setSaveMode(page, 'ok');
  await saveAlert(page).getByRole('button', { name: 'Retry', exact: true }).click();
  await expect(saveAlert(page)).toHaveCount(0);
  // Hidden controls show no saved line; the controls carry it.
  await expect(page.getByText('Saved', { exact: true })).toHaveCount(0);
  await openControls(page);
  const controls = page.getByRole('navigation', { name: 'Reading controls' });
  await expect(controls).toBeVisible();
  await expect(page.locator('.save-line')).toHaveText('Saved');
  // The line sits in the controls' own opaque row, never over the book's text (bible §6.7).
  const line = await page.locator('.save-line').boundingBox();
  const tools = await page.locator('.reader-tools').boundingBox();
  expect(line && tools && line.y >= tools.y && line.y + line.height <= tools.y + tools.height).toBe(true);
  await expect(page.locator('.reader-tools')).not.toHaveCSS('background-color', 'rgba(0, 0, 0, 0)');
  // The redacted notice never carries the raw native message.
  expect(await page.locator('body').innerText()).not.toContain('SQLITE');
});

test('three failed captures then retry persists the final captured position', async ({ page }) => {
  await installReaderMock(page, { saveMode: 'fail' });
  await page.goto('/');
  await openBook(page, /Minima Fixture/);
  await firstSave(page);
  const start = (await saves(page)).at(-1)?.cfi ?? null;

  await nextPage(page);
  await savedMoveFrom(page, start);
  await publicationFrame(page, 'Another quiet page.');
  // Rendering the frame does not mean its relocate was captured yet. Wait for a capture in a
  // different spine item than the start (the part of the CFI before "!"), or "second" can still
  // be chapter 1 and the jump back would then produce no new capture.
  const spineOf = (cfi: string | null | undefined) => cfi?.split('!')[0] ?? null;
  await expect.poll(async () => spineOf((await saves(page)).at(-1)?.cfi), { timeout: SECTION_RENDER_MS }).not.toBe(spineOf(start));
  const second = (await saves(page)).at(-1)?.cfi ?? null;
  // The table of contents jumps back deterministically in both engines.
  await openControls(page);
  await page.getByRole('button', { name: 'Contents', exact: true }).click();
  await page.getByRole('button', { name: 'Chapter 1', exact: true }).click();
  await savedMoveFrom(page, second);
  await expect(saveAlert(page)).toBeVisible();

  // Three distinct captures failed; the newest is the final position.
  const finalPosition = (await saves(page)).at(-1)?.cfi;
  expect(finalPosition).not.toBe(second);
  // Opening a chapter from the contents hides the controls, which would cover the alert.
  await expect(page.getByRole('navigation', { name: 'Reading controls' })).toHaveCount(0);
  await setSaveMode(page, 'ok');
  await saveAlert(page).getByRole('button', { name: 'Retry', exact: true }).click();
  await expect(saveAlert(page)).toHaveCount(0);
  // Retry re-sends the newest capture only, never an older failed one.
  const all = await saves(page);
  expect(all.at(-1)?.cfi).toBe(finalPosition);
  expect(all.at(-1)).toEqual(all.at(-2));
});

test('closing with a retained failure reports it once and releases the lease after the saves', async ({ page }) => {
  await installReaderMock(page, { saveMode: 'fail' });
  await page.goto('/');
  await openBook(page, /Minima Fixture/);
  await firstSave(page);
  await expect(saveAlert(page)).toBeVisible();

  await openControls(page);
  await page.getByRole('button', { name: 'Library', exact: true }).click();
  const report = page.getByRole('alert').filter({ hasText: 'Reading position could not be saved.' });
  await expect(report).toHaveCount(1);
  await expect(page.getByRole('button', { name: /Minima Fixture/ })).toBeVisible();
  await expect(report.getByRole('button', { name: 'Retry', exact: true })).toHaveCount(0);

  const log = await commands(page);
  expect(log.lastIndexOf('release_book_lease')).toBeGreaterThan(log.lastIndexOf('write_leased_reading_state'));
  // Every acquired lease is released exactly once.
  expect(log.filter(name => name === 'release_book_lease')).toHaveLength(log.filter(name => name === 'acquire_book_lease').length);
  expect(await page.locator('body').innerText()).not.toContain('SQLITE');
});

test('a failing save of book A leaves no trace on book B and B saves carry only its own id', async ({ page }) => {
  await installReaderMock(page, { saveMode: 'hold' });
  await page.goto('/');
  await openBook(page, /Minima Fixture/);
  await expect.poll(() => page.evaluate(() => (window as unknown as Controls).__heldCount())).toBe(1);

  await openControls(page);
  await page.getByRole('button', { name: 'Library', exact: true }).click();
  // The close waits for the held save, so no other book can open before it settles.
  await expect(chapterTime(page)).toHaveCount(0);
  await expect(page.getByRole('button', { name: /Second Fixture/ })).toBeDisabled();

  // Saves queued behind the held one must fail too, so switch the mode before releasing.
  await setSaveMode(page, 'fail');
  await page.evaluate(() => (window as unknown as Controls).__releaseHeld('fail'));
  await expect(saveAlert(page)).toHaveCount(1);
  await setSaveMode(page, 'ok');
  await page.getByRole('button', { name: 'Dismiss', exact: true }).click();

  const aSaves = (await saves(page)).length;
  await page.getByRole('button', { name: /Second Fixture/ }).click();
  await publicationFrame(page, 'Reading is the quiet beginning.');
  await expect(chapterTime(page)).toBeVisible();
  await expect.poll(async () => (await saves(page)).length).toBeGreaterThan(aSaves);

  await expect(page.getByRole('alert')).toHaveCount(0);
  await expect(page.getByText('could not be saved')).toHaveCount(0);
  await openControls(page);
  await expect(page.locator('.save-line')).toHaveText('Saved');
  const forB = (await saves(page)).slice(aSaves);
  expect(forB.length).toBeGreaterThan(0);
  expect(forB.every(save => save.id === B_ID)).toBe(true);
  expect((await saves(page)).slice(0, aSaves).every(save => save.id === FINGERPRINT)).toBe(true);
});

test('an out-of-range saved locator opens at the start with a dismissible notice and keeps the original until navigation', async ({ page }) => {
  await installReaderMock(page, { cfi: { [FINGERPRINT]: OUT_OF_RANGE } });
  await page.goto('/');
  await openBook(page, /Minima Fixture/);

  const notice = page.getByRole('status').filter({ hasText: 'could not be restored' });
  await expect(notice).toBeVisible();
  await publicationFrame(page, 'Reading is the quiet beginning.');
  await firstSave(page);
  // The start position was displayed, but the stored locator is still the original.
  expect((await saves(page)).every(save => save.cfi === OUT_OF_RANGE)).toBe(true);

  await notice.getByRole('button', { name: 'Dismiss', exact: true }).click();
  await expect(notice).toHaveCount(0);
  expect((await saves(page)).every(save => save.cfi === OUT_OF_RANGE)).toBe(true);

  await nextPage(page);
  await expect.poll(async () => (await saves(page)).at(-1)?.cfi).not.toBe(OUT_OF_RANGE);
  const last = (await saves(page)).at(-1);
  expect(last?.cfi).toMatch(/^epubcfi\(/);
});

test('a resolvable locator whose engine start rejects follows the error path without a fallback notice', async ({ page }) => {
  await installReaderMock(page, { cfi: { [FINGERPRINT]: RESOLVABLE }, rejectEngineStart: true });
  await page.goto('/');
  await page.getByRole('button', { name: /Minima Fixture/ }).click();

  // The failure surfaces through the existing error alert, whatever its wording.
  await expect(page.getByRole('alert')).toHaveCount(1);
  await expect(page.getByText('could not be restored')).toHaveCount(0);
  // The library is shown again and the lease was released by the error path.
  await expect(page.getByRole('button', { name: /Minima Fixture/ })).toBeVisible();
  expect(await commands(page)).toContain('release_book_lease');
});

test('at rest with a failed save the reader adds only the alert to the book and chapter time', async ({ page }) => {
  await installReaderMock(page, { saveMode: 'fail' });
  await page.goto('/');
  await openBook(page, /Minima Fixture/);
  await expect(saveAlert(page)).toBeVisible();

  const reader = page.getByRole('region', { name: 'Reader' });
  await expect(reader.locator(':scope > .publication')).toHaveCount(1);
  await expect(reader.locator(':scope > button.status')).toHaveCount(1);
  // The focus-only keyboard ways in draw nothing until focused (bible §6.2).
  await expect(reader.locator(':scope > button.reveal')).toHaveCount(3);
  for (const reveal of await reader.locator(':scope > button.reveal').all()) expect((await reveal.boundingBox())?.width ?? 0).toBe(0);
  // Everything else inside the reader is the one notice wrapper holding the alert.
  const others = reader.locator(':scope > :not(.publication):not(button.status):not(button.reveal)');
  await expect(others).toHaveCount(1);
  await expect(others.first().locator('> *')).toHaveCount(1);
  await expect(others.first().getByRole('alert')).toHaveCount(1);
  await expect(page.getByRole('status')).toHaveCount(0);
  await expect(page.locator('.save-line')).toHaveCount(0);
  await expect(page.getByRole('navigation', { name: 'Reading controls' })).toHaveCount(0);
});
