/* SPDX-License-Identifier: MPL-2.0 */
//
// L0 policy checks for the container inputs TASK-10 owns: the build context,
// the image seed, the bootstrap, the smoke test and the image workflow.
// Static reads only: no Docker/Podman, no network, no image run. A static
// pass never proves the image builds; the "Container image" workflow is that
// proof on a runner.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import { FOLIATE_REVISION, FOLIATE_SHA256 } from './prepare-foliate.mjs';

const ROOT = fileURLToPath(new URL('../', import.meta.url));
const CONTAINERFILE = 'container/Containerfile';
const BOOTSTRAP = 'container/bootstrap.sh';
const SMOKE = 'container/smoke-test.sh';
const DOCKERIGNORE = '.dockerignore';
const WORKFLOW = '.github/workflows/container.yml';

const STEPS_INDENT = /^ {6}- /;

function read(relativePath) {
  return readFileSync(path.join(ROOT, relativePath), 'utf8');
}

/** The text of one `- name: ...` step, stopped at the next step of the list. */
function workflowStep(workflow, name) {
  const lines = workflow.split('\n');
  const start = lines.findIndex((line) => line.trim() === `- name: ${name}`);
  assert.notEqual(start, -1, `the workflow has no step named "${name}"`);
  const next = lines.findIndex((line, index) => index > start && STEPS_INDENT.test(line));
  return lines.slice(start, next === -1 ? undefined : next).join('\n');
}

/** The `paths:` filter entries of one workflow event (`push`, `pull_request`). */
function eventPaths(workflow, event) {
  const lines = workflow.split('\n');
  const eventIndex = lines.findIndex((line) => line === `  ${event}:`);
  assert.notEqual(eventIndex, -1, `the workflow has no ${event} trigger`);
  const pathsIndex = lines.findIndex((line, index) => index > eventIndex && line === '    paths:');
  assert.notEqual(pathsIndex, -1, `${event} has no path filter`);
  const entries = [];
  for (let index = pathsIndex + 1; index < lines.length; index += 1) {
    const entry = /^ {6}- '(.+)'$/.exec(lines[index]);
    if (entry === null) break;
    entries.push(entry[1]);
  }
  return entries;
}

test('the build context admits both tracked lockfiles', () => {
  const ignore = read(DOCKERIGNORE);
  assert.match(ignore, /^\*\*$/m, '.dockerignore is an allowlist starting from **');
  assert.match(ignore, /^!package-lock\.json$/m);
  assert.match(ignore, /^!src-tauri\/Cargo\.lock$/m);
});

test('the image seeds npm from package-lock.json with npm ci', () => {
  const containerfile = read(CONTAINERFILE);
  assert.match(containerfile, /COPY[^\n]*package-lock\.json/);
  assert.match(containerfile, /npm ci --ignore-scripts/);
  assert.doesNotMatch(containerfile, /npm install/);
});

test('the image seeds Cargo from Cargo.lock with --locked', () => {
  const containerfile = read(CONTAINERFILE);
  assert.match(containerfile, /COPY[^\n]*src-tauri\/Cargo\.lock/);
  assert.match(containerfile, /cargo-seed\.sh \/tmp\/cargo-warmup --locked/);
});

test('the image never downloads the Foliate archive itself', () => {
  const containerfile = read(CONTAINERFILE);
  assert.doesNotMatch(containerfile, /codeload|johnfactotum/i);
});

test('the bootstrap installs from the locks and requires the Foliate source', () => {
  const bootstrap = read(BOOTSTRAP);
  assert.match(bootstrap, /\bnpm ci\b/);
  assert.doesNotMatch(bootstrap, /\bnpm install\b/);
  assert.match(bootstrap, /MISSING_FOLIATE_SOURCE/);
  assert.match(bootstrap, /MINIMA_FOLIATE_SOURCE/);
  const guard = bootstrap.indexOf('minima_require_foliate_source || return');
  const install = bootstrap.indexOf('npm ci --prefer-offline');
  assert.notEqual(guard, -1, 'the checkout step guards on the Foliate source');
  assert.ok(install !== -1, 'the checkout step runs npm ci');
  assert.ok(guard < install, 'the guard runs before npm ci');
  assert.match(bootstrap, /cargo fetch --manifest-path src-tauri\/Cargo\.toml --locked/);
});

test('the bootstrap never fetches Foliate over the network', () => {
  const bootstrap = read(BOOTSTRAP);
  assert.doesNotMatch(bootstrap, /codeload|johnfactotum/i);
  assert.doesNotMatch(bootstrap, /https?:\/\/[^\s]*(?:foliate|tar\.gz)/i);
});

test('the bootstrap never logs the source path and rejects symlinks', () => {
  const bootstrap = read(BOOTSTRAP);
  const logLines = bootstrap.split('\n').filter((line) => /\bcc_(?:info|error)\b/.test(line));
  assert.ok(logLines.length >= 3, 'the guard has its own messages');
  for (const line of logLines) {
    assert.ok(
      !line.includes('MINIMA_FOLIATE_SOURCE'),
      `a bootstrap log line would print the source path: ${line.trim()}`,
    );
  }
  assert.match(bootstrap, /MISSING_FOLIATE_SOURCE: the verified Foliate archive is required/);
  assert.match(bootstrap, /MISSING_FOLIATE_SOURCE: .*invalid/);
  assert.match(bootstrap, /MISSING_FOLIATE_SOURCE: .*unreadable/);
  assert.match(bootstrap, /\[\[ -L "\$MINIMA_FOLIATE_SOURCE" \|\| ! -f "\$MINIMA_FOLIATE_SOURCE" \]\]/);
});

