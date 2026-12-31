/* SPDX-License-Identifier: MPL-2.0 */
/** Temporary probe: hyphenated paragraphs, with and without text that only the style adds before them. */
import { writeFileSync } from 'node:fs';
import { strToU8, zipSync } from 'fflate';
const text = 'Paragrafo lontano dove il vescovo pensava che questi ricordi dovrebbero bruciare insieme alle opere pagane, perché raccontano la tenebra venuta a spegnere la luce del nostro Signore, e sono soprattutto la storia del guerriero sovrano che non regnava'.split(' ')
  .map(w => w.replace(/([aeiou])([bcdfglmnprstvz][aeiou])/g, '$1\u00ad$2')).join(' ');
const p = c => `<p class="${c}">${text}.</p>`;
const bytes = zipSync({
  mimetype: [strToU8('application/epub+zip'), { level: 0 }],
  'META-INF/container.xml': strToU8('<container xmlns="urn:oasis:names:tc:opendocument:xmlns:container" version="1.0"><rootfiles><rootfile full-path="book.opf" media-type="application/oebps-package+xml"/></rootfiles></container>'),
  'book.opf': strToU8('<package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="id"><metadata xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:identifier id="id">urn:uuid:minima-hyphens</dc:identifier><dc:title>Long Selection</dc:title><dc:language>it</dc:language></metadata><manifest><item id="one" href="one.xhtml" media-type="application/xhtml+xml"/></manifest><spine><itemref idref="one"/></spine></package>'),
  'one.xhtml': strToU8(`<html xmlns="http://www.w3.org/1999/xhtml" lang="it" xml:lang="it"><head><title>One</title><style>p { margin: 0 0 1em } .j::before { content: "\\2060\\2060" } .o::before { content: ""; unicode-bidi: isolate } .f::before { content: ""; unicode-bidi: isolate-override } .d::first-letter { font-weight: bold }</style></head><body>${p('o')}${p('f')}<p class="o">${text.replaceAll('\u00ad','')}.</p>${p('o d')}${p('')}${p('').repeat(8)}</body></html>`),
}, { mtime: new Date(1980, 0, 1) });
writeFileSync(process.argv[2], bytes);
