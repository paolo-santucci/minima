// SPDX-License-Identifier: MPL-2.0
// Makes seed/<locale>.json: the sample library of the store screenshots. The books are
// public-domain texts, the covers are drawn here, and the reading state of the main book is made
// by the application itself, in its browser preview: `npm run build && npx vite preview`, then
// `node store-assets/capture/make_seed.mjs`. seed.py turns the JSON into the app's database.
import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { zipSync, strToU8 } from 'fflate';
const { chromium } = createRequire(import.meta.url)('playwright');

const here = new URL('.', import.meta.url).pathname;
const esc = text => text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

function italianChapters() {
  return readFileSync(here + 'books/i-promessi-sposi.txt', 'utf8').split(/^# /m).slice(1).map(part => {
    const [title, ...paragraphs] = part.trim().split('\n');
    return { title, paragraphs: paragraphs.map(esc) };
  });
}

/** Gutenberg-style plain text: straight quotes and _emphasis_ become typographic ones. */
function englishChapters() {
  const typeset = text => esc(text.replace(/\s*\n\s*/g, ' ').trim())
    .replace(/(^|[\s(\[—_]|--)&quot;/g, '$1“').replace(/&quot;/g, '”')
    .replace(/(^|[\s(“—])'/g, '$1‘').replace(/'/g, '’').replace(/--/g, '—')
    .replace(/_([^_]+)_/g, '<em>$1</em>');
  return readFileSync(here + 'books/pride-and-prejudice.txt', 'utf8').split(/^(?=Chapter \d+$)/m).slice(1).map(part => {
    const [title, ...paragraphs] = part.trim().split(/\n\s*\n/);
    return { title: title.trim(), paragraphs: paragraphs.filter(p => p.trim()).map(typeset) };
  });
}

const LIBRARY = {
  'it-IT': {
    main: 2, chapters: italianChapters,
    marks: [
      { chapter: 0, find: 'Or bene', note: 'La frase da cui parte tutto.' },
      { chapter: 0, find: 'cuor di leone', note: '' },
      { chapter: 3, find: 'Il sole non era', note: 'Rileggere: la luce prima dell’incontro.' },
      { chapter: 7, find: 'Carneade', note: '' },
    ],
    books: [
      ['Adelchi', 'Alessandro Manzoni', '1822', '#3B5068', 0.64],
      ['Fermo e Lucia', 'Alessandro Manzoni', '1823', '#2F5D5A'],
      ['I promessi sposi', 'Alessandro Manzoni', '1840', '#6B2B2B'],
      ['Il conte di Carmagnola', 'Alessandro Manzoni', '1820', '#8A5A2B', 0.88],
      ['Inni sacri', 'Alessandro Manzoni', '1815', '#5A3B5E'],
      ['Storia della colonna infame', 'Alessandro Manzoni', '1842', '#5B5A3C'],
      ['Il fu Mattia Pascal', 'Luigi Pirandello', '1904', '#28486A', 0.31],
      ['L’esclusa', 'Luigi Pirandello', '1901', '#465A3A', 1],
      ['I vecchi e i giovani', 'Luigi Pirandello', '1913', '#7A3F35'],
      ['Novelle per un anno', 'Luigi Pirandello', '1922', '#2F5D5A', 0.12],
      ['Uno, nessuno e centomila', 'Luigi Pirandello', '1926', '#84632A'],
      ['Quaderni di Serafino Gubbio operatore', 'Luigi Pirandello', '1925', '#4B3A2F'],
      ['Storia di una capinera', 'Giovanni Verga', '1871', '#5A3B5E'],
      ['Vita dei campi', 'Giovanni Verga', '1880', '#465A3A', 0.47],
      ['I Malavoglia', 'Giovanni Verga', '1881', '#24506B', 0.73],
      ['Novelle rusticane', 'Giovanni Verga', '1883', '#8A5A2B'],
      ['Cavalleria rusticana', 'Giovanni Verga', '1884', '#6B2B2B'],
      ['Mastro-don Gesualdo', 'Giovanni Verga', '1889', '#4B3A2F'],
    ],
  },
  'en-US': {
    main: 1, chapters: englishChapters,
    marks: [
      { chapter: 0, sentence: /I have a high respect for your nerves\. They are my old friends\./, find: 'I have a high respect for your nerves', note: 'Mr. Bennet at his driest.' },
      { chapter: 2, find: 'She is tolerable', sentence: /She is tolerable, but not handsome enough to tempt me/, note: '' },
      { chapter: 4, find: 'easily forgive', note: 'Pride and prejudice, in one line.' },
      { chapter: 5, find: 'Happiness in marriage', sentence: /Happiness in marriage is entirely a matter of chance\./, note: '' },
    ],
    books: [
      ['Sense and Sensibility', 'Jane Austen', '1811', '#3B5068', 0.64],
      ['Pride and Prejudice', 'Jane Austen', '1813', '#6B2B2B'],
      ['Mansfield Park', 'Jane Austen', '1814', '#2F5D5A'],
      ['Emma', 'Jane Austen', '1815', '#8A5A2B', 0.88],
      ['Northanger Abbey', 'Jane Austen', '1817', '#5A3B5E'],
      ['Persuasion', 'Jane Austen', '1818', '#5B5A3C'],
      ['Oliver Twist', 'Charles Dickens', '1838', '#28486A', 0.31],
      ['A Christmas Carol', 'Charles Dickens', '1843', '#465A3A', 1],
      ['David Copperfield', 'Charles Dickens', '1850', '#7A3F35'],
      ['Bleak House', 'Charles Dickens', '1853', '#2F5D5A', 0.12],
      ['Hard Times', 'Charles Dickens', '1854', '#84632A'],
      ['Great Expectations', 'Charles Dickens', '1861', '#4B3A2F'],
      ['The Innocents Abroad', 'Mark Twain', '1869', '#5A3B5E'],
      ['The Adventures of Tom Sawyer', 'Mark Twain', '1876', '#465A3A', 0.47],
      ['The Prince and the Pauper', 'Mark Twain', '1881', '#24506B', 0.73],
      ['Life on the Mississippi', 'Mark Twain', '1883', '#8A5A2B'],
      ['Adventures of Huckleberry Finn', 'Mark Twain', '1884', '#6B2B2B'],
      ['A Connecticut Yankee in King Arthur’s Court', 'Mark Twain', '1889', '#4B3A2F'],
    ],
  },
};

const coverPage = (title, author, color) => `<style>*{margin:0;box-sizing:border-box}body{width:600px;height:900px;background:${color};color:#F7F1E5;font-family:Lit;text-align:center;display:flex;flex-direction:column;align-items:center;padding:84px 48px}
p{font-size:33px;letter-spacing:.13em;text-transform:uppercase;line-height:1.35}div{margin:auto 0;width:100%;border:solid #F7F1E5aa;border-width:3px 0;padding:54px 0}h1{font-size:${title.length > 30 ? 54 : title.length > 22 ? 62 : 74}px;font-weight:600;line-height:1.18}
@font-face{font-family:Lit;font-weight:400;src:url(data:font/woff2;base64,${font(400)})}@font-face{font-family:Lit;font-weight:600;src:url(data:font/woff2;base64,${font(600)})}</style><p>${esc(author)}</p><div><h1>${esc(title)}</h1></div>`;
const font = weight => readFileSync(`node_modules/@fontsource/literata/files/literata-latin-${weight}-normal.woff2`).toString('base64');

function epub(locale, [title, author, year], chapters, cover) {
  const language = locale.slice(0, 2);
  const id = createHash('sha256').update(title + author).digest('hex').slice(0, 32);
  const page = (heading, body) => `<?xml version="1.0" encoding="utf-8"?><html xmlns="http://www.w3.org/1999/xhtml" lang="${language}" xml:lang="${language}"><head><title>${esc(heading)}</title><style>h2{text-align:center;font-weight:normal;margin:1.5em 0 2em}p{margin:0;text-indent:1.4em}h2+p{text-indent:0}</style></head><body><h2>${esc(heading)}</h2>${body}</body></html>`;
  const sort = author.split(' ').slice(-1) + ', ' + author.split(' ').slice(0, -1).join(' ');
  const files = {
    mimetype: [strToU8('application/epub+zip'), { level: 0 }],
    'META-INF/container.xml': strToU8('<container xmlns="urn:oasis:names:tc:opendocument:xmlns:container" version="1.0"><rootfiles><rootfile full-path="OEBPS/book.opf" media-type="application/oebps-package+xml"/></rootfiles></container>'),
    'OEBPS/book.opf': strToU8(`<?xml version="1.0" encoding="utf-8"?><package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="id"><metadata xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:identifier id="id">urn:minima-sample:${id}</dc:identifier><dc:title>${esc(title)}</dc:title><dc:creator id="a">${esc(author)}</dc:creator><meta refines="#a" property="file-as">${esc(sort)}</meta><dc:language>${language}</dc:language><dc:date>${year}</dc:date><meta property="dcterms:modified">2026-12-26T00:00:00Z</meta></metadata><manifest><item id="nav" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav"/><item id="cover" href="cover.jpg" media-type="image/jpeg" properties="cover-image"/>${chapters.map((_, i) => `<item id="c${i}" href="c${i}.xhtml" media-type="application/xhtml+xml"/>`).join('')}</manifest><spine>${chapters.map((_, i) => `<itemref idref="c${i}"/>`).join('')}</spine></package>`),
    'OEBPS/nav.xhtml': strToU8(`<?xml version="1.0" encoding="utf-8"?><html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops"><head><title>${esc(title)}</title></head><body><nav epub:type="toc"><ol>${chapters.map((c, i) => `<li><a href="c${i}.xhtml">${esc(c.title)}</a></li>`).join('')}</ol></nav></body></html>`),
    'OEBPS/cover.jpg': new Uint8Array(cover),
  };
  chapters.forEach((c, i) => { files[`OEBPS/c${i}.xhtml`] = strToU8(page(c.title, c.paragraphs.map(p => `<p>${p}</p>`).join('\n'))); });
  return Buffer.from(zipSync(files, { mtime: new Date('2026-01-01T00:00:00') }));
}

/** Highlights the marks in the preview and returns the reading state the application stored. */
async function readingState(browser, bytes, marks) {
  const context = await browser.newContext({ baseURL: 'http://127.0.0.1:4173', locale: 'en-US', viewport: { width: 1280, height: 900 }, reducedMotion: 'reduce' });
  const page = await context.newPage();
  await page.goto('/');
  await page.locator('input[type=file]').first().setInputFiles({ name: 'book.epub', mimeType: 'application/epub+zip', buffer: bytes });
  const bookFrame = async heading => {
    for (let i = 0; i < 100; i += 1) {
      for (const frame of page.frames().slice(1)) if (await frame.evaluate(h => document.querySelector('h2')?.textContent === h, heading).catch(() => false)) return frame;
      await page.waitForTimeout(100);
    }
    throw new Error('no frame for ' + heading);
  };
  const go = async heading => {
    await page.mouse.click(640, 450);
    await page.getByRole('button', { name: 'Contents', exact: true }).click();
    await page.getByRole('button', { name: heading, exact: true }).click();
    return bookFrame(heading);
  };
  const { chapters } = marks;
  await bookFrame(chapters[0].title);
  await page.waitForTimeout(1500);
  for (const mark of marks.list) {
    const frame = await go(chapters[mark.chapter].title);
    await page.waitForTimeout(700);
    await frame.evaluate(({ find, source }) => {
      const p = [...document.querySelectorAll('p')].find(item => item.textContent.includes(find));
      const range = document.createRange();
      if (source) {
        const match = new RegExp(source).exec(p.textContent);
        const at = offset => {
          const walker = document.createTreeWalker(p, NodeFilter.SHOW_TEXT);
          for (let node = walker.nextNode(); node; node = walker.nextNode()) { if (offset <= node.length) return [node, offset]; offset -= node.length; }
        };
        range.setStart(...at(match.index)); range.setEnd(...at(match.index + match[0].length));
      } else {
        const texts = document.createTreeWalker(p, NodeFilter.SHOW_TEXT); const nodes = [];
        for (let node = texts.nextNode(); node; node = texts.nextNode()) nodes.push(node);
        range.setStart(nodes[0], 0); range.setEnd(nodes.at(-1), nodes.at(-1).length);
      }
      const selection = document.getSelection(); selection.removeAllRanges(); selection.addRange(range);
      document.dispatchEvent(new Event('selectionchange'));
    }, { find: mark.find, source: mark.sentence?.source });
    const bar = page.getByRole('toolbar', { name: 'Annotation' });
    await bar.getByRole('button', { name: mark.note ? 'Add note' : 'Highlight', exact: true }).click();
    if (mark.note) {
      await page.getByRole('textbox', { name: 'Note', exact: true }).fill(mark.note);
      await page.getByRole('button', { name: 'Done', exact: true }).click();
    }
    await page.waitForTimeout(700);
  }
  await go(chapters[0].title);
  await page.waitForTimeout(1500);
  const state = await page.evaluate(() => new Promise((resolve, reject) => {
    const open = indexedDB.open('minima-poc');
    open.onerror = () => reject(open.error);
    open.onsuccess = () => {
      const names = [...open.result.objectStoreNames];
      const all = {}; let left = names.length;
      for (const name of names) { const r = open.result.transaction(name).objectStore(name).getAll(); r.onsuccess = () => { if (name !== 'books') all[name] = r.result; if ((left -= 1) === 0) resolve(all); }; }
    };
  }));
  await context.close();
  return state;
}

const browser = await chromium.launch({ executablePath: process.env.CHROMIUM || undefined });
mkdirSync(here + 'seed', { recursive: true });
for (const [locale, library] of Object.entries(LIBRARY)) {
  const rows = [];
  for (const [index, book] of library.books.entries()) {
    const [title, author, , color, fraction] = book;
    const page = await browser.newPage({ viewport: { width: 600, height: 900 } });
    await page.setContent(coverPage(title, author, color)); await page.evaluate(() => document.fonts.ready);
    const cover = await page.screenshot({ type: 'jpeg', quality: 88 });
    // The size of the thumbnails the application makes (src/lib/cover-thumbnails.ts).
    const thumbnail = await page.evaluate(async url => {
      const bitmap = await createImageBitmap(await (await fetch(url)).blob(), { resizeWidth: 240, resizeHeight: 360, resizeQuality: 'high' });
      const canvas = document.createElement('canvas'); canvas.width = 240; canvas.height = 360; canvas.getContext('2d').drawImage(bitmap, 0, 0);
      return canvas.toDataURL('image/jpeg', .9).split(',')[1];
    }, 'data:image/jpeg;base64,' + cover.toString('base64'));
    await page.close();
    const main = index === library.main;
    const chapters = main ? library.chapters() : [{ title, paragraphs: [esc(author)] }];
    const bytes = epub(locale, book, chapters, cover);
    const id = createHash('sha256').update(bytes).digest('hex');
    let state = fraction ? { id, cfi: 'epubcfi(/6/2!/4/2)', highlights: [], wordsPerMinute: 225, fraction } : null;
    if (main) {
      const stores = await readingState(browser, bytes, { chapters, list: library.marks });
      state = Object.values(stores).flat().find(item => item.id === id && Array.isArray(item.highlights));
      if (state?.highlights.length !== library.marks.length) throw new Error(locale + ': ' + JSON.stringify(stores).slice(0, 2000));
    }
    rows.push({ id, title, author, filename: title + '.epub', data: bytes.toString('base64'), cover: thumbnail, state });
  }
  writeFileSync(`${here}seed/${locale}.json`, JSON.stringify(rows));
  console.log(locale, rows.length, JSON.stringify(rows[library.main].state, null, 1));
}
await browser.close();
