/* SPDX-License-Identifier: MPL-2.0 */
import { execFileSync } from 'node:child_process';
import { mkdirSync, existsSync, readFileSync, writeFileSync, rmSync, renameSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';

const revision = '78914aef4466eb960965702401634c2cb348e9b1';
const root = fileURLToPath(new URL('../vendor/', import.meta.url));
const target = join(root, 'foliate-js');
const temp = join(root, 'foliate-js.tmp');
mkdirSync(root, { recursive: true });
const stamp = join(target, '.minima-revision');
if (!existsSync(stamp) || readFileSync(stamp, 'utf8') !== revision) {
  rmSync(temp, { recursive: true, force: true });
  mkdirSync(temp);
  const git = (...args) => execFileSync('git', args, { cwd: temp, stdio: 'inherit' });
  git('init', '-q');
  git('remote', 'add', 'origin', 'https://github.com/johnfactotum/foliate-js.git');
  git('fetch', '--depth=1', 'origin', revision);
  git('checkout', '--detach', 'FETCH_HEAD');
  mkdirSync(join(temp, 'vendor'), { recursive: true });
  writeFileSync(join(temp, 'vendor/zip.js'), "export * from '@zip.js/zip.js';\n");
  writeFileSync(join(temp, 'vendor/fflate.js'), "export * from 'fflate';\n");
  // The PoC does not ship PDF.js. Preserve the upstream API with a fail-closed stub.
  writeFileSync(join(temp, 'pdf.js'), "export async function makePDF() { throw new Error('PDF is outside the Minima EPUB PoC'); }\n");
  writeFileSync(join(temp, '.minima-revision'), revision);
  rmSync(target, { recursive: true, force: true });
  renameSync(temp, target);
}