test('the project smoke test runs Cargo locked', () => {
  const smoke = read(SMOKE);
  const invocations = smoke.match(/cargo test --manifest-path [^\n]*/g) ?? [];
  assert.equal(invocations.length, 1, 'one Cargo test invocation');
  assert.match(invocations[0], /--lib --locked/);
});

test('the smoke test can leave out what needs the Android SDK, and nothing else', () => {
  const smoke = read(SMOKE);
  assert.match(smoke, /--skip-android\) SKIP_ANDROID=1; CC_SHIFT=1 ;;/);
  assert.match(smoke, /CC_SMOKE_OPTION_HANDLERS\+=\(skip_android_option\)/);
  assert.match(smoke, /CC_SMOKE_USAGE_HANDLERS\+=\(skip_android_usage\)/);
  const guarded = smoke.slice(smoke.indexOf('if ((SKIP_ANDROID)); then'));
  const skipped = guarded.slice(guarded.indexOf('else'), guarded.indexOf('\n    fi\n'));
  for (const check of ['cc_android_sdk_smoke', 'NDK_HOME', 'cc_android_emulator_smoke']) {
    assert.ok(skipped.includes(check), `${check} is skipped by --skip-android`);
  }
  assert.ok(
    smoke.indexOf('cc_check "JDK 17 compiles and runs a class"') < smoke.indexOf('if ((SKIP_ANDROID)); then'),
    'the JDK the image ships is checked regardless',
  );
  assert.match(smoke, /--emulator cannot be combined with --skip-android/);
  assert.match(
    smoke,
    /if \(\(SKIP_ANDROID\)\); then\n\s+echo " {2}SKIP {2}not checked \(--skip-android\)"\n\s+elif \[\[ -z "\$\{MINIMA_FOLIATE_SOURCE:-\}" \]\]/,
    'the Android lane preflight is skipped too',
  );
  assert.match(read('CONTAINER.md'), /\| `--skip-android` \|/);
});

test('only container changes, the weekly run and manual runs trigger the container workflow', () => {
  // container/common/RULES.md, section 11: the image is the environment, not
  // the application. Locks, manifests and the Foliate preparer are tested by
  // ci.yml; the image's seeds catch up at the weekly rebuild.
  const workflow = read(WORKFLOW);
  for (const event of ['push', 'pull_request']) {
    const paths = eventPaths(workflow, event);
    for (const path of ['container/**', '.dockerignore', '.gitmodules', '.github/workflows/container.yml']) {
      assert.ok(paths.includes(path), `${event} filters ${path}`);
    }
    for (const path of [
      'package.json',
      'package-lock.json',
      'src-tauri/Cargo.toml',
      'src-tauri/Cargo.lock',
      'scripts/prepare-foliate.mjs',
    ]) {
      assert.ok(!paths.includes(path), `${event} does not rebuild the image for ${path}`);
    }
  }
  assert.match(workflow, /\n  schedule:\n(?:    #[^\n]*\n)*    - cron: /, 'a weekly schedule rebuilds the image');
  assert.match(workflow, /\n  workflow_dispatch:/, 'the workflow can be run by hand');
});

test('CI makes the provisioned archive readable before the mount', () => {
  const step = workflowStep(read(WORKFLOW), 'Provision pinned Foliate source');
  assert.match(step, /chmod 0444 "\$archive"/);
  const chmodAt = step.indexOf('chmod 0444');
  const exportAt = step.indexOf('MINIMA_FOLIATE_ARCHIVE=');
  assert.ok(exportAt !== -1 && chmodAt < exportAt, 'the mode is fixed before the path is exported');
});

test('CI provisions the pinned Foliate archive and verifies its digest', () => {
  const step = workflowStep(read(WORKFLOW), 'Provision pinned Foliate source');
  assert.match(step, new RegExp(`revision=${FOLIATE_REVISION}`));
  assert.match(step, new RegExp(`sha256=${FOLIATE_SHA256}`));
  assert.match(step, /sha256sum/);
  assert.match(step, /codeload\.github\.com\/johnfactotum\/foliate-js\/tar\.gz\/\$revision/);
  assert.doesNotMatch(step, /(?:\bcurl\b|\bwget\b)[^\n]*(?:latest|\bmaster\b|\bmain\b)/);
});

test('the container bootstrap reads the source from a read-only mount', () => {
  const step = workflowStep(read(WORKFLOW), 'Smoke test (bootstrap + project build)');
  assert.match(step, /-e MINIMA_FOLIATE_SOURCE=\/opt\/minima\/foliate\.tar\.gz/);
  assert.match(step, /-v "\$MINIMA_FOLIATE_ARCHIVE:\/opt\/minima\/foliate\.tar\.gz:ro"/);
});

test('the image-level smoke stays independent of the Foliate archive', () => {
  const step = workflowStep(read(WORKFLOW), 'Smoke test (image)');
  assert.match(step, /docker run --rm "\$TEST_TAG" minima-smoke-test/);
  assert.doesNotMatch(step, /MINIMA_FOLIATE_SOURCE/);
  assert.doesNotMatch(step, /-v /);
});

test('the workflow keeps its existing guard rails', () => {
  const workflow = read(WORKFLOW);
  assert.match(workflow, /submodules: true/);
  assert.match(workflow, /shellcheck -x --source-path=container\/common container\/\*\.sh/);
  assert.match(workflow, /PUBLISH:/);
  assert.match(workflow, /uses: actions\/checkout@v4/);
});
