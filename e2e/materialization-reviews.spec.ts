/* SPDX-License-Identifier: MPL-2.0 */
import { test, expect, type Page, type Locator } from '@playwright/test';
import { closeSettings, closeSyncPanel, confirmDisconnect, openSyncPanel } from './support/sync-ui';
import { cardNotes } from './support/annotation';
import { LIBRARY, REVIEWS } from './support/names';
import { EINK_PAINTS, paintedBy, structuralViolations, textLayout, undersizedControls } from './support/dialog-checks';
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
const progress = (id: number, deviceId: string, cfi: string | null, parents: string[] = [], fraction?: number) => ({
  id: uuid(id), parents, kind: 'progress', bookId: BOOK, deviceId,
  value: { cfi, wordsPerMinute: 225, readAt: DECLARED, ...(fraction === undefined ? {} : { fraction }) },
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
  /** The device's own reading state: a saved locator (default), a row with a null locator, or no row at all. */
  localState?: 'cfi' | 'null-cfi' | 'absent';
  /** The stored appearance of the device. */
  appearance?: 'paper' | 'night' | 'eink';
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
  await page.addInitScript(({ options, encoded, book, metadata, localCfi, bookOperation, SENTINEL_TEXT }) => {
    const calls: { command: string; input?: unknown }[] = [];
    let revision = 7;
    const operations: unknown[] = [bookOperation, ...(options.operations ?? [])];
    // A removed publication has a tombstone over its book head, as native removal writes it.
    if (options.removed) {
      operations.push({ id: '00000000-0000-4000-8000-000000000900', kind: 'book', bookId: book,
        parents: [(bookOperation as { id: string }).id], value: null });
    }
    const initial = { id: book, cfi: localCfi, wordsPerMinute: 225, highlights: options.highlights ?? [] };
    // A progress value that carries a fraction belongs to a version 2 journal, whose book values and progress values are complete.
    const journalV2 = operations.some(operation => {
      const value = (operation as { value: Record<string, unknown> | null }).value;
      return value !== null && 'fraction' in value;
    });
    if (journalV2) {
      operations.forEach((operation, index) => {
        const op = operation as { kind: string; value: Record<string, unknown> | null };
        if (op.value === null) return;
        if (op.kind === 'progress') op.value = { ...op.value, fraction: op.value.fraction ?? null };
        if (op.kind === 'book') {
          operations[index] = { ...op, value: {
            subtitle: null, titleSort: op.value.title, authors: [{ name: op.value.author, sort: op.value.author }], published: null,
            series: null, seriesIndex: null, publisher: null, language: null, isbn10: null, isbn13: null, subjects: [], pages: null, ...op.value,
          } };
        }
      });
    }
    let state: typeof initial | null = options.localState === 'absent' ? null
      : { ...initial, cfi: options.localState === 'null-cfi' ? (null as unknown as string) : localCfi };
    const release: (() => void)[] = [];
    const hold = () => new Promise<void>(resolve => { release.push(resolve); });
    let held = options.holdBody === true;
    let heldCommand = '';
    let failedCommand = '';
    let provider = options.connected ? {
      kind: 'dropbox', destination: '/', verification: 'verified', active: true,
      appKey: 'key', webdavAuthMode: null, credentialPresent: false,
    } : null;
    if (options.appearance) localStorage.setItem('minima.appearance.v1', JSON.stringify({ appearance: options.appearance, followSystem: false }));
    const settings = () => ({ secureStorage: 'available', provider });
    Object.assign(window, {
      __holdNext: (command: string) => { heldCommand = command; },
      __failNext: (command: string) => { failedCommand = command; },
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
          if (command === failedCommand) { failedCommand = ''; throw new Error(SENTINEL_TEXT); }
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
                observed: options.observed ?? {}, journal: { version: journalV2 ? 2 : 1, operations },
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
            case 'read_reading_state_v2': return state === null ? null : structuredClone(state);
            case 'write_leased_reading_state':
              state = structuredClone((args.input as unknown as { state: typeof initial }).state);
              return { saved: true };
            case 'acquire_book_lease': return { kind: 'acquired', leaseId: '00000000-0000-4000-8000-0000000000ee' };
            case 'release_book_lease': return { released: true };
            case 'adopt_sync_resume': {
              if (options.holdAdopt) await hold();
              if (options.adoptFailure) throw new Error('SQLITE_SELECT_secret_provider_path');
              if (options.adoptRefusal) return { kind: 'refused', reason: options.adoptRefusal };
              state = { ...(state ?? initial), cfi: String(args.input?.cfi) };
              revision += 1;
              return { kind: 'applied', revision };
            }
            case 'resolve_sync_annotation': {
              if (options.resolveFailure) throw new Error('SQLITE_SELECT_secret_provider_path');
              const resolution = args.input?.resolution as { value: unknown };
              state = { ...(state ?? initial), highlights: resolution.value === null ? [] : [resolution.value] };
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
            // Object transfer and its cancel: nothing is on the remote in this spec.
            case 'upload_cover_object':
              return { status: 'no-thumbnail' };
            case 'download_cover_object':
              return { status: 'held' };
            case 'download_remote_object':
              return { status: 'missing' };
            case 'cancel_remote_download':
              return { status: 'not-running' };
            default: throw new Error('Unexpected command ' + command);
          }
        },
      },
    });
  }, { options, encoded: fixture.toString('base64'), book: bookId, metadata: METADATA,
    localCfi: options.fixed ? FIXED_LOCAL_CFI : LOCAL_CFI, bookOperation: { ...bookOp, bookId }, SENTINEL_TEXT: SENTINEL });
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
  await confirmDisconnect(page);
  await expect.poll(() => count(page, 'disconnect_sync_provider')).toBe(1);
}

