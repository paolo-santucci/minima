/* SPDX-License-Identifier: MPL-2.0 */
import { test, expect, type Page } from '@playwright/test';
import { createHash } from 'node:crypto';
import { zipSync, strToU8 } from 'fflate';

/**
 * Progress and finished marks on library covers (bible §6.6), and the fraction recorded while
 * reading. The native side is a fake `__TAURI_INTERNALS__`: it proves the frontend only.
 */

const paragraphs = Array.from({ length: 80 }, (_, index) =>
  '<p>Paragraph ' + index + '. A quiet page holds a few plain words, and then a few more of them.</p>').join('');
const FIXTURE = Buffer.from(zipSync({
  mimetype: [strToU8('application/epub+zip'), { level: 0 }],
  'META-INF/container.xml': strToU8('<container xmlns="urn:oasis:names:tc:opendocument:xmlns:container" version="1.0"><rootfiles><rootfile full-path="book.opf" media-type="application/oebps-package+xml"/></rootfiles></container>'),
  'book.opf': strToU8('<package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="id"><metadata xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:identifier id="id">urn:uuid:minima-marks</dc:identifier><dc:title>Alpha</dc:title><dc:language>en</dc:language><meta property="dcterms:modified">2026-01-01T00:00:00Z</meta></metadata><manifest><item id="nav" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav"/><item id="one" href="one.xhtml" media-type="application/xhtml+xml"/></manifest><spine><itemref idref="one"/></spine></package>'),
  'nav.xhtml': strToU8('<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops"><head><title>Contents</title></head><body><nav epub:type="toc"><ol><li><a href="one.xhtml">Chapter 1</a></li></ol></nav></body></html>'),
  'one.xhtml': strToU8('<html xmlns="http://www.w3.org/1999/xhtml"><head><title>One</title></head><body><h1>Chapter 1</h1>' + paragraphs + '</body></html>'),
}));
const ALPHA = createHash('sha256').update(FIXTURE).digest('hex');
const id = (index: number) => String(index).padStart(64, '0');

const row = (bookId: string, title: string, year: number, series: string | null = null, seriesIndex: number | null = null) => ({
  id: bookId, title, author: 'Test Author', filename: title + '.epub', titleSort: title,
  authors: [{ name: 'Test Author', sort: 'Author, Test' }], published: year + '-01-01', series, seriesIndex, language: 'en',
});
/** Grouped by author and sorted by date: Alpha, Bravo and the folder fill the first row. */
const BOOKS = [
  row(ALPHA, 'Alpha', 2001), row(id(2), 'Bravo', 2002),
  row(id(3), 'Saga One', 2003, 'Saga', 1), row(id(4), 'Saga Two', 2004, 'Saga', 2),
  row(id(5), 'Charlie', 2005), row(id(6), 'Delta', 2006),
];

const reading = (bookId: string, fraction: number | null) => ({ bookId, positioned: true, fraction, highlights: 0 });
/** Alpha 42%, Bravo finished at 0.8, Saga One 10%, Saga Two finished, Charlie none, Delta 0. */
const MARKS = [reading(ALPHA, 0.42), reading(id(2), 0.8), reading(id(3), 0.1), reading(id(5), null), reading(id(6), 0)];
const FINISHED = [id(2), id(4)];

interface Mock {
  unknown: string[];
  saved: { cfi: string | null; fraction?: number }[];
  /** The `list_reading_marks` calls still waiting, when held. */
  pending: { resolve(rows: unknown): void; reject(): void }[];
  held: boolean;
}
declare global { interface Window { __marks: Mock } }

async function install(page: Page, options: { held?: boolean; state?: { cfi: string; fraction: number } } = {}) {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.addInitScript(({ options, books, marks, finished, fixture, alpha }) => {
    const mock: Window['__marks'] = { unknown: [], saved: [], pending: [], held: options.held ?? false };
    const document_ = JSON.stringify({
      version: 1,
      deviceId: '00000000-0000-4000-8000-000000000010',
      observed: {},
      journal: {
        version: 2,
        operations: finished.map((bookId, index) => ({
          kind: 'finished', id: '00000000-0000-4000-8000-' + String(index + 1).padStart(12, '0'),
          bookId, parents: [], value: { finishedAt: '2026-02-03T04:05:06.000Z' },
        })),
      },
    });
    const invoke = async (command: string, args: any = {}): Promise<unknown> => {
      switch (command) {
        case 'list_library': return books;
        case 'list_reading_marks':
          if (!mock.held) return { items: marks };
          return new Promise((resolve, reject) => {
            mock.pending.push({ resolve: items => resolve({ items }), reject: () => reject({ code: 'storage-error' }) });
          });
        case 'backfill_catalog_metadata': return { updated: 0, remaining: 0, failed: 0 };
        case 'supports_obsidian_file_export': return false;
        case 'read_sync_settings': return { secureStorage: 'available', provider: null };
        case 'read_sync_snapshot': return { revision: 1, pending: null, document: document_ };
        case 'list_materialization_catalog': return { revision: 1, pendingCapture: false, items: [] };
        case 'read_cover_thumbnail':
        case 'write_cover_thumbnail': return null;
        case 'read_reading_state_v2':
          return options.state ? { id: alpha, highlights: [], wordsPerMinute: 225, ...options.state } : null;
        case 'acquire_book_lease': return { kind: 'acquired', leaseId: '00000000-0000-4000-8000-0000000000ee' };
        case 'release_book_lease': return { released: true };
        case 'read_publication':
        case 'read_publication_v2': return Uint8Array.from(atob(fixture), char => char.charCodeAt(0)).buffer;
        case 'write_leased_reading_state':
          mock.saved.push(structuredClone((args.input ?? args).state));
          return { saved: true };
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
        default:
          mock.unknown.push(command);
          throw new Error('Unexpected native command: ' + command);
      }
    };
    Object.assign(window, { isTauri: true, __marks: mock, __TAURI_INTERNALS__: { invoke, transformCallback: () => 0 } });
  }, { options, books: BOOKS, marks: MARKS, finished: FINISHED, fixture: FIXTURE.toString('base64'), alpha: ALPHA });
  await page.goto('/');
  await expect(page.getByRole('list', { name: 'Library' }).locator('.book')).toHaveCount(5);
}

