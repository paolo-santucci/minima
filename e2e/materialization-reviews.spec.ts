/* SPDX-License-Identifier: MPL-2.0 */
import { test, expect, type Page, type Locator } from '@playwright/test';
import { createHash } from 'node:crypto';
import { zipSync, strToU8 } from 'fflate';

const xhtml = (title: string, body: string) =>
  strToU8(`<html xmlns="http://www.w3.org/1999/xhtml"><head><title>${title}</title></head><body>${body}</body></html>`);
const FIXTURE = Buffer.from(zipSync({
  mimetype: [strToU8('application/epub+zip'), { level: 0 }],
  'META-INF/container.xml': strToU8('<container xmlns="urn:oasis:names:tc:opendocument:xmlns:container" version="1.0"><rootfiles><rootfile full-path="book.opf" media-type="application/oebps-package+xml"/></rootfiles></container>'),
  'book.opf': strToU8('<package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="id"><metadata xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:identifier id="id">urn:uuid:minima-review</dc:identifier><dc:title>Minima Fixture</dc:title><dc:language>en</dc:language><meta property="dcterms:modified">2026-01-01T00:00:00Z</meta></metadata><manifest><item id="nav" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav"/><item id="one" href="one.xhtml" media-type="application/xhtml+xml"/><item id="two" href="two.xhtml" media-type="application/xhtml+xml"/></manifest><spine><itemref idref="one"/><itemref idref="two"/></spine></package>'),
  'nav.xhtml': strToU8('<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops"><head><title>Contents</title></head><body><nav epub:type="toc"><ol><li><a href="one.xhtml">Chapter 1</a></li><li><a href="two.xhtml">Chapter 2</a></li></ol></nav></body></html>'),
  'one.xhtml': xhtml('One', '<h1>Chapter 1</h1><p>Reading is the quiet beginning.</p>'),
  'two.xhtml': xhtml('Two', '<h1>Chapter 2</h1><p>Another quiet page.</p>'),
}));

const FIXED_FIXTURE = Buffer.from(zipSync({
  mimetype: [strToU8('application/epub+zip'), { level: 0 }],
  'META-INF/container.xml': strToU8('<container xmlns="urn:oasis:names:tc:opendocument:xmlns:container" version="1.0"><rootfiles><rootfile full-path="book.opf" media-type="application/oebps-package+xml"/></rootfiles></container>'),
  'book.opf': strToU8('<package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="id"><metadata xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:identifier id="id">urn:uuid:minima-fixed</dc:identifier><dc:title>Minima Fixture</dc:title><dc:language>en</dc:language><meta property="dcterms:modified">2026-01-01T00:00:00Z</meta><meta property="rendition:layout">pre-paginated</meta><meta property="rendition:spread">none</meta></metadata><manifest><item id="nav" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav"/><item id="one" href="one.xhtml" media-type="application/xhtml+xml"/><item id="two" href="two.xhtml" media-type="application/xhtml+xml"/></manifest><spine><itemref idref="one"/><itemref idref="two"/></spine></package>'),
  'nav.xhtml': strToU8('<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops"><head><title>Contents</title></head><body><nav epub:type="toc"><ol><li><a href="one.xhtml">Page 1</a></li><li><a href="two.xhtml">Page 2</a></li></ol></nav></body></html>'),
  'one.xhtml': strToU8('<html xmlns="http://www.w3.org/1999/xhtml"><head><title>One</title><meta name="viewport" content="width=600, height=800"/></head><body><p>Fixed page one.</p></body></html>'),
  'two.xhtml': strToU8('<html xmlns="http://www.w3.org/1999/xhtml"><head><title>Two</title><meta name="viewport" content="width=600, height=800"/></head><body><p>Fixed page two.</p></body></html>'),
}));

