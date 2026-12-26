/* SPDX-License-Identifier: MPL-2.0 */
//
// L0 policy checks for the workflow that uploads to the stores. The unit under
// test is static text: it proves who may start an upload and where the keys can
// go, not that a store accepts a build.
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import test from 'node:test';

import { FOLIATE_REVISION, FOLIATE_SHA256 } from './prepare-foliate.mjs';
import { WORKFLOWS } from './rerun-unacquired-runs.mjs';

const read = (file) => readFileSync(new URL(`../${file}`, import.meta.url), 'utf8');
const code = read('.github/workflows/store-release.yml')
  .split('\n')
  .filter((line) => !line.trimStart().startsWith('#'))
  .join('\n');
/** Each step's text, from its dash to the next step or job. */
const steps = code.slice(code.indexOf('\njobs:')).split(/^ {6}- |^ {2}\w+:$/m);
const DISPATCHED = /^ {8}if: env\.PUBLISHING == 'true'/m;

test('only a manual dispatch from main can publish', () => {
  assert.doesNotMatch(code, /^ {2}(?:push|schedule|pull_request_target|workflow_run):/m);
  assert.match(code, /^ {2}PUBLISHING: \$\{\{ github\.event_name == 'workflow_dispatch' \}\}$/m);
  assert.equal((code.match(/github\.ref == 'refs\/heads\/main' && inputs\.target/g) ?? []).length, 2);
  for (const store of ['upload-play-bundle.mjs', 'altool --use-old-altool --upload-app']) {
    const uploads = steps.filter((step) => step.includes(store));
    assert.equal(uploads.length, 1, store);
    assert.match(uploads[0], /^ {8}if: env\.PUBLISHING == 'true' && inputs\.upload$/m);
  }
});

test('the store keys reach only the steps of a dispatched run', () => {
  const withKeys = steps.filter((step) => /secrets\.(?!MINIMA_DROPBOX_APP_KEY)/.test(step));
  assert.ok(withKeys.length >= 5, 'the steps with keys were found');
  for (const step of withKeys) assert.match(step, DISPATCHED);
  assert.equal(
    (code.match(/^ {4}environment: \$\{\{ github\.event_name == 'workflow_dispatch' && 'stores' \|\| '' \}\}$/gm) ?? [])
      .length,
    2,
  );
});

test('the token is read-only and only GitHub actions run beside the keys', () => {
  assert.match(code, /^permissions:\n {2}contents: read$/m);
  assert.doesNotMatch(code, /: write\b|write-all|self-hosted/);
  for (const [, action] of code.matchAll(/uses: (\S+)/g)) assert.match(action, /^actions\//);
  assert.equal((code.match(/persist-credentials: false/g) ?? []).length, 2);
});

test('run steps never interpolate an expression', () => {
  for (const step of steps) {
    const run = step.split(/^ {8}run: \|$/m)[1];
    if (run !== undefined) assert.doesNotMatch(run, /\$\{\{/);
  }
});

test('a publishing run is never rerun automatically', () => {
  assert.ok(!WORKFLOWS.includes('store-release.yml'));
});

test('the packages have the application id, the locked crates and the pinned Foliate', () => {
  const { identifier } = JSON.parse(read('src-tauri/tauri.conf.json'));
  assert.match(code, new RegExp(`^ {2}APP_ID: ${identifier.replaceAll('.', '\\.')}$`, 'm'));
  assert.equal((code.match(/-- --locked$/gm) ?? []).length, 3);
  assert.equal(code.split(`revision=${FOLIATE_REVISION}`).length, 3);
  assert.equal(code.split(`sha256=${FOLIATE_SHA256}`).length, 3);
});

test('the guide names every secret the workflow reads', () => {
  const guide = read('docs/store-release.md');
  for (const [, secret] of code.matchAll(/secrets\.(\w+)/g)) assert.ok(guide.includes(`\`${secret}\``), secret);
});

// The release generates its own projects, so a new kind of source would reach
// the debug lanes of scripts/native/ and be missing from the store builds.
test('everything in src-tauri/mobile goes into the release projects', () => {
  for (const entry of [...readdirSync(new URL('../src-tauri/mobile', import.meta.url)), 'kotlin']) {
    assert.ok(code.includes(`src-tauri/mobile/${entry}`), entry);
  }
});
