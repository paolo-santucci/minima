/* SPDX-License-Identifier: MPL-2.0 */
/** Writes the EPUB of `.maestro/selection.yaml`: one long chapter, so a selection has a page to go on to. */
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { strToU8, zipSync } from 'fflate';

const output = fileURLToPath(new URL('../tests/fixtures/selection/minima-long.epub', import.meta.url));
const sentence = 'The quiet reader turns another page and finds the story waiting exactly where it was left. ';
const chapter = Array.from({ length: 40 }, (_, i) => `<p>Paragraph ${i + 1}. ${sentence.repeat(3)}</p>`).join('');
const bytes = zipSync({
  mimetype: [strToU8('application/epub+zip'), { level: 0 }],
  'META-INF/container.xml': strToU8('<container xmlns="urn:oasis:names:tc:opendocument:xmlns:container" version="1.0"><rootfiles><rootfile full-path="book.opf" media-type="application/oebps-package+xml"/></rootfiles></container>'),
  'book.opf': strToU8('<package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="id"><metadata xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:identifier id="id">urn:uuid:minima-selection</dc:identifier><dc:title>Long Selection</dc:title><dc:language>en</dc:language></metadata><manifest><item id="one" href="one.xhtml" media-type="application/xhtml+xml"/></manifest><spine><itemref idref="one"/></spine></package>'),
  'one.xhtml': strToU8(`<html xmlns="http://www.w3.org/1999/xhtml"><head><title>One</title></head><body>${chapter}</body></html>`),
}, { mtime: new Date(1980, 0, 1) });
mkdirSync(dirname(output), { recursive: true });
writeFileSync(output, bytes);
