/* SPDX-License-Identifier: MPL-2.0 */
import { expect, test, type Page } from '@playwright/test';
import { strToU8, zipSync } from 'fflate';

/** A link from an exported note opens its book at the highlight (spec OBS-017), over a native mock. */
const page = (title: string, text: string) =>
  strToU8(`<html xmlns="http://www.w3.org/1999/xhtml"><head><title>${title}</title></head><body><h1>${title}</h1><p>${text}</p></body></html>`);
const FIXTURE = Buffer.from(zipSync({
  mimetype: [strToU8('application/epub+zip'), { level: 0 }],
  'META-INF/container.xml': strToU8('<container xmlns="urn:oasis:names:tc:opendocument:xmlns:container" version="1.0"><rootfiles><rootfile full-path="book.opf" media-type="application/oebps-package+xml"/></rootfiles></container>'),
  'book.opf': strToU8('<package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="id"><metadata xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:identifier id="id">urn:uuid:minima-link</dc:identifier><dc:title>Linked</dc:title><dc:language>en</dc:language><meta property="dcterms:modified">2026-01-01T00:00:00Z</meta></metadata><manifest><item id="nav" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav"/><item id="one" href="one.xhtml" media-type="application/xhtml+xml"/><item id="two" href="two.xhtml" media-type="application/xhtml+xml"/></manifest><spine><itemref idref="one"/><itemref idref="two"/></spine></package>'),
  'nav.xhtml': strToU8('<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops"><head><title>Contents</title></head><body><nav epub:type="toc"><ol><li><a href="one.xhtml">Chapter 1</a></li><li><a href="two.xhtml">Chapter 2</a></li></ol></nav></body></html>'),
  'one.xhtml': page('Chapter 1', 'Reading is the quiet beginning.'),
  'two.xhtml': page('Chapter 2', 'Another quiet page.'),
}));

const LINKED = 'a'.repeat(64);
const OTHER = 'b'.repeat(64);
const HIGHLIGHT = '00000000-0000-4000-8000-000000000040';
const GONE = '00000000-0000-4000-8000-000000000041';

interface Link { bookId: string; highlightId: string }

async function start(page: Page, link: Link | null) {
  await page.addInitScript(({ link, fixture, books, linked, highlight }) => {
    let waiting = link;
    const highlights = [{ id: highlight, cfi: 'epubcfi(/6/4!/4/4,/1:0,/1:19)', section: 1, chapter: 'Chapter 2', offset: 9,
      text: 'Another quiet page.', note: '', createdAt: '2026-01-01T00:00:00.000Z' }];
    Object.assign(window, {
      isTauri: true,
      __open: (next: Link) => { waiting = next; window.dispatchEvent(new Event('minima-highlight-link')); },
      __TAURI_INTERNALS__: {
        transformCallback: () => 0,
        invoke: async (command: string, args: Record<string, any> = {}) => {
          switch (command) {
            case 'take_highlight_link': { const taken = waiting; waiting = null; return taken; }
            case 'list_library': return books;
            case 'list_reading_marks': return { items: [] };
            case 'supports_obsidian_file_export': return false;
            case 'read_sync_settings': return { secureStorage: 'available', provider: null };
            case 'read_publication_v2': return Uint8Array.from(atob(fixture), c => c.charCodeAt(0)).buffer;
            case 'read_reading_state_v2':
              return { id: args.input.bookId, cfi: null, highlights: args.input.bookId === linked ? highlights : [], wordsPerMinute: 225 };
            case 'acquire_book_lease': return { kind: 'acquired', leaseId: '00000000-0000-4000-8000-000000000001' };
            case 'release_book_lease': return { released: true };
            case 'write_leased_reading_state': return { saved: true };
            case 'backfill_catalog_metadata': return { updated: 0, remaining: 0, failed: 0 };
            default: throw new Error('Unexpected native command: ' + command);
          }
        },
      },
    });
  }, {
    link, fixture: FIXTURE.toString('base64'), linked: LINKED, highlight: HIGHLIGHT,
    books: [LINKED, OTHER].map(id => ({ id, title: id === LINKED ? 'Linked' : 'Other', author: 'Author', filename: 'x.epub' })),
  });
  await page.goto('/');
}

const open = (page: Page, link: Link) => page.evaluate(link => (window as unknown as { __open(link: Link): void }).__open(link), link);
const reader = (page: Page) => page.getByRole('region', { name: 'Reader' });
/** The heading in view: each chapter of the fixture is a page of its own. */
const expectChapter = (page: Page, title: string) =>
  expect.poll(async () => {
    const inView = page.frames().slice(1).map(frame => frame.getByRole('heading', { name: title }).evaluateAll(headings =>
      headings.some(heading => {
        const x = heading.getBoundingClientRect().left + window.frameElement!.getBoundingClientRect().left;
        return x >= 0 && x < window.parent.innerWidth;
      })).catch(() => false)); // a frame goes away when its chapter does
    return (await Promise.all(inView)).includes(true);
  }).toBe(true);

test('a link that starts the application opens the book at the highlight', async ({ page }) => {
  await start(page, { bookId: LINKED, highlightId: HIGHLIGHT });
  await expect(reader(page)).toBeVisible();
  await expectChapter(page, 'Chapter 2');
});

test('a link moves the open book, or takes the place of another one', async ({ page }) => {
  await start(page, null);
  await page.getByRole('button', { name: /^Other/ }).first().click();
  await expect(reader(page)).toBeVisible();
  await expectChapter(page, 'Chapter 1');
  await open(page, { bookId: LINKED, highlightId: GONE });
  await expect(page.getByText('This highlight is no longer in the book.')).toBeVisible();
  await expectChapter(page, 'Chapter 1');
  await open(page, { bookId: LINKED, highlightId: HIGHLIGHT });
  await expectChapter(page, 'Chapter 2');
  await expect(page.getByText('This highlight is no longer in the book.')).toHaveCount(0);
});

test('a link to a book that is not here says so in the library', async ({ page }) => {
  await start(page, { bookId: 'c'.repeat(64), highlightId: HIGHLIGHT });
  await expect(page.getByRole('alert')).toContainText('The book of this link isn’t on this device.');
  await expect(reader(page)).toHaveCount(0);
});

test('a link waits while the details of a book are being typed', async ({ page }) => {
  await start(page, null);
  await page.getByRole('button', { name: 'Book actions', includeHidden: true }).first().focus();
  await page.keyboard.press('Enter');
  await page.getByRole('button', { name: 'Edit details…' }).click();
  await open(page, { bookId: LINKED, highlightId: HIGHLIGHT });
  const form = page.getByRole('dialog', { name: 'Edit details' });
  await expect(form).toBeVisible();
  await expect(reader(page)).toHaveCount(0);
  await page.keyboard.press('Escape');
  await expect(reader(page)).toBeVisible();
});