const bookRow = (page: Page) => page.getByRole('button', { name: /Minima Fixture/ }).first();
const resumePanel = (page: Page) => page.getByRole('dialog', { name: REVIEWS.resumeHeading, exact: true });
const annotationPanel = (page: Page) => page.getByRole('dialog', { name: REVIEWS.resolveHighlightHeading, exact: true });
const dismissButton = (dialog: Locator) => dialog.getByRole('button', { name: REVIEWS.cancel, exact: true });
const usePosition = (dialog: Locator) => dialog.getByRole('button', { name: REVIEWS.useThisPosition, exact: true });
const keepPosition = (dialog: Locator) => dialog.getByRole('button', { name: REVIEWS.keepThisDevicePosition, exact: true });
const startFromBeginning = (dialog: Locator) => dialog.getByRole('button', { name: REVIEWS.startFromBeginning, exact: true });
const useVersion = (dialog: Locator) => dialog.getByRole('button', { name: REVIEWS.useThisVersion, exact: true });
const reader = (page: Page) => page.getByRole('button', { name: /(min left in chapter|End of chapter|Chapter time unavailable)/ });

/** A review is a labelled modal dialog (bible 6.7): modal, focus inside, one message line, no nested controls. */
async function expectPanelShape(panel: Locator) {
  await expect(panel).toBeVisible();
  expect(await panel.evaluate(node => node.matches(':modal'))).toBe(true);
  await expect(panel.locator(':focus')).toHaveCount(1);
  await expect(panel.getByRole('status')).toHaveCount(1);
  await expect(panel.locator('button button, button input, a button, button a, label button')).toHaveCount(0);
}
async function openAnnotation(page: Page, afterLoad?: () => Promise<void>) {
  await page.goto('/');
  await afterLoad?.();
  await openSyncPanel(page);
  await page.getByRole('button', { name: 'Synchronized books' }).click();
  const trigger = page.getByRole('button', { name: 'Review annotation conflict' });
  await trigger.focus();
  await page.keyboard.press('Enter');
  await expectPanelShape(annotationPanel(page));
  return trigger;
}
async function openResume(page: Page, afterLoad?: () => Promise<void>) {
  await page.goto('/');
  await afterLoad?.();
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
  // The identifiers stay behind the disclosure; what shows is the version and what it says.
  await expect(panel.getByRole('heading', { name: REVIEWS.resolveHighlightHeading })).toBeVisible();
  await expect(panel.getByText(`Highlight heads: ${uuid(51)}`).first()).toBeHidden();
  await expect(panel.getByRole('radio', { name: new RegExp(LIBRARY.annotationKeepVersion(1)) })).toBeVisible();
  await expect(panel.getByRole('radio', { name: new RegExp(LIBRARY.annotationDelete) })).toBeVisible();
  const alternatives = panel.locator('[data-operation]');
  await expect(alternatives).toHaveCount(2);
  await expect(alternatives.nth(0)).toHaveAttribute('data-operation', uuid(51));
  await expect(panel.locator('input:checked')).toHaveCount(0);
  await expect(panel.locator('textarea, input[type=text], [contenteditable]')).toHaveCount(0);
  const confirm = useVersion(panel);
  await expect(confirm).toBeDisabled();
  expect(await writes(page)).toEqual([]);

  // The dialog took the focus while it loaded, so the first choice is reached by keyboard from there.
  await panel.getByRole('radio').first().focus();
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
  await closeSyncPanel(page);
  await bookRow(page).click();
  await page.getByRole('button', { name: 'Reading controls', exact: true }).press('Enter');
  await page.getByRole('button', { name: 'Highlights', exact: true }).click();
  await expect(cardNotes(page)).toHaveText('first note');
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
  await dismissButton(annotationPanel(page)).click();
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
  await useVersion(panel).click();
  await expect(panel.getByRole('status')).toHaveText('This review is out of date. Review again.');
  await expect(useVersion(panel)).toHaveCount(0);
  await expect(panel.getByRole('radio')).toHaveCount(0);
  expect(await count(page, 'resolve_sync_annotation')).toBe(0);
  await dismissButton(panel).click();
  await page.getByRole('button', { name: 'Review annotation conflict' }).click();
  await expect(panel).toContainText('Journal revision 8');
  await expect(panel.locator('[data-operation]')).toHaveCount(3);
});

