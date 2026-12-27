/* SPDX-License-Identifier: MPL-2.0 */

const THROWS = `constructor() { throw new Error('Encrypted ZIP entries are not supported'); }`;

/**
 * The files of zip.js that hold ciphers (AES through sjcl, ZipCrypto, and the
 * web worker that embeds both), with what the bundle gets instead.
 */
const REPLACEMENTS = new Map([
  ['streams/aes-crypto-stream.js', `export class AESEncryptionStream { ${THROWS} }\nexport class AESDecryptionStream { ${THROWS} }\n`],
  ['streams/zip-crypto-stream.js', `export class ZipCryptoEncryptionStream { ${THROWS} }\nexport class ZipCryptoDecryptionStream { ${THROWS} }\n`],
  ['streams/common-crypto.js', `export const ERR_INVALID_PASSWORD = 'Invalid password';
export const ERR_INVALID_SIGNATURE = 'Invalid signature';
export const ERR_ABORT_CHECK_PASSWORD = 'zipjs-abort-check-password';
export function getRandomValues(array) { return crypto.getRandomValues(array); }
`],
  ['web-worker-inline-wasm.js', `export function configureWebWorker(configure) { configure({ useWebWorkers: false }); }\n`],
]);
const CORE = '/@zip.js/zip.js/lib/core/';

/**
 * Builds zip.js without its encryption. minima refuses protected books, so the
 * ciphers are dead code, but Info.ios.plist declares that the app brings no
 * encryption of its own. The build stops when a new version of zip.js moves the
 * files, instead of bringing the ciphers back unnoticed.
 *
 * @returns {import('vite').Plugin}
 */
export function zipWithoutEncryption() {
  const replaced = new Set();
  return {
    name: 'zip-without-encryption',
    apply: 'build',
    enforce: 'pre',
    load(id) {
      const at = id.lastIndexOf(CORE);
      const file = at < 0 ? '' : id.slice(at + CORE.length);
      const replacement = REPLACEMENTS.get(file);
      if (replacement === undefined) return null;
      replaced.add(file);
      return replacement;
    },
    buildEnd(error) {
      const missing = [...REPLACEMENTS.keys()].filter((file) => !replaced.has(file));
      if (!error && missing.length > 0) this.error(`zip.js no longer has ${missing.join(', ')}: find its ciphers again`);
    },
  };
}
