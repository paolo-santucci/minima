/* SPDX-License-Identifier: MPL-2.0 */
import { test, expect, type Page, type Frame } from '@playwright/test';
import { readFile } from 'node:fs/promises';
import { zipSync, unzipSync, strToU8 } from 'fflate';
import { highlightSelection } from './support/annotation';
const fixture = () => Buffer.from(zipSync({
  mimetype: [strToU8('application/epub+zip'), { level: 0 }],
  'META-INF/container.xml': strToU8('<container xmlns="urn:oasis:names:tc:opendocument:xmlns:container" version="1.0"><rootfiles><rootfile full-path="book.opf" media-type="application/oebps-package+xml"/></rootfiles></container>'),
  'book.opf': strToU8('<package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="id"><metadata xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:identifier id="id">urn:uuid:minima-fixture</dc:identifier><dc:title>Minima Fixture</dc:title><dc:language>en</dc:language><dc:creator>Test Author</dc:creator><meta property="dcterms:modified">2026-01-01T00:00:00Z</meta></metadata><manifest><item id="nav" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav"/><item id="one" href="one.xhtml" media-type="application/xhtml+xml"/><item id="two" href="two.xhtml" media-type="application/xhtml+xml"/></manifest><spine><itemref idref="one"/><itemref idref="two"/></spine></package>'),
  'nav.xhtml': strToU8('<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops"><head><title>Contents</title></head><body><nav epub:type="toc"><ol><li><a href="one.xhtml">Chapter 1</a></li><li><a href="two.xhtml">Chapter 2</a></li></ol></nav></body></html>'),
  'one.xhtml': strToU8('<html xmlns="http://www.w3.org/1999/xhtml"><head><title>One</title></head><body><h1>Chapter 1</h1><p>Reading is the quiet beginning.</p><img src="https://minima-test.invalid/tracker.png" onerror="window.parent.document.body.dataset.compromised=\'yes\'"/><script>window.parent.document.body.dataset.compromised="yes"</script></body></html>'),
  'two.xhtml': strToU8('<html xmlns="http://www.w3.org/1999/xhtml"><head><title>Two</title></head><body><h1>Chapter 2</h1><p>Another quiet page.</p></body></html>'),
}));
async function publicationFrame(page: Page, text: string): Promise<Frame> {
  let found: Frame | undefined;
  await expect.poll(async () => {
    for (const candidate of page.frames()) {
      if (candidate === page.mainFrame()) continue;
      try {
        if (await candidate.getByText(text, { exact: true }).isVisible()) {
          found = candidate;
          return true;
        }
      } catch { /* a paginator frame may have been replaced */ }
    }
    return false;
  }, { message: 'Find publication text: ' + text, timeout: 15000 }).toBe(true);
  if (!found) throw new Error('Publication frame missing');
  return found;
}
test('import, highlight, export, navigate and restore', async ({page}) => {
  page.on('pageerror', e => console.error('PAGE ERROR:', e.message));
  page.on('console', m => { if (m.type() === 'error' || m.type() === 'warning') console.log('BROWSER:', m.text()); });
  page.on('requestfailed', r => console.log('REQUEST FAILED:', r.url(), r.failure()?.errorText));
  const remoteRequests: string[] = [];
  await page.route('https://minima-test.invalid/**', route => {
    remoteRequests.push(route.request().url());
    return route.abort();
  });
  await page.goto('/');
  await page.locator('input[type=file]').setInputFiles({ name:'fixture.epub', mimeType:'application/epub+zip', buffer:fixture() });
  const status = page.getByRole('button',{ name: /(min left in chapter|End of chapter|Chapter time unavailable)/ });
  await expect.poll(async () => {
    const alert = page.getByRole('alert');
    if (await alert.isVisible()) throw new Error('Import failed: ' + await alert.innerText());
    return await status.count() ? await status.innerText() : 'Opening';
  }, { timeout: 15000 }).toContain('min left in chapter');
  await expect(page.locator('body')).not.toHaveAttribute('data-compromised','yes');
  const frame = await publicationFrame(page, 'Reading is the quiet beginning.');
  const paragraph = frame.getByText('Reading is the quiet beginning.');
  await expect(paragraph).toBeVisible();
  expect(await frame.locator('script').count()).toBe(0);
  expect(await frame.locator('[onerror]').count()).toBe(0);
  expect(remoteRequests).toEqual([]);
  await paragraph.evaluate(el => {
    const doc = el.ownerDocument; const range = doc.createRange(); range.selectNodeContents(el);
    const selection = doc.getSelection(); selection?.removeAllRanges(); selection?.addRange(range);
    doc.dispatchEvent(new Event('selectionchange'));
  });
  await highlightSelection(page);
  await page.getByRole('button',{name:'Reading controls',exact:true}).press('Enter');
  await page.getByRole('button',{name:'Highlights',exact:true}).click();
  await expect(page.getByRole('button',{name:'Reading is the quiet beginning.'})).toBeVisible();
  // Export sits in the map's header (bible §6.3).
  const downloadPromise = page.waitForEvent('download');
  await page.getByRole('button',{name:'Export',exact:true}).click();
  await page.getByRole('button',{name:'Export Markdown'}).click();
  const download = await downloadPromise;
  expect(download.suggestedFilename()).toBe('Minima Fixture - Test Author.md');
  const downloaded = await download.path();
  if (!downloaded) throw new Error('Missing downloaded Markdown');
  const note = await readFile(downloaded, 'utf8');
  expect(note).toContain('title: "Minima Fixture"');
  expect(note).toContain('> Reading is the quiet beginning.');
  expect(note.match(/<!-- minima:/g)).toHaveLength(1);
  expect(note).toContain('<!-- minima-begin:v1:');
  const updatedDownload = page.waitForEvent('download');
  await page.locator('input[accept=".md,text/markdown"]').setInputFiles({name:download.suggestedFilename(),mimeType:'text/markdown',buffer:Buffer.from(note+'\nMy manual notes\n')});
  const updatedPath = await (await updatedDownload).path();
  if (!updatedPath) throw new Error('Missing updated Markdown');
  expect(await readFile(updatedPath,'utf8')).toBe(note+'\nMy manual notes\n');
  await page.getByRole('button',{name:'Dismiss',exact:true}).click();
  await page.locator('input[accept=".md,text/markdown"]').setInputFiles({name:download.suggestedFilename(),mimeType:'text/markdown',buffer:Buffer.from(note.replace('> Reading is the quiet beginning.','> My edited quote'))});
  await expect(page.getByRole('alert')).toContainText('highlights section of this note was edited');
  await page.getByRole('button',{name:'Dismiss',exact:true}).click();
  // Escape closes the topmost layer first: the export sheet, then the map (bible §9.3).
  await page.keyboard.press('Escape');
  await page.keyboard.press('Escape');
  await page.getByRole('button',{name:'Contents',exact:true}).click();
  await page.getByRole('button',{name:'Chapter 2',exact:true}).click();
  await publicationFrame(page, 'Another quiet page.');
  await page.getByRole('button',{name:'Reading controls',exact:true}).press('Enter');
  await page.getByRole('button',{name:'Library',exact:true}).click();
  await page.reload();
  await page.getByRole('button',{name:/Minima Fixture/}).click();
  await publicationFrame(page, 'Another quiet page.');
  await page.getByRole('button',{name:'Reading controls',exact:true}).press('Enter');
  await page.getByRole('button',{name:'Highlights',exact:true}).click();
  await expect(page.getByRole('button',{name:'Reading is the quiet beginning.'})).toBeVisible();
  expect(remoteRequests).toEqual([]);
});