test('a failed resolution shows fixed copy only', async ({ page }) => {
  await installMock(page, { ...conflict(), resolveFailure: true });
  await openAnnotation(page);
  const panel = annotationPanel(page);
  await panel.getByRole('radio').first().check();
  await useVersion(panel).click();
  await expect(panel.getByRole('status')).not.toHaveText('');
  await expect(useVersion(panel)).toHaveCount(0);
  await expect(page.locator('body')).not.toContainText(SENTINEL);
});

test('a removed record exposes no retained content or actions', async ({ page }) => {
  await installMock(page, { ...conflict(), ...{ removed: true } });
  await page.goto('/');
  await openSyncPanel(page);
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
  await expect(panel.getByText(new RegExp('^' + LIBRARY.thisDevice)).first()).toBeVisible();
  await expect(panel.getByText(new RegExp('^' + LIBRARY.anotherDevice)).first()).toBeVisible();
  await expect(panel.getByText(`Position ${POINT_CFI}`)).toBeHidden();
  await expect(panel.getByRole('radio')).toHaveCount(1);
  await expect(panel.locator('input:checked')).toHaveCount(0);
  await expect(reader(page)).toHaveCount(0);
  await expect(bookRow(page)).toBeDisabled();
  const confirm = usePosition(panel);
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
  await usePosition(resumePanel(page)).click();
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
    await usePosition(panel).click();
    await expect(panel.getByRole('status')).toHaveText('This reading position cannot be opened.');
    await expect(panel.getByRole('radio')).toHaveCount(0);
    await expect(keepPosition(panel)).toBeEnabled();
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
  await dismissButton(resumePanel(page)).click();
  await expect(bookRow(page)).toBeFocused();
  expect(await writes(page)).toEqual([]);
  await bookRow(page).click();
  await keepPosition(resumePanel(page)).click();
  await readingText(page, 'Reading is the quiet beginning.');
  expect(await count(page, 'adopt_sync_resume')).toBe(0);
  expect(requests).toEqual([]);
});

