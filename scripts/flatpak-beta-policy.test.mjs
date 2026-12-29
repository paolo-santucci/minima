/* SPDX-License-Identifier: MPL-2.0 */
//
// L0 policy checks for the public beta of the Flatpak bundle. The unit under test
// is static text: it proves which builds can reach the fixed address the website
// links to, not that a bundle installs.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

const code = readFileSync(new URL('../.github/workflows/flatpak.yml', import.meta.url), 'utf8')
  .split('\n')
  .filter((line) => !line.trimStart().startsWith('#'))
  .join('\n');
const [bundle, beta = ''] = code.slice(code.indexOf('\njobs:')).split(/^ {2}beta:$/m);

test('only a finished build of main reaches the public beta', () => {
  assert.match(beta, /^ {4}needs: bundle$/m);
  assert.match(beta, /^ {4}if: github\.event_name == 'push' && github\.ref == 'refs\/heads\/main'$/m);
  assert.doesNotMatch(bundle, /gh release/);
});

test('only the beta job can write, and it runs no repository code', () => {
  assert.match(code, /^permissions:\n {2}contents: read$/m);
  assert.equal((code.match(/: write\b/g) ?? []).length, 1);
  assert.match(beta, /^ {4}permissions:\n {6}contents: write$/m);
  assert.doesNotMatch(beta, /actions\/checkout|npm |scripts\/|secrets\./);
  for (const [, action] of beta.matchAll(/uses: (\S+)/g)) assert.match(action, /^actions\//);
});

test('the beta keeps the address the website links to and is a pre-release', () => {
  assert.match(beta, /^ {6}TAG: flatpak-beta$/m);
  assert.match(beta, /^ {6}BUNDLE: minima-beta\.flatpak$/m);
  assert.match(beta, /gh release upload "\$TAG" "\$BUNDLE" --clobber/);
  assert.match(beta, /gh release create "\$TAG"[^\n]*--prerelease/);
});

test('run steps of the beta job never interpolate an expression', () => {
  for (const run of beta.split(/^ {8}run: \|$/m).slice(1)) {
    assert.doesNotMatch(run.split(/^ {6}- /m)[0], /\$\{\{/);
  }
});