const BOOK = createHash('sha256').update(FIXTURE).digest('hex');
const FIXED_BOOK = createHash('sha256').update(FIXED_FIXTURE).digest('hex');
const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const LOCAL = uuid(10);
const REMOTE = uuid(20);
const OTHER = uuid(30);
const HIGHLIGHT = uuid(40);
const METADATA = { title: 'Minima Fixture', author: 'Test Author', filename: 'fixture.epub' };
const LOCAL_CFI = 'epubcfi(/6/2!/4/4/1:0)';
const POINT_CFI = 'epubcfi(/6/4!/4/4/1:0)';
const RANGE_CFI = 'epubcfi(/6/4!/4/4,/1:0,/1:7)';
const FIXED_LOCAL_CFI = 'epubcfi(/6/2)';
const FIXED_REMOTE_CFI = 'epubcfi(/6/4)';
const SENTINEL = 'SQLITE_SELECT_secret_provider_path';
const DECLARED = '2026-02-03T04:05:06.000Z';

const bookOp = { id: uuid(1), parents: [], kind: 'book', bookId: BOOK, value: METADATA };
const progress = (id: number, deviceId: string, cfi: string | null, parents: string[] = []) => ({
  id: uuid(id), parents, kind: 'progress', bookId: BOOK, deviceId,
  value: { cfi, wordsPerMinute: 225, readAt: DECLARED },
});
const highlight = (note: string) => ({
  id: HIGHLIGHT, cfi: 'epubcfi(/6/2!/4/4,/1:0,/1:7)', section: 0, chapter: 'Chapter 1', offset: 0,
  text: 'Reading', note, createdAt: DECLARED,
});
const highlightOp = (id: number, note: string | null) => ({
  id: uuid(id), parents: [], kind: 'highlight', bookId: BOOK, highlightId: HIGHLIGHT,
  value: note === null ? null : highlight(note),
});

interface MockOptions {
  operations?: unknown[];
  observed?: Record<string, string>;
  highlights?: unknown[];
  removed?: boolean;
  holdBody?: boolean;
  holdAdopt?: boolean;
  adoptRefusal?: string;
  resolveFailure?: boolean;
  adoptFailure?: boolean;
  /** An active provider row, so the settings panel offers Disconnect. */
  connected?: boolean;
  /** Serve the pre-paginated publication instead of the reflowable one. */
  fixed?: boolean;
}