test('a kept position is not asked about again, until the other device reads on', async ({ page }) => {
  await installMock(page, positions());
  await openResume(page);
  await keepPosition(resumePanel(page)).click();
  await expect(reader(page)).toBeVisible();

  // The same positions after a restart: the reader has already answered.
  await page.reload();
  await bookRow(page).click();
  await expect(reader(page)).toBeVisible();
  await expect(resumePanel(page)).toHaveCount(0);

  await page.reload();
  await expect(bookRow(page)).toBeVisible();
  await page.evaluate(operation => (window as unknown as { __addOperation(o: unknown): void }).__addOperation(operation),
    progress(65, REMOTE, POINT_CFI, [uuid(62), uuid(63)]));
  await bookRow(page).click();
  await expect(resumePanel(page)).toBeVisible();
});

test('a book read last on this device opens without a question', async ({ page }) => {
  const { operations, observed } = positions();
  const [here, ...elsewhere] = operations;
  await installMock(page, { observed, operations: [{ ...here, value: { ...here.value, readAt: '2099-01-01T00:00:00.000Z' } }, ...elsewhere] });
  await page.goto('/');
  await bookRow(page).click();
  await expect(reader(page)).toBeVisible();
  await expect(resumePanel(page)).toHaveCount(0);
});

test('a pending adoption disables duplicate confirmation and reports a refusal', async ({ page }) => {
  await installMock(page, { ...positions(), holdAdopt: true, adoptRefusal: 'stale-review' });
  await openResume(page);
  const panel = resumePanel(page);
  await panel.getByRole('radio').check();
  const confirm = usePosition(panel);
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
  await usePosition(panel).click();
  await expect(usePosition(panel)).toHaveCount(0);
  await expect(panel.getByRole('status')).not.toHaveText('');
  await expect(page.locator('body')).not.toContainText(SENTINEL);
  await expect(reader(page)).toHaveCount(0);
});

for (const [name, dismiss] of [
  ['Cancel', async (page: Page) => { await expect(dismissButton(resumePanel(page))).toBeDisabled(); }],
  ['Escape', (page: Page) => page.keyboard.press('Escape')],
] as const) {
  test(`${name} is held while the position is being checked, so a late check can neither be dismissed nor reopen the review`, async ({ page }) => {
    await installMock(page, { ...positions(), holdBody: true });
    await openResume(page);
    const panel = resumePanel(page);
    await panel.getByRole('radio').check();
    await usePosition(panel).click();
    await expect.poll(() => count(page, 'read_publication_v2')).toBe(1);
    await dismiss(page);
    await expect(panel).toBeVisible();
    await expect(dismissButton(panel)).toBeDisabled();
    await expect(usePosition(panel)).toBeDisabled();
    await expect(panel.getByRole('radio')).toBeDisabled();
    expect(await count(page, 'adopt_sync_resume')).toBe(0);
    await release(page);
    await readingText(page, 'Another quiet page.');
    await expect(panel).toHaveCount(0);
    expect(await count(page, 'adopt_sync_resume')).toBe(1);
  });
}

/**
 * A modal dialog keeps the page behind it inert, so a person cannot reach Settings while a check runs. The
 * application still guards that path (the gear stays enabled during an adoption), so it is driven here by
 * dispatching the click, which an inert element still receives, and the Settings page, which sits above the
 * dialog, is then used as a person would.
 */
async function openSettingsBehindModal(page: Page) {
  await page.getByRole('button', { name: 'Settings', exact: true }).dispatchEvent('click');
}

test('a late validation after a settings change never adopts or reopens', async ({ page }) => {
  await installMock(page, { ...positions(), holdBody: true, connected: true });
  await openResume(page);
  const panel = resumePanel(page);
  await panel.getByRole('radio').check();
  await usePosition(panel).click();
  await expect.poll(() => count(page, 'read_publication_v2')).toBe(1);
  await openSettingsBehindModal(page);
  await disconnectProvider(page);
  await release(page);
  await expect.poll(() => count(page, 'release_book_lease')).toBe(2);
  await closeSettings(page);
  await expect(panel.getByRole('status')).toHaveText('Action cancelled. Nothing was committed.');
  await expect(dismissButton(panel)).toBeEnabled();
  await expect(reader(page)).toHaveCount(0);
  expect(await count(page, 'adopt_sync_resume')).toBe(0);
});

