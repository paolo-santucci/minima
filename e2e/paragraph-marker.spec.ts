/* SPDX-License-Identifier: MPL-2.0 */
/** The empty marker before each paragraph (typography.ts, HANDLES_CSS) must not show: no line moves, drop caps stay. */
import { test, expect, type Page } from '@playwright/test';
import { DEFAULT_TYPOGRAPHY, readerCSS } from '../src/lib/typography';

const TEXT = 'Paragrafo lontano dove il vescovo pensava che questi ricordi dovrebbero bruciare insieme';
const BOOK = `<style>
  body { width: 220px } p { text-indent: 1.5em } .cap::first-letter { float: left; font-size: 3em; line-height: 1 }
  .own::before { content: "\\2022  " }
</style>
<p>${TEXT}</p><p class="cap">${TEXT}</p><p class="own">${TEXT}</p><p></p><p>&nbsp;</p><p><a id="note"></a></p>
<p><img alt="" width="40" height="40"></p><p><br>${TEXT}</p><p dir="rtl">\u05e9\u05dc\u05d5\u05dd abc, \u05e2\u05d5\u05dc\u05dd 12.</p><p>  <i>Paragrafo</i> lontano</p>`;
const MARKER = /@supports [^{]*\{ :where\(p\)::before \{[^}]*\} \} /;

const layout = async (page: Page, css: string) => {
  await page.setContent(`<html lang="it"><style>${css}</style><body>${BOOK}</body></html>`);
  return page.evaluate(() => [...document.querySelectorAll('p')].map(p => {
    const range = document.createRange();
    range.selectNodeContents(p);
    const { top, height } = p.getBoundingClientRect();
    return { top, height, lines: [...range.getClientRects()].map(r => [r.left, r.top, r.width, r.height]) };
  }));
};

test('the marker before a paragraph changes nothing on the page', async ({ page, browserName }) => {
  const css = readerCSS('paper', DEFAULT_TYPOGRAPHY);
  expect(css).toMatch(MARKER);
  const without = await layout(page, css.replace(MARKER, ''));
  expect(await layout(page, css)).toEqual(without);
  // Only Chromium gets the marker, and the book's own text before a paragraph wins over it.
  const contents = await page.evaluate(() => ['p', '.own'].map(s => getComputedStyle(document.querySelector(s)!, '::before').content));
  expect(contents[0]).toBe(browserName === 'chromium' ? '""' : 'none');
  expect(contents[1]).toContain('\u2022');
});