/** Strict native mock: every command the surfaces reach is listed, anything else throws. */
async function installMock(page: Page, options: MockOptions = {}) {
  const fixture = options.fixed ? FIXED_FIXTURE : FIXTURE;
  const bookId = options.fixed ? FIXED_BOOK : BOOK;
  const requests: string[] = [];
  await page.route(/^https?:\/\/(?!127\.0\.0\.1)/, route => {
    requests.push(route.request().url());
    return route.abort();
  });
  await page.addInitScript(({ options, encoded, book, metadata, localCfi, bookOperation }) => {
    const calls: { command: string; input?: unknown }[] = [];
    let revision = 7;
    const operations: unknown[] = [bookOperation, ...(options.operations ?? [])];
    // A removed publication has a tombstone over its book head, as native removal writes it.
    if (options.removed) {
      operations.push({ id: '00000000-0000-4000-8000-000000000900', kind: 'book', bookId: book,
        parents: [(bookOperation as { id: string }).id], value: null });
    }
    let state = { id: book, cfi: localCfi, wordsPerMinute: 225, highlights: options.highlights ?? [] };
    const release: (() => void)[] = [];
    const hold = () => new Promise<void>(resolve => { release.push(resolve); });
    let held = options.holdBody === true;
    let heldCommand = '';
    let provider = options.connected ? {
      kind: 'dropbox', destination: '/', verification: 'verified', active: true,
      appKey: 'key', webdavAuthMode: null, credentialPresent: false,
    } : null;
    const settings = () => ({ secureStorage: 'available', provider });
    Object.assign(window, {
      __holdNext: (command: string) => { heldCommand = command; },
      __calls: calls,
      __release: () => { held = false; release.splice(0).forEach(resolve => resolve()); },
      __addOperation: (operation: unknown) => { operations.push(operation); revision += 1; },
      isTauri: true,
      __TAURI_INTERNALS__: {
        transformCallback: () => 0,
        invoke: async (command: string, args: { input?: Record<string, unknown> } = {}) => {
          calls.push({ command, input: args.input });
          const bytes = () => Uint8Array.from(atob(encoded), c => c.charCodeAt(0)).buffer;
          if (command === heldCommand) { heldCommand = ''; await hold(); }
          switch (command) {
            case 'list_reading_marks': return { items: [] };
            case 'list_library': return options.removed ? [] : [{ id: book, ...metadata }];
            case 'supports_obsidian_file_export': return false;
            case 'read_sync_settings': return settings();
            case 'disconnect_sync_provider':
              provider = provider && { ...provider, active: false };
              return settings();
            case 'read_sync_snapshot': return {
              revision,
              document: JSON.stringify({
                version: 1, deviceId: '00000000-0000-4000-8000-000000000010',
                observed: options.observed ?? {}, journal: { version: 1, operations },
              }),
              pending: null,
            };
            case 'list_materialization_catalog': return {
              revision, pendingCapture: false,
              items: [{
                metadata: { id: book, ...metadata },
                content: { kind: 'present', generation: 1, byteLength: atob(encoded).length },
                removed: options.removed === true,
                recoverability: { kind: 'missing' },
              }],
            };
            case 'read_publication_v2':
              if (held) await hold();
              return bytes();
            case 'read_reading_state_v2': return structuredClone(state);
            case 'write_leased_reading_state':
              state = structuredClone((args.input as unknown as { state: typeof state }).state);
              return { saved: true };
            case 'acquire_book_lease': return { kind: 'acquired', leaseId: '00000000-0000-4000-8000-0000000000ee' };
            case 'release_book_lease': return { released: true };
            case 'adopt_sync_resume': {
              if (options.holdAdopt) await hold();
              if (options.adoptFailure) throw new Error('SQLITE_SELECT_secret_provider_path');
              if (options.adoptRefusal) return { kind: 'refused', reason: options.adoptRefusal };
              state = { ...state, cfi: String(args.input?.cfi) };
              revision += 1;
              return { kind: 'applied', revision };
            }
            case 'resolve_sync_annotation': {
              if (options.resolveFailure) throw new Error('SQLITE_SELECT_secret_provider_path');
              const resolution = args.input?.resolution as { value: unknown };
              state = { ...state, highlights: resolution.value === null ? [] : [resolution.value] };
              revision += 1;
              return { kind: 'applied', revision };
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
              const allowed = ['obsidian.notesFolder', 'obsidian.coversFolder', 'obsidian.noteTitleTemplate', 'obsidian.noteTemplate', 'map.canvasFolder', 'map.coversFolder', 'map.canvasTitleTemplate', 'quote.folder', 'quote.titleTemplate', 'quote.template'];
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
            default: throw new Error('Unexpected command ' + command);
          }
        },
      },
    });
  }, { options, encoded: fixture.toString('base64'), book: bookId, metadata: METADATA,
    localCfi: options.fixed ? FIXED_LOCAL_CFI : LOCAL_CFI, bookOperation: { ...bookOp, bookId } });
  return requests;
}

const calls = (page: Page) => page.evaluate(() =>
  (window as unknown as { __calls: { command: string; input?: Record<string, unknown> }[] }).__calls);
const count = async (page: Page, command: string) => (await calls(page)).filter(c => c.command === command).length;
const release = (page: Page) => page.evaluate(() => (window as unknown as { __release(): void }).__release());
const WRITES = ['adopt_sync_resume', 'resolve_sync_annotation', 'write_leased_reading_state',
  'acquire_sync_session', 'sync_provider_request', 'sync_provider_binary'];
const writes = async (page: Page) => (await calls(page)).map(c => c.command).filter(c => WRITES.includes(c));

const conflict = () => ({
  operations: [highlightOp(51, 'first note'), highlightOp(52, null)],
  highlights: [highlight('note before resolution')],
});
const positions = (cfi = POINT_CFI) => ({
  operations: [progress(61, LOCAL, LOCAL_CFI), progress(62, REMOTE, cfi), progress(63, REMOTE, null), progress(64, OTHER, 'nonsense')],
  observed: { [`${BOOK}/progress/${LOCAL}`]: uuid(61) },
});

const fixedPositions = (cfi = FIXED_REMOTE_CFI) => ({
  fixed: true,
  operations: [progress(61, LOCAL, FIXED_LOCAL_CFI), progress(62, REMOTE, cfi)]
    .map(operation => ({ ...operation, bookId: FIXED_BOOK })),
  observed: { [`${FIXED_BOOK}/progress/${LOCAL}`]: uuid(61) },
});

/** Start a settings lifecycle change, which dismisses every materialization flow. */
async function disconnectProvider(page: Page) {
  if (await page.getByRole('button', { name: 'Synchronization', exact: true }).getAttribute('aria-expanded') !== 'true') await page.getByRole('button', { name: 'Synchronization', exact: true }).click();
  await page.getByRole('button', { name: 'Disconnect', exact: true }).click();
  await expect.poll(() => count(page, 'disconnect_sync_provider')).toBe(1);
}

const bookRow = (page: Page) => page.getByRole('button', { name: /Minima Fixture/ }).first();
const resumePanel = (page: Page) => page.getByRole('region', { name: 'Resume position review' });
const annotationPanel = (page: Page) => page.getByRole('region', { name: 'Annotation review' });
const reader = (page: Page) => page.getByRole('button', { name: /(min left in chapter|End of chapter|Chapter time unavailable)/ });

async function expectPanelShape(panel: Locator) {
  await expect(panel).toBeFocused();
  await expect(panel).toHaveAttribute('tabindex', '-1');
  await expect(panel.getByRole('status')).toHaveCount(1);
  await expect(panel.locator('button button, button input, a button, button a, label button')).toHaveCount(0);
}
async function openAnnotation(page: Page) {
  await page.goto('/');
  if (await page.getByRole('button', { name: 'Synchronization', exact: true }).getAttribute('aria-expanded') !== 'true') await page.getByRole('button', { name: 'Synchronization', exact: true }).click();
  await page.getByRole('button', { name: 'Synchronized books' }).click();
  const trigger = page.getByRole('button', { name: 'Review annotation conflict' });
  await trigger.focus();
  await page.keyboard.press('Enter');
  await expectPanelShape(annotationPanel(page));
  return trigger;
}
async function openResume(page: Page) {
  await page.goto('/');
  await bookRow(page).focus();
  await page.keyboard.press('Enter');
  await expectPanelShape(resumePanel(page));
}
async function readingText(page: Page, text: string) {
  await expect.poll(async () => {
    for (const frame of page.frames()) {
      if (frame === page.mainFrame()) continue;
      try { if (await frame.getByText(text, { exact: true }).isVisible()) return true; } catch { /* replaced */ }
    }
    return false;
  }, { timeout: 15000 }).toBe(true);
}

test('annotation review lists complete facts without preselection and resolves by keyboard', async ({ page }) => {
  const requests = await installMock(page, conflict());
  await openAnnotation(page);
  const panel = annotationPanel(page);
  await expect(panel).toContainText('Journal revision 7');
  await expect(panel).toContainText(`Book heads: ${uuid(1)}`);
  await expect(panel).toContainText(`Highlight heads: ${uuid(51)}, ${uuid(52)}`);
  await expect(panel).toContainText('Declared metadata');
  await expect(panel).toContainText('never orders, ranks or selects');
  await expect(panel).toContainText('epubcfi(/6/2!/4/4,/1:0,/1:7)');
  await expect(panel).toContainText('Reading');
  await expect(panel).toContainText('first note');
  await expect(panel).toContainText(`Declared creation time: ${DECLARED}`);
  await expect(panel).toContainText('Declared creation time: none (deletion)');
  await expect(panel).toContainText('Causal parents: none');
  const alternatives = panel.locator('[data-operation]');
  await expect(alternatives).toHaveCount(2);
  await expect(alternatives.nth(0)).toHaveAttribute('data-operation', uuid(51));
  await expect(panel.locator('input:checked')).toHaveCount(0);
  await expect(panel.locator('textarea, input[type=text], [contenteditable]')).toHaveCount(0);
  const confirm = panel.getByRole('button', { name: 'Confirm resolution' });
  await expect(confirm).toBeDisabled();
  expect(await writes(page)).toEqual([]);

  await page.keyboard.press('Tab');
  await expect(panel.getByRole('radio').first()).toBeFocused();
  await page.keyboard.press('Space');
  await expect(confirm).toBeEnabled();
  // Each choice keeps its own facts behind a disclosure, which Tab passes on the way to the button.
  for (let step = 0; step < 4 && !(await confirm.evaluate(node => node === document.activeElement)); step += 1) await page.keyboard.press('Tab');
  await expect(confirm).toBeFocused();
  await expect(confirm).toHaveCSS('outline-style', 'solid');
  await page.keyboard.press('Enter');
  await expect(panel).toHaveCount(0);
  const catalog = page.getByRole('region', { name: 'Synchronized books' });
  await expect(catalog.getByRole('status').filter({ hasText: 'Annotation conflict resolved' })).toBeVisible();
  await expect(catalog).toBeFocused();
  const resolved = (await calls(page)).find(c => c.command === 'resolve_sync_annotation');
  expect(resolved?.input).toMatchObject({ reviewedHeads: [uuid(51), uuid(52)], revision: 7 });
  expect(await count(page, 'resolve_sync_annotation')).toBe(1);
  expect(await count(page, 'acquire_sync_session')).toBe(0);
  expect(requests).toEqual([]);

  // The reader reopens from the committed projection.
  await bookRow(page).click();
  await page.getByRole('button', { name: 'Reading controls', exact: true }).press('Enter');
  await page.getByRole('button', { name: 'Highlights', exact: true }).click();
  await expect(page.getByRole('textbox', { name: 'Personal note' })).toHaveValue('first note');
});

/** Each radio's label is the target: row-wide, one touch target high, the radio itself unchanged. */
async function expectRadioRows(page: Page, panel: Locator) {
  const native = await page.evaluate(() => {
    const probe = document.body.appendChild(Object.assign(document.createElement('input'), { type: 'radio' }));
    const { width, height } = probe.getBoundingClientRect();
    probe.remove();
    return { width, height, token: parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--minima-touch-target')) };
  });
  const radios = panel.getByRole('radio');
  expect(await radios.count()).toBeGreaterThan(0);
  for (const radio of await radios.all()) {
    const boxes = await radio.evaluate(el => {
      const box = (node: Element) => { const { width, height } = node.getBoundingClientRect(); return { width, height }; };
      return { radio: box(el), label: box(el.closest('label')!), row: box(el.closest('li')!) };
    });
    expect(boxes.label.height).toBeGreaterThanOrEqual(native.token);
    expect(Math.abs(boxes.label.width - boxes.row.width)).toBeLessThanOrEqual(1);
    expect(boxes.radio).toEqual({ width: native.width, height: native.height });
    await radio.locator('xpath=ancestor::label[1]').click({ position: { x: boxes.label.width - 2, y: boxes.label.height / 2 } });
    await expect(radio).toBeChecked();
  }
}

test('each review radio row is a full-width 48 px target and the radio keeps its box', async ({ page }) => {
  await installMock(page, conflict());
  await openAnnotation(page);
  await expectRadioRows(page, annotationPanel(page));
});

test('each resume radio row is a full-width 48 px target and the radio keeps its box', async ({ page }) => {
  await installMock(page, positions());
  await openResume(page);
  await expectRadioRows(page, resumePanel(page));
});

test('annotation Escape and Cancel write nothing and return focus to the trigger', async ({ page }) => {
  const requests = await installMock(page, conflict());
  const trigger = await openAnnotation(page);
  await page.keyboard.press('Escape');
  await expect(annotationPanel(page)).toHaveCount(0);
  await expect(trigger).toBeFocused();
  await expect(page.getByRole('region', { name: 'Synchronized books' }).getByRole('heading')).toBeVisible();
  await trigger.click();
  await annotationPanel(page).getByRole('button', { name: 'Cancel' }).click();
  await expect(trigger).toBeFocused();
  expect(await writes(page)).toEqual([]);
  expect(requests).toEqual([]);
});

test('a stale annotation review is refused and needs a fresh review', async ({ page }) => {
  await installMock(page, conflict());
  await openAnnotation(page);
  const panel = annotationPanel(page);
  await panel.getByRole('radio').first().check();
  await page.evaluate(operation =>
    (window as unknown as { __addOperation(o: unknown): void }).__addOperation(operation), highlightOp(53, 'third note'));
  await panel.getByRole('button', { name: 'Confirm resolution' }).click();
  await expect(panel.getByRole('status')).toHaveText('This review is out of date. Review again.');
  await expect(panel.getByRole('button', { name: 'Confirm resolution' })).toHaveCount(0);
  await expect(panel.getByRole('radio')).toHaveCount(0);
  expect(await count(page, 'resolve_sync_annotation')).toBe(0);
  await panel.getByRole('button', { name: 'Cancel' }).click();
  await page.getByRole('button', { name: 'Review annotation conflict' }).click();
  await expect(panel).toContainText('Journal revision 8');
  await expect(panel.locator('[data-operation]')).toHaveCount(3);
});

test('a failed resolution shows fixed copy only', async ({ page }) => {
  await installMock(page, { ...conflict(), resolveFailure: true });
  await openAnnotation(page);
  const panel = annotationPanel(page);
  await panel.getByRole('radio').first().check();
  await panel.getByRole('button', { name: 'Confirm resolution' }).click();
  await expect(panel.getByRole('status')).not.toHaveText('');
  await expect(panel.getByRole('button', { name: 'Confirm resolution' })).toHaveCount(0);
  await expect(page.locator('body')).not.toContainText(SENTINEL);
});

test('a removed record exposes no retained content or actions', async ({ page }) => {
  await installMock(page, { ...conflict(), ...{ removed: true } });
  await page.goto('/');
  if (await page.getByRole('button', { name: 'Synchronization', exact: true }).getAttribute('aria-expanded') !== 'true') await page.getByRole('button', { name: 'Synchronization', exact: true }).click();
  await page.getByRole('button', { name: 'Synchronized books' }).click();
  const catalog = page.getByRole('region', { name: 'Synchronized books' });
  await expect(catalog.locator('[data-catalog-row]')).toHaveCount(1);
  await expect(page.locator('body')).not.toContainText('first note');
  await expect(catalog.getByRole('button', { name: /annotation|resume|^open|download/i })).toHaveCount(0);
  await expect(bookRow(page).and(page.locator('.book'))).toHaveCount(0);
});

test('resume review lists device sessions, blocks opening and adopts a point CFI', async ({ page }) => {
  const requests = await installMock(page, positions());
  await openResume(page);
  const panel = resumePanel(page);
  await expect(panel).toContainText('Journal revision 7');
  await expect(panel).toContainText(`Device ${REMOTE}`);
  await expect(panel).toContainText(POINT_CFI);
  await expect(panel).toContainText(`Declared metadata, snapshot time: ${DECLARED}`);
  // The complete head set keeps the unusable head of the same device.
  await expect(panel).toContainText(`Head operations: ${uuid(62)}, ${uuid(63)}`);
  await expect(panel).not.toContainText(OTHER);
  await expect(panel).toContainText('This device (keep local)');
  await expect(panel.getByRole('radio')).toHaveCount(1);
  await expect(panel.locator('input:checked')).toHaveCount(0);
  await expect(reader(page)).toHaveCount(0);
  await expect(bookRow(page)).toBeDisabled();
  const confirm = panel.getByRole('button', { name: 'Adopt selected position' });
  await expect(confirm).toBeDisabled();
  expect(await writes(page)).toEqual([]);

  for (let step = 0; step < 3 && !(await panel.getByRole('radio').evaluate(node => node === document.activeElement)); step += 1) await page.keyboard.press('Tab');
  await expect(panel.getByRole('radio')).toBeFocused();
  await page.keyboard.press('Space');
  // Each choice keeps its own facts behind a disclosure, which Tab passes on the way to the button.
  for (let step = 0; step < 4 && !(await confirm.evaluate(node => node === document.activeElement)); step += 1) await page.keyboard.press('Tab');
  await expect(confirm).toBeFocused();
  await expect(confirm).toHaveCSS('outline-style', 'solid');
  await page.keyboard.press('Enter');
  await readingText(page, 'Another quiet page.');
  await expect(panel).toHaveCount(0);
  await expect(page.getByRole('region', { name: 'Reader' })).toBeFocused();
  expect(await count(page, 'adopt_sync_resume')).toBe(1);
  const adopt = (await calls(page)).find(c => c.command === 'adopt_sync_resume');
  expect(adopt?.input).toMatchObject({
    bookId: BOOK, revision: 7, deviceId: REMOTE, progressId: uuid(62),
    deviceHeads: [uuid(62), uuid(63)], cfi: POINT_CFI,
  });
  expect(await count(page, 'acquire_sync_session')).toBe(0);
  expect(requests).toEqual([]);
});

test('resume adoption resolves a real range CFI offline', async ({ page }) => {
  await installMock(page, positions(RANGE_CFI));
  await openResume(page);
  await resumePanel(page).getByRole('radio').check();
  await resumePanel(page).getByRole('button', { name: 'Adopt selected position' }).click();
  await expect(reader(page)).toBeVisible();
  expect(await count(page, 'adopt_sync_resume')).toBe(1);
});

for (const [name, cfi] of [
  ['outside the spine', 'epubcfi(/6/40!/4/4/1:0)'],
  ['with a missing DOM node', 'epubcfi(/6/4!/4/20/1:0)'],
  ['with an offset past the text', 'epubcfi(/6/4!/4/4/1:999)'],
  ['with a false assertion', 'epubcfi(/6/4!/4/4[nope]/1:0)'],
]) {
  test(`a locator ${name} is refused without fallback or fetch`, async ({ page }) => {
    const requests = await installMock(page, positions(cfi));
    await openResume(page);
    const panel = resumePanel(page);
    await panel.getByRole('radio').check();
    await panel.getByRole('button', { name: 'Adopt selected position' }).click();
    await expect(panel.getByRole('status')).toHaveText('This reading position cannot be opened.');
    await expect(panel.getByRole('radio')).toHaveCount(0);
    await expect(panel.getByRole('button', { name: 'Keep local position' })).toBeEnabled();
    await expect(reader(page)).toHaveCount(0);
    expect(await writes(page)).toEqual([]);
    expect(requests).toEqual([]);
  });
}

test('keep local opens the reader without adopting; Cancel and Escape write nothing', async ({ page }) => {
  const requests = await installMock(page, positions());
  await openResume(page);
  await page.keyboard.press('Escape');
  await expect(resumePanel(page)).toHaveCount(0);
  await expect(bookRow(page)).toBeFocused();
  await bookRow(page).click();
  await resumePanel(page).getByRole('button', { name: 'Cancel' }).click();
  await expect(bookRow(page)).toBeFocused();
  expect(await writes(page)).toEqual([]);
  await bookRow(page).click();
  await resumePanel(page).getByRole('button', { name: 'Keep local position' }).click();
  await readingText(page, 'Reading is the quiet beginning.');
  expect(await count(page, 'adopt_sync_resume')).toBe(0);
  expect(requests).toEqual([]);
});

test('a pending adoption disables duplicate confirmation and reports a refusal', async ({ page }) => {
  await installMock(page, { ...positions(), holdAdopt: true, adoptRefusal: 'stale-review' });
  await openResume(page);
  const panel = resumePanel(page);
  await panel.getByRole('radio').check();
  const confirm = panel.getByRole('button', { name: 'Adopt selected position' });
  await confirm.click();
  await expect.poll(() => count(page, 'adopt_sync_resume')).toBe(1);
  await expect(confirm).toBeDisabled();
  await release(page);
  await expect(panel.getByRole('status')).toHaveText('This review is out of date. Review again.');
  await expect(confirm).toHaveCount(0);
  await expect(reader(page)).toHaveCount(0);
  expect(await count(page, 'adopt_sync_resume')).toBe(1);
});

test('a rejected adoption shows fixed copy only', async ({ page }) => {
  await installMock(page, { ...positions(), adoptFailure: true });
  await openResume(page);
  const panel = resumePanel(page);
  await panel.getByRole('radio').check();
  await panel.getByRole('button', { name: 'Adopt selected position' }).click();
  await expect(panel.getByRole('button', { name: 'Adopt selected position' })).toHaveCount(0);
  await expect(panel.getByRole('status')).not.toHaveText('');
  await expect(page.locator('body')).not.toContainText(SENTINEL);
  await expect(reader(page)).toHaveCount(0);
});

for (const [name, dismiss] of [
  ['Cancel', (page: Page) => resumePanel(page).getByRole('button', { name: 'Cancel' }).click()],
  ['Escape', (page: Page) => resumePanel(page).press('Escape')],
] as const) {
  test(`a late validation after ${name} never adopts or reopens`, async ({ page }) => {
    await installMock(page, { ...positions(), holdBody: true });
    await openResume(page);
    const panel = resumePanel(page);
    await panel.getByRole('radio').check();
    await panel.getByRole('button', { name: 'Adopt selected position' }).click();
    await expect.poll(() => count(page, 'read_publication_v2')).toBe(1);
    await dismiss(page);
    await release(page);
    await expect.poll(() => count(page, 'release_book_lease')).toBe(2);
    await expect(panel).toHaveCount(0);
    await expect(reader(page)).toHaveCount(0);
    expect(await count(page, 'adopt_sync_resume')).toBe(0);
  });
}

test('a late validation after a settings change never adopts or reopens', async ({ page }) => {
  await installMock(page, { ...positions(), holdBody: true, connected: true });
  await openResume(page);
  const panel = resumePanel(page);
  await panel.getByRole('radio').check();
  await panel.getByRole('button', { name: 'Adopt selected position' }).click();
  await expect.poll(() => count(page, 'read_publication_v2')).toBe(1);
  await disconnectProvider(page);
  await release(page);
  await expect.poll(() => count(page, 'release_book_lease')).toBe(2);
  await expect(panel.getByRole('status')).toHaveText('Action cancelled. Nothing was committed.');
  await expect(reader(page)).toHaveCount(0);
  expect(await count(page, 'adopt_sync_resume')).toBe(0);
});

test('a settings change during annotation resolution shows a cancelled outcome', async ({ page }) => {
  await installMock(page, { ...conflict(), connected: true });
  await openAnnotation(page);
  const panel = annotationPanel(page);
  await panel.getByRole('radio').first().check();
  await page.evaluate(() =>
    (window as unknown as { __holdNext(c: string): void }).__holdNext('acquire_book_lease'));
  await panel.getByRole('button', { name: 'Confirm resolution' }).click();
  await disconnectProvider(page);
  await release(page);
  await expect(panel.getByRole('status')).toHaveText('Action cancelled. Nothing was committed.');
  await expect(panel.getByRole('button', { name: 'Cancel' })).toBeEnabled();
  expect(await count(page, 'resolve_sync_annotation')).toBe(0);
  await panel.getByRole('button', { name: 'Cancel' }).click();
  await expect(panel).toHaveCount(0);
});

test('fixed-layout resume adopts a bare spine locator and the reader restores it', async ({ page }) => {
  await installMock(page, fixedPositions());
  await openResume(page);
  await resumePanel(page).getByRole('radio').check();
  await resumePanel(page).getByRole('button', { name: 'Adopt selected position' }).click();
  await readingText(page, 'Fixed page two.');
  const adopt = (await calls(page)).find(c => c.command === 'adopt_sync_resume');
  expect(adopt?.input).toMatchObject({ cfi: FIXED_REMOTE_CFI });
});

test('fixed-layout keep local restores the local bare spine locator', async ({ page }) => {
  await installMock(page, fixedPositions());
  await openResume(page);
  await resumePanel(page).getByRole('button', { name: 'Keep local position' }).click();
  await readingText(page, 'Fixed page one.');
  expect(await count(page, 'adopt_sync_resume')).toBe(0);
});

test('one usable position opens the reader without a choice', async ({ page }) => {
  await installMock(page, { operations: [progress(61, LOCAL, LOCAL_CFI)] });
  await page.goto('/');
  await bookRow(page).click();
  await readingText(page, 'Reading is the quiet beginning.');
  await expect(resumePanel(page)).toHaveCount(0);
});

test('native mock answers local import and note file commands with typed shapes only', async ({ page }) => {
  await installMock(page);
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