test('a settings change during annotation resolution closes the dialog and commits nothing', async ({ page }) => {
  await installMock(page, { ...conflict(), connected: true });
  await openAnnotation(page);
  const panel = annotationPanel(page);
  await panel.getByRole('radio').first().check();
  await page.evaluate(() =>
    (window as unknown as { __holdNext(c: string): void }).__holdNext('acquire_book_lease'));
  await useVersion(panel).click();
  await expect(dismissButton(panel)).toBeDisabled();
  await openSettingsBehindModal(page);
  await disconnectProvider(page);
  await release(page);
  await openSyncPanel(page);
  await expect(panel).toHaveCount(0);
  await expect.poll(() => count(page, 'release_book_lease')).toBeGreaterThan(0);
  expect(await count(page, 'resolve_sync_annotation')).toBe(0);
});

test('fixed-layout resume adopts a bare spine locator and the reader restores it', async ({ page }) => {
  await installMock(page, fixedPositions());
  await openResume(page);
  await resumePanel(page).getByRole('radio').check();
  await usePosition(resumePanel(page)).click();
  await readingText(page, 'Fixed page two.');
  const adopt = (await calls(page)).find(c => c.command === 'adopt_sync_resume');
  expect(adopt?.input).toMatchObject({ cfi: FIXED_REMOTE_CFI });
});