const card = (page: Page, title: string) =>
  page.locator('.library-row .book:not(.series-card)').filter({ has: page.locator('strong', { hasText: title }) });
const folderCard = (page: Page) => page.locator('.series-card');
const folder = (page: Page) => page.locator('dialog.series-folder');
const back = async (page: Page) => {
  await page.getByRole('button', { name: 'Reading controls' }).focus();
  await page.keyboard.press('Enter');
  await page.getByRole('button', { name: 'Library', exact: true }).click();
  await expect(card(page, 'Alpha')).toBeVisible();
};

test.afterEach(async ({ page }) => {
  expect(await page.evaluate(() => window.__marks.unknown)).toEqual([]);
});

test('progress draws a bar and names it; none and zero draw nothing', async ({ page }) => {
  await install(page);
  await expect(card(page, 'Alpha')).toHaveAccessibleName(/42% read/);
  const share = await card(page, 'Alpha').locator('.read-bar').evaluate(bar =>
    bar.firstElementChild!.getBoundingClientRect().width / bar.getBoundingClientRect().width);
  expect(share).toBeCloseTo(0.42, 2);
  for (const title of ['Charlie', 'Delta']) {
    await expect(card(page, title).locator('.read-bar, .read-disc')).toHaveCount(0);
    await expect(card(page, title)).not.toHaveAccessibleName(/read|finished/);
  }
});

test('finished draws a disc in the leading bottom corner and no bar, also right to left', async ({ page }) => {
  await install(page);
  const bravo = card(page, 'Bravo');
  await expect(bravo).toHaveAccessibleName(/finished/);
  await expect(bravo).not.toHaveAccessibleName(/% read/);
  await expect(bravo.locator('.read-bar')).toHaveCount(0);
  for (const direction of ['ltr', 'rtl']) {
    await page.evaluate(value => { document.documentElement.dir = value; }, direction);
    const disc = (await bravo.locator('.read-disc').boundingBox())!;
    const cover = (await bravo.locator('.cover').boundingBox())!;
    expect(disc.width).toBeCloseTo(28, 0);
    const leading = direction === 'ltr' ? disc.x - cover.x : cover.x + cover.width - disc.x - disc.width;
    expect(leading).toBeCloseTo(6, 0);
    expect(cover.y + cover.height - disc.y - disc.height).toBeCloseTo(6, 0);
  }
});

test('the folder card has no mark, its books do, and no number is drawn', async ({ page }) => {
  await install(page);
  await expect(card(page, 'Alpha')).toHaveAccessibleName(/42% read/);
  await expect(folderCard(page).locator('.read-bar, .read-disc')).toHaveCount(0);
  await expect(folderCard(page)).not.toHaveAccessibleName(/read|finished/);
  await folderCard(page).click();
  await expect(folder(page).locator('.book').filter({ hasText: 'Saga One' })).toHaveAccessibleName(/10% read/);
  await expect(folder(page).locator('.book').filter({ hasText: 'Saga Two' })).toHaveAccessibleName(/finished/);
  await expect(folder(page).locator('.read-bar')).toHaveCount(1);
  await expect(folder(page).locator('.read-disc')).toHaveCount(1);
  const drawn = await page.locator('main').evaluate(root => [...root.querySelectorAll('*')]
    .filter(element => [...element.childNodes].some(node => node.nodeType === 3 && /%|\bread\b|finished/.test(node.textContent ?? '')))
    .filter(element => element.getBoundingClientRect().width > 1).length);
  expect(drawn).toBe(0);
});

