/* SPDX-License-Identifier: MPL-2.0 */
/**
 * Generate the deterministic EPUB used by the shared native smoke protocol.
 *
 * The repository commits `tests/fixtures/native-smoke/minima-smoke.epub` so every
 * lane imports byte-identical content and asserts the same SHA-256 fingerprint.
 * The archive uses the pinned `fflate` `zipSync` writer with stored (level 0)
 * entries and a fixed local-calendar timestamp, so the `mimetype` entry is the
 * first local header, uncompressed and free of an extra field as EPUB 3
 * requires, and the bytes are identical in every host timezone.
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { strToU8, zipSync } from 'fflate';

export const FIXTURE_SHA256 =
  '36e00433e53813441865618a52204d44a7576f74654a44e25ab5080dbd80fa46';

const DEFAULT_OUTPUT = fileURLToPath(
  new URL('../tests/fixtures/native-smoke/minima-smoke.epub', import.meta.url),
);

// fflate encodes DOS time from local Date getters, so a timestamp built from
// local calendar parts keeps the bytes identical in every host timezone.
const ZIP_OPTIONS = { level: 0, mtime: new Date(1980, 0, 1) };

const containerXml = `<?xml version="1.0" encoding="UTF-8"?>
<container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container">
  <rootfiles>
    <rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/>
  </rootfiles>
</container>
`;

const packageOpf = `<?xml version="1.0" encoding="UTF-8"?>
<package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="pub-id" xml:lang="en">
  <metadata xmlns:dc="http://purl.org/dc/elements/1.1/">
    <dc:identifier id="pub-id">urn:uuid:6f1a0d9c-7c4e-4d3a-9f2b-1a2b3c4d5e6f</dc:identifier>
    <dc:title>Minima Native Smoke</dc:title>
    <dc:language>en</dc:language>
    <dc:creator>Minima</dc:creator>
    <meta property="dcterms:modified">2026-01-01T00:00:00Z</meta>
  </metadata>
  <manifest>
    <item id="nav" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav"/>
    <item id="chapter-1" href="text/chapter-1.xhtml" media-type="application/xhtml+xml"/>
    <item id="chapter-2" href="text/chapter-2.xhtml" media-type="application/xhtml+xml"/>
  </manifest>
  <spine>
    <itemref idref="chapter-1"/>
    <itemref idref="chapter-2"/>
  </spine>
</package>
`;

const navXhtml = `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE html>
<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops" xml:lang="en" lang="en">
  <head>
    <meta charset="utf-8"/>
    <title>Minima Native Smoke</title>
  </head>
  <body>
    <nav epub:type="toc">
      <h1>Contents</h1>
      <ol>
        <li><a href="text/chapter-1.xhtml">Chapter One</a></li>
        <li><a href="text/chapter-2.xhtml">Chapter Two</a></li>
      </ol>
    </nav>
  </body>
</html>
`;

const chapterOne = `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE html>
<html xmlns="http://www.w3.org/1999/xhtml" xml:lang="en" lang="en">
  <head>
    <meta charset="utf-8"/>
    <title>Chapter One</title>
  </head>
  <body>
    <h1>Chapter One</h1>
    <p>This synthetic chapter exists only to exercise Minima's native reading and persistence path.</p>
    <p>It contains original placeholder prose, no third-party text and no remote resource.</p>
  </body>
</html>
`;

const chapterTwo = `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE html>
<html xmlns="http://www.w3.org/1999/xhtml" xml:lang="en" lang="en">
  <head>
    <meta charset="utf-8"/>
    <title>Chapter Two</title>
  </head>
  <body>
    <h1>Chapter Two</h1>
    <p>Navigating into this second spine item must persist a reading location through real typed IPC.</p>
    <p>The location recorded here is compared after termination and reopen.</p>
    <p>This paragraph gives the operator room to scroll within the chapter before the durable save.</p>
  </body>
</html>
`;

/** Build a fresh copy of the fixture EPUB bytes. */
export function buildEpubBytes() {
  return Buffer.from(zipSync({
    mimetype: strToU8('application/epub+zip'),
    'META-INF/container.xml': strToU8(containerXml),
    'OEBPS/content.opf': strToU8(packageOpf),
    'OEBPS/nav.xhtml': strToU8(navXhtml),
    'OEBPS/text/chapter-1.xhtml': strToU8(chapterOne),
    'OEBPS/text/chapter-2.xhtml': strToU8(chapterTwo),
  }, ZIP_OPTIONS));
}

function parseOutput(argv) {
  const index = argv.indexOf('--output');
  if (index === -1) return DEFAULT_OUTPUT;
  const value = argv[index + 1];
  if (!value) throw new Error('Missing value for --output');
  return value;
}

function main() {
  const output = parseOutput(process.argv.slice(2));
  const bytes = buildEpubBytes();
  mkdirSync(dirname(output), { recursive: true });
  writeFileSync(output, bytes);
  process.stdout.write(`Wrote ${output} (${bytes.length} bytes)\n`);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) main();