test('fixed-layout keep local restores the local bare spine locator', async ({ page }) => {
  await installMock(page, fixedPositions());
  await openResume(page);
  await keepPosition(resumePanel(page)).click();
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

// ---- The resume offer (FR-26 to FR-29): who is asked, what the dialog says and what each choice writes. ----

const remoteOnly = (localState: 'absent' | 'null-cfi', fraction: number | undefined = 0.42) => ({
  operations: [progress(62, REMOTE, POINT_CFI, [], fraction)],
  localState,
});
const LOCAL_STATES = [
  ['no saved reading state', 'absent'],
  ['a saved reading state with a null locator', 'null-cfi'],
] as const;

for (const [name, localState] of LOCAL_STATES) {
  test(`the only position is another device's and this device has ${name}: a labelled modal dialog offers it, preselecting nothing`, async ({ page }) => {
    const requests = await installMock(page, remoteOnly(localState));
    await openResume(page);
    const dialog = resumePanel(page);
    await expect(dialog.getByRole('heading', { name: REVIEWS.resumeHeading })).toBeVisible();
    await expect(dialog.getByRole('radio')).toHaveCount(1);
    await expect(dialog.locator('input:checked')).toHaveCount(0);
    await expect(usePosition(dialog)).toBeDisabled();
    await expect(startFromBeginning(dialog)).toBeEnabled();
    await expect(keepPosition(dialog)).toHaveCount(0);
    // Nothing happened by itself: no adoption, no reader, no provider request.
    await expect(reader(page)).toHaveCount(0);
    expect(await count(page, 'adopt_sync_resume')).toBe(0);
    expect(await writes(page)).toEqual([]);
    expect(requests).toEqual([]);
  });

  test(`the only offered position is one 48 px radio row and its device is not numbered (${name})`, async ({ page }) => {
    await installMock(page, remoteOnly(localState));
    await openResume(page);
    const dialog = resumePanel(page);
    await expect(dialog.getByText(new RegExp('^' + LIBRARY.anotherDevice)).first()).toBeVisible();
    await expect(dialog.getByText(/^Device \d/).locator('visible=true')).toHaveCount(0);
    await expect(dialog.getByText(/\blocal\b/i).locator('visible=true')).toHaveCount(0);
    await expectRadioRows(page, dialog);
  });

  test(`Use this position adopts the offered locator through the unchanged request (${name})`, async ({ page }) => {
    const requests = await installMock(page, remoteOnly(localState));
    await openResume(page);
    const dialog = resumePanel(page);
    await dialog.getByRole('radio').check();
    await usePosition(dialog).click();
    await readingText(page, 'Another quiet page.');
    await expect(dialog).toHaveCount(0);
    const adopt = (await calls(page)).filter(c => c.command === 'adopt_sync_resume');
    expect(adopt).toHaveLength(1);
    expect(adopt[0].input).toMatchObject({
      bookId: BOOK, revision: 7, deviceId: REMOTE, progressId: uuid(62), deviceHeads: [uuid(62)], cfi: POINT_CFI,
    });
    // The fraction is presentation only: it never reaches the native request.
    expect(adopt[0].input).not.toHaveProperty('fraction');
    expect(requests).toEqual([]);
  });

  test(`Start from the beginning opens the book with no adoption write (${name})`, async ({ page }) => {
    const requests = await installMock(page, remoteOnly(localState));
    await openResume(page);
    await startFromBeginning(resumePanel(page)).click();
    await readingText(page, 'Reading is the quiet beginning.');
    await expect(resumePanel(page)).toHaveCount(0);
    expect(await count(page, 'adopt_sync_resume')).toBe(0);
    expect(await count(page, 'resolve_sync_annotation')).toBe(0);
    expect(requests).toEqual([]);
  });

  for (const how of ['Escape', 'Cancel'] as const) {
    test(`${how} on the offer changes no position, opens no book and returns the focus to the card (${name})`, async ({ page }) => {
      const requests = await installMock(page, remoteOnly(localState));
      await openResume(page);
      if (how === 'Escape') await page.keyboard.press('Escape');
      else await dismissButton(resumePanel(page)).click();
      await expect(resumePanel(page)).toHaveCount(0);
      await expect(bookRow(page)).toBeFocused();
      await expect(reader(page)).toHaveCount(0);
      expect(await writes(page)).toEqual([]);
      expect(requests).toEqual([]);
    });
  }
}

const NO_OFFER: readonly (readonly [string, Partial<MockOptions>])[] = [
  ['there is no position anywhere', { localState: 'absent', operations: [] }],
  ['the only position is this device\'s own', { localState: 'absent', operations: [progress(61, LOCAL, LOCAL_CFI)] }],
  ['the only remote locator is malformed', { localState: 'absent', operations: [progress(62, REMOTE, 'nonsense')] }],
  ['the only remote position has a null locator', { localState: 'absent', operations: [progress(62, REMOTE, null)] }],
  ['this device already has a saved locator and one remote position exists', { localState: 'cfi', operations: [progress(62, REMOTE, POINT_CFI)] }],
];
for (const [name, options] of NO_OFFER) {
  test(`the book opens with no dialog and no adoption when ${name}`, async ({ page }) => {
    const requests = await installMock(page, options);
    await page.goto('/');
    await bookRow(page).click();
    await readingText(page, 'Reading is the quiet beginning.');
    await expect(resumePanel(page)).toHaveCount(0);
    expect(await count(page, 'adopt_sync_resume')).toBe(0);
    expect(requests).toEqual([]);
  });
}

test('with several remote positions the dialog numbers the devices, shows the fraction or a fixed fallback and offers Start from the beginning', async ({ page }) => {
  await installMock(page, {
    localState: 'absent',
    operations: [progress(62, REMOTE, POINT_CFI, [], 0.42), progress(64, OTHER, RANGE_CFI)],
  });
  await openResume(page);
  const dialog = resumePanel(page);
  await expect(dialog.getByRole('radio')).toHaveCount(2);
  await expect(dialog.locator('input:checked')).toHaveCount(0);
  await expect(dialog.getByText(/^Device 1/).first()).toBeVisible();
  await expect(dialog.getByText(/^Device 2/).first()).toBeVisible();
  await expect(dialog.getByText(LIBRARY.positionThroughBook(42)).first()).toBeVisible();
  await expect(dialog.getByText(LIBRARY.positionSaved).first()).toBeVisible();
  await expect(startFromBeginning(dialog)).toBeVisible();
  await expect(keepPosition(dialog)).toHaveCount(0);
});

test('the identifiers, locators and heads stay behind a disclosure until it is opened', async ({ page }) => {
  await installMock(page, remoteOnly('absent'));
  await openResume(page);
  const dialog = resumePanel(page);
  const locator = dialog.getByText(`Position ${POINT_CFI}`);
  const heads = dialog.getByText(`Head operations: ${uuid(62)}`);
  await expect(locator).toBeHidden();
  await expect(heads).toBeHidden();
  await expect(dialog.getByText(REMOTE)).toBeHidden();
  await dialog.getByText('Technical details').click();
  await expect(locator).toBeVisible();
  await expect(heads).toBeVisible();
});

test('a pending adoption holds Escape, Cancel and a second confirmation, then keeps the message inside with the focus', async ({ page }) => {
  await installMock(page, { ...remoteOnly('absent'), holdAdopt: true, adoptRefusal: 'stale-review' });
  await openResume(page);
  const dialog = resumePanel(page);
  await dialog.getByRole('radio').check();
  await usePosition(dialog).click();
  await expect.poll(() => count(page, 'adopt_sync_resume')).toBe(1);
  await page.keyboard.press('Escape');
  await expect(dialog).toBeVisible();
  await expect(dismissButton(dialog)).toBeDisabled();
  await expect(startFromBeginning(dialog)).toBeDisabled();
  await usePosition(dialog).dispatchEvent('click');
  await release(page);
  await expect(dialog.getByRole('status')).toHaveText('This review is out of date. Review again.');
  await expect(dismissButton(dialog)).toBeFocused();
  expect(await count(page, 'adopt_sync_resume')).toBe(1);
  await dismissButton(dialog).click();
  await expect(bookRow(page)).toBeFocused();
  await expect(reader(page)).toHaveCount(0);
});

// ---- Appearances, text size, motion and focus of the review dialogs (NFR-02, NFR-06, NFR-07). ----

const APPEARANCES = ['paper', 'night', 'eink'] as const;
const DIALOGS = [
  ['resume', (page: Page, afterLoad?: () => Promise<void>) => openResume(page, afterLoad).then(() => resumePanel(page)), () => positions()],
  ['highlight', (page: Page, afterLoad?: () => Promise<void>) => openAnnotation(page, afterLoad).then(() => annotationPanel(page)), () => conflict()],
] as const;

for (const [name, open, options] of DIALOGS) {
  for (const appearance of APPEARANCES) {
    test(`the ${name} dialog fits a 390 px screen, names every control and keeps 48 px targets in ${appearance}`, async ({ page }) => {
      await page.setViewportSize({ width: 390, height: 844 });
      await installMock(page, { ...options(), appearance });
      const dialog = await open(page);
      await expect(page.locator('main')).toHaveAttribute('data-appearance', appearance);
      const box = (await dialog.boundingBox())!;
      expect(box.x).toBeGreaterThanOrEqual(0);
      expect(box.x + box.width).toBeLessThanOrEqual(390);
      expect(await structuralViolations(dialog)).toEqual([]);
      expect(await undersizedControls(dialog)).toEqual([]);
    });

    test(`the ${name} dialog shows a focus ring on the control a key reaches in ${appearance}`, async ({ page }) => {
      await installMock(page, { ...options(), appearance });
      const dialog = await open(page);
      for (let step = 0; step < 8 && !(await dismissButton(dialog).evaluate(node => node === document.activeElement)); step += 1) await page.keyboard.press('Tab');
      await expect(dismissButton(dialog)).toBeFocused();
      const ring = await dismissButton(dialog).evaluate(node => {
        const style = getComputedStyle(node);
        return { style: style.outlineStyle, width: parseFloat(style.outlineWidth) };
      });
      expect(ring.style).toBe('solid');
      expect(ring.width).toBeGreaterThanOrEqual(2);
    });
  }

  test(`the ${name} dialog paints only black and white with no shadow in E-ink`, async ({ page }) => {
    await installMock(page, { ...options(), appearance: 'eink' });
    const dialog = await open(page);
    const painted = await paintedBy(dialog);
    expect(painted.colours.filter(colour => !EINK_PAINTS.includes(colour))).toEqual([]);
    expect(painted.shadows).toEqual([]);
  });

  test(`the ${name} dialog keeps its text whole and its buttons reachable at 200% text size`, async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await installMock(page, options());
    const dialog = await open(page, async () => { await page.evaluate(() => { document.documentElement.style.fontSize = '32px'; }); });
    expect(await textLayout(dialog)).toEqual({ clipped: [], outside: [], pageOverflow: false });
    await dismissButton(dialog).scrollIntoViewIfNeeded();
    await expect(dismissButton(dialog)).toBeInViewport();
  });

  test(`the ${name} dialog runs no animation under reduced motion`, async ({ page }) => {
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await installMock(page, options());
    const dialog = await open(page);
    expect(await dialog.evaluate(node => node.getAnimations({ subtree: true }).length)).toBe(0);
  });
}

// ---- The highlight review dialog: loading, failure and a late result. ----

test('a loading highlight review is a dialog that can be cancelled, and its late result changes nothing', async ({ page }) => {
  const requests = await installMock(page, conflict());
  await page.goto('/');
  await openSyncPanel(page);
  await page.getByRole('button', { name: 'Synchronized books' }).click();
  const trigger = page.getByRole('button', { name: 'Review annotation conflict' });
  await page.evaluate(() => (window as unknown as { __holdNext(c: string): void }).__holdNext('read_sync_snapshot'));
  await trigger.click();
  const dialog = annotationPanel(page);
  await expect(dialog.getByRole('status')).toHaveText(LIBRARY.reviewLoading);
  await expect(useVersion(dialog)).toHaveCount(0);
  await page.keyboard.press('Escape');
  await expect(dialog).toHaveCount(0);
  await expect(trigger).toBeFocused();
  await release(page);
  await expect(dialog).toHaveCount(0);
  expect(await writes(page)).toEqual([]);
  expect(requests).toEqual([]);
});

test('a highlight review that cannot load says so inside the dialog with fixed copy and offers only Cancel', async ({ page }) => {
  await installMock(page, conflict());
  await page.goto('/');
  await openSyncPanel(page);
  await page.getByRole('button', { name: 'Synchronized books' }).click();
  await page.evaluate(() => (window as unknown as { __failNext(c: string): void }).__failNext('read_sync_snapshot'));
  await page.getByRole('button', { name: 'Review annotation conflict' }).click();
  const dialog = annotationPanel(page);
  // A failed read is shown as one of the closed fixed sentences, never as the thrown text.
  await expect(dialog.getByRole('status')).toHaveText(/\.$/);
  await expect(dialog.getByRole('status')).not.toHaveText(LIBRARY.reviewLoading);
  await expect(page.locator('body')).not.toContainText(SENTINEL);
  await expect(useVersion(dialog)).toHaveCount(0);
  await expect(dialog.getByRole('radio')).toHaveCount(0);
  await expect(dismissButton(dialog)).toBeEnabled();
  expect(await writes(page)).toEqual([]);
});

test('a pending highlight resolution holds Escape and Cancel, and a review needs an explicit choice before Use this version', async ({ page }) => {
  await installMock(page, conflict());
  await openAnnotation(page);
  const dialog = annotationPanel(page);
  await expect(dialog.locator('input:checked')).toHaveCount(0);
  await expect(useVersion(dialog)).toBeDisabled();
  await dialog.getByRole('radio').first().check();
  await expect(useVersion(dialog)).toBeEnabled();
  await page.evaluate(() => (window as unknown as { __holdNext(c: string): void }).__holdNext('acquire_book_lease'));
  await useVersion(dialog).click();
  await expect(dismissButton(dialog)).toBeDisabled();
  // The button that was pressed is disabled now, so Chromium drops the focus to the body at the next frame. The
  // key is sent after that frame so the outcome does not depend on how fast the page is.
  await page.evaluate(() => new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
  await page.keyboard.press('Escape');
  await expect(dialog).toBeVisible();
  await release(page);
  await expect(dialog).toHaveCount(0);
  expect(await count(page, 'resolve_sync_annotation')).toBe(1);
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