test('a held or rejected marks source blocks nothing; the previous map stays and older replies lose', async ({ page }) => {
  await install(page, { held: true });
  const pending = () => page.evaluate(() => window.__marks.pending.length);
  await expect.poll(pending).toBeGreaterThan(0);
  await expect(page.locator('.read-bar')).toHaveCount(0);
  await card(page, 'Alpha').click();
  await expect(page.locator('section.reader')).toBeVisible();
  await back(page);
  await expect.poll(pending).toBeGreaterThan(1);
  const rows = (fraction: number) => [reading(ALPHA, fraction)];
  await page.evaluate(([newest, older]) => {
    const calls = window.__marks.pending.splice(0);
    calls.pop()!.resolve(newest);
    for (const call of calls) call.resolve(older);
  }, [rows(0.42), rows(0.9)]);
  await expect(card(page, 'Alpha')).toHaveAccessibleName(/42% read/);
  await card(page, 'Alpha').click();
  await back(page);
  await expect.poll(pending).toBeGreaterThan(0);
  await page.evaluate(() => { for (const call of window.__marks.pending.splice(0)) call.reject(); });
  await card(page, 'Charlie').scrollIntoViewIfNeeded();
  await expect(card(page, 'Alpha')).toHaveAccessibleName(/42% read/);
  await expect(page.getByRole('alert')).toHaveCount(0);
});

test('the saved state carries the fraction rounded to three decimals', async ({ page }) => {
  await install(page);
  await card(page, 'Alpha').click();
  await expect.poll(() => page.evaluate(() => window.__marks.saved.length)).toBeGreaterThan(0);
  const fraction = await page.evaluate(() => window.__marks.saved.at(-1)!.fraction!);
  expect(fraction).toBeGreaterThan(0);
  expect(fraction).toBeLessThanOrEqual(1);
  expect(Math.round(fraction * 1000) / 1000).toBe(fraction);
});

test('the stored fraction is kept while the resume fallback is active', async ({ page }) => {
  const cfi = 'epubcfi(/6/998!/4/2/1:0)';
  await install(page, { state: { cfi, fraction: 0.25 } });
  await card(page, 'Alpha').click();
  await expect.poll(() => page.evaluate(() => window.__marks.saved.length)).toBeGreaterThan(0);
  expect(await page.evaluate(() => window.__marks.saved.map(state => [state.cfi, state.fraction])))
    .toEqual(expect.arrayContaining([[cfi, 0.25]]));
  expect(await page.evaluate(() => window.__marks.saved.every(state => state.fraction === 0.25))).toBe(true);
});

test('titles stay aligned across a row with a bar, a disc and a folder card', async ({ page }) => {
  await install(page);
  await expect(card(page, 'Bravo').locator('.read-disc')).toHaveCount(1);
  const top = async (selector: ReturnType<typeof card>) => (await selector.locator('strong').boundingBox())!.y;
  const first = await top(card(page, 'Alpha'));
  // Fractional column widths leave hundredths of a pixel; under half a pixel is the same row line.
  expect(await top(card(page, 'Bravo'))).toBeCloseTo(first, 0);
  expect(await top(folderCard(page))).toBeCloseTo(first, 0);
  expect(await top(card(page, 'Delta'))).toBeCloseTo(await top(card(page, 'Charlie')), 0);
});

for (const appearance of ['paper', 'night', 'eink']) {
  test('bar and disc use the ' + appearance + ' tokens with enough contrast', async ({ page }) => {
    await page.addInitScript(value => localStorage.setItem('minima.appearance.v1', JSON.stringify({ appearance: value })), appearance);
    await install(page);
    await expect(card(page, 'Bravo').locator('.read-disc')).toHaveCount(1);
    const colours = await page.locator('main').evaluate(main => {
      const read = (selector: string, pseudo?: string) => getComputedStyle(main.querySelector(selector)!, pseudo);
      return {
        sheet: getComputedStyle(main).backgroundColor,
        track: read('.read-bar').backgroundColor,
        line: read('.read-bar', '::before').backgroundColor,
        fill: read('.read-bar > i').backgroundColor,
        disc: read('.read-disc').backgroundColor,
        edge: read('.read-disc').borderTopColor,
        check: read('.read-disc').color,
      };
    });
    const luminance = (colour: string) => {
      const [r, g, b] = colour.match(/[\d.]+/g)!.slice(0, 3).map(Number)
        .map(v => v / 255).map(v => v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4);
      return 0.2126 * r + 0.7152 * g + 0.0722 * b;
    };
    const contrast = (a: string, b: string) => {
      const [low, high] = [luminance(a), luminance(b)].sort((x, y) => x - y);
      return (high + 0.05) / (low + 0.05);
    };
    expect(contrast(colours.fill, colours.sheet)).toBeGreaterThanOrEqual(3);
    expect(contrast(colours.check, colours.disc)).toBeGreaterThanOrEqual(3);
    if (appearance !== 'eink') return;
    const painted = Object.values(colours).filter(colour => colour !== 'rgba(0, 0, 0, 0)');
    for (const colour of painted) expect(['rgb(0, 0, 0)', 'rgb(255, 255, 255)']).toContain(colour);
    expect(colours.track).toBe('rgba(0, 0, 0, 0)');
    expect(colours.line).toBe('rgb(0, 0, 0)');
  });
}