test('semantic chapter spans spine sections; typography survives reopening', async ({page}) => {
  const data = unzipSync(fixture());
  const html = (body: string) => '<html xmlns="http://www.w3.org/1999/xhtml"><head><title>Chapter</title></head><body>' + body + '</body></html>';
  data['nav.xhtml'] = strToU8('<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops"><head><title>Contents</title></head><body><nav epub:type="toc"><ol><li><a href="one.xhtml">Chapter 1</a></li><li><a href="two.xhtml#next">Chapter 2</a></li></ol></nav></body></html>');
  data['one.xhtml'] = strToU8(html('<h1>Beginning</h1><p>' + 'word '.repeat(100) + '</p>'));
  data['two.xhtml'] = strToU8(html('<p>' + 'continuation '.repeat(400) + '</p><h1 id="next">Next chapter</h1><p>Finish.</p>'));
  const buffer = Buffer.from(zipSync(data));
  await page.goto('/');
  await page.locator('input[type=file]').setInputFiles({ name:'chapters.epub', mimeType:'application/epub+zip', buffer });
  const status = page.getByRole('button',{ name: /(min left in chapter|End of chapter|Chapter time unavailable)/ });
  await expect(status).toHaveText('3 min left in chapter', {timeout: 20000});
  let frame = await publicationFrame(page, 'Beginning');
  await page.getByRole('button',{name:'Reading controls',exact:true}).press('Enter');
  await page.getByRole('button',{name:'Appearance',exact:true}).click();
  await page.getByRole('radio', {name:'Sans', exact:true}).check();
  await expect.poll(async () => frame.locator('body').evaluate(el => getComputedStyle(el).fontFamily)).toContain('system-ui');
  await page.getByRole('button',{name:'Library',exact:true}).click();
  await page.reload();
  await page.getByRole('button',{name:/Minima Fixture/}).click();
  frame = await publicationFrame(page, 'Beginning');
  await expect.poll(async () => frame.locator('body').evaluate(el => getComputedStyle(el).fontFamily)).toContain('system-ui');
  await page.getByRole('button',{name:'Reading controls',exact:true}).press('Enter');
  await page.getByRole('button',{name:'Contents',exact:true}).click();
  await page.getByRole('button',{name:'Chapter 2',exact:true}).click();
  await expect(status).toHaveText('1 min left in chapter');
});

test('the time left in a chapter nested in a part leaves out the rest of the part', async ({page}) => {
  const data = unzipSync(fixture());
  const html = (body: string) => '<html xmlns="http://www.w3.org/1999/xhtml"><head><title>Chapter</title></head><body>' + body + '</body></html>';
  data['nav.xhtml'] = strToU8('<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops"><head><title>Contents</title></head><body><nav epub:type="toc"><ol><li><a href="one.xhtml">Part 1</a><ol><li><a href="one.xhtml#first">1</a></li><li><a href="two.xhtml">2</a></li></ol></li></ol></nav></body></html>');
  data['one.xhtml'] = strToU8(html('<h1>Part 1</h1><h2 id="first">First</h2><p>A short chapter.</p>'));
  data['two.xhtml'] = strToU8(html('<h2>Second</h2><p>' + 'word '.repeat(2250) + '</p>'));
  await page.goto('/');
  await page.locator('input[type=file]').setInputFiles({ name:'parts.epub', mimeType:'application/epub+zip', buffer: Buffer.from(zipSync(data)) });
  const status = page.getByRole('button',{ name: /(min left in chapter|End of chapter|Chapter time unavailable)/ });
  await publicationFrame(page, 'First');
  // The section alone gives the first estimate; the contents are read just after it.
  await page.waitForTimeout(1000);
  await expect(status).toHaveText('1 min left in chapter');
});
