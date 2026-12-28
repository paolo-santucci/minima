/* SPDX-License-Identifier: MPL-2.0 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { strToU8, zipSync } from 'fflate';
import { build } from 'vite';

import { zipWithoutEncryption } from './zip-without-encryption.mjs';

const ENTRY = '\0zip-entry';
const ZIP_JS = fileURLToPath(new URL('../node_modules/@zip.js/zip.js/index.js', import.meta.url));
/** Text that survives minification in the cipher sources and in the worker that embeds them. */
const CIPHER = /PBKDF2|HMAC|0x1010100|16843008/;

async function bundle(plugins, source = `export * from ${JSON.stringify(ZIP_JS)};`) {
  const entry = { name: 'entry', resolveId: (id) => (id === ENTRY ? id : null), load: (id) => (id === ENTRY ? source : null) };
  const { output } = await build({
    configFile: false,
    logLevel: 'silent',
    plugins: [entry, ...plugins],
    build: { write: false, rollupOptions: { input: ENTRY, preserveEntrySignatures: 'strict' } },
  });
  return output[0].code;
}

test('the bundle has no cipher and still reads a compressed archive', async () => {
  assert.match(await bundle([]), CIPHER, 'the pattern finds the cipher of the unchanged library');
  const code = await bundle([zipWithoutEncryption()]);
  assert.doesNotMatch(code, CIPHER);

  const { ZipReader, BlobReader, TextWriter } = await import(`data:text/javascript;base64,${Buffer.from(code).toString('base64')}`);
  const text = 'minima '.repeat(500);
  const zip = new ZipReader(new BlobReader(new Blob([zipSync({ 'a.txt': strToU8(text) })])));
  const [entry] = await zip.getEntries();
  assert.ok(entry.compressedSize < entry.uncompressedSize);
  assert.equal(await entry.getData(new TextWriter()), text);
  await zip.close();
});

test('a library without the expected cipher files stops the build', async () => {
  await assert.rejects(bundle([zipWithoutEncryption()], 'export const nothing = 1;'), /zip\.js/);
});
