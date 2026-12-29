/* SPDX-License-Identifier: MPL-2.0 */
//
// L0 policy checks for the device preview workflow and its default flow. The
// unit under test is static text: the tests prove that the preview stays a
// read-only look at a build on GitHub-hosted runners (no secret, no write
// permission, no evidence), that its tools are pinned and that the flow uses
// the application's own accessible names. A static pass never proves a
// workflow run; the "Device preview" workflow on GitHub is that proof.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import { FOLIATE_REVISION, FOLIATE_SHA256 } from './prepare-foliate.mjs';

const ROOT = fileURLToPath(new URL('../', import.meta.url));
const WORKFLOW = '.github/workflows/device-preview.yml';
const FLOW = '.maestro/preview.yaml';
const APP_ID = 'io.github.paolosantucci.minima';

function read(relativePath) {
  return readFileSync(path.join(ROOT, relativePath), 'utf8');
}

/** The workflow without its comment lines, so prose cannot satisfy a check. */
function workflowCode() {
  return read(WORKFLOW)
    .split('\n')
    .filter((line) => !line.trimStart().startsWith('#'))
    .join('\n');
}

/** Every `run: |` block scalar, with its indentation removed. */
function runBlocks(workflow) {
  const lines = workflow.split('\n');
  const blocks = [];
  for (let index = 0; index < lines.length; index += 1) {
    const header = /^( +)run: \|$/.exec(lines[index]);
    if (header === null) continue;
    const indent = header[1].length;
    const body = [];
    for (let next = index + 1; next < lines.length; next += 1) {
      const line = lines[next];
      if (line.trim() !== '' && line.length - line.trimStart().length <= indent) break;
      body.push(line);
    }
    blocks.push(body.join('\n'));
  }
  return blocks;
}

test('the preview runs on dispatch and on pull requests that change it, nothing else', () => {
  const workflow = workflowCode();
  assert.match(workflow, /^on:\n {2}workflow_dispatch:\n/m);
  assert.match(
    workflow,
    /^ {2}pull_request:\n {4}branches: \[main\]\n {4}paths:\n {6}- '\.github\/workflows\/device-preview\.yml'\n {6}- '\.maestro\/preview\.yaml'\n {6}- 'device-preview\/\*\*'\n\n/m,
    'pull requests start it only for the workflow, the flows and the hooks',
  );
  assert.doesNotMatch(workflow, /^ {2}(?:push|schedule|pull_request_target|workflow_run):/m);
});

test('the preview holds a read-only token and no secret, on hosted runners only', () => {
  const workflow = workflowCode();
  assert.match(workflow, /^permissions:\n {2}contents: read$/m);
  assert.equal((workflow.match(/^ *permissions:$/gm) ?? []).length, 1, 'no job widens the token');
  assert.doesNotMatch(workflow, /secrets\.|self-hosted|environment:|id-token|packages: write/);
  assert.deepEqual(
    [...workflow.matchAll(/^ {4}runs-on: (.+)$/gm)].map((match) => match[1]),
    ['ubuntu-24.04', 'macos-26'],
  );
  for (const checkout of workflow.match(/uses: actions\/checkout@v4\n(?: {8}.*\n)*/g) ?? []) {
    assert.match(checkout, /persist-credentials: false/);
  }
});

test('run steps never interpolate an expression', () => {
  const blocks = runBlocks(read(WORKFLOW));
  assert.ok(blocks.length >= 3, 'the run blocks were found');
  for (const block of blocks) {
    assert.doesNotMatch(block, /\$\{\{/, `expression inside a run step:\n${block}`);
  }
  assert.doesNotMatch(workflowCode(), /^ +run: .*\$\{\{/m);
});

test('the common actions are pinned to one commit and Foliate is verified', () => {
  const workflow = workflowCode();
  const pins = [
    ...workflow.matchAll(/uses: paolo-santucci\/common-device-preview\/(android|ios)@([0-9a-f]{40})$/gm),
  ];
  assert.deepEqual(pins.map((pin) => pin[1]), ['android', 'ios']);
  assert.equal(pins[0][2], pins[1][2], 'both jobs use the same commit');
  assert.equal((workflow.match(new RegExp(`revision=${FOLIATE_REVISION}`, 'g')) ?? []).length, 2);
  assert.equal((workflow.match(new RegExp(`sha256=${FOLIATE_SHA256}`, 'g')) ?? []).length, 2);
  assert.equal((workflow.match(/shasum -a 256 --check --strict/g) ?? []).length, 2);
  assert.doesNotMatch(workflow, /releases\/latest|\bnpm install\b|prepare-foliate\.mjs/);
});

test('both hooks build through the committed lane adapters', () => {
  for (const platform of ['android', 'ios']) {
    const hook = read(`device-preview/${platform}.sh`);
    assert.match(
      hook,
      new RegExp(`bash scripts/native/${platform}\\.sh "\\$1" "\\$DEVICE_PREVIEW_OUT/lane/\\$1"`),
    );
    assert.deepEqual(
      [...hook.matchAll(/^ +lane (\w+)$/gm)].map((match) => match[1]),
      ['generate', 'build', 'install', 'launch'],
    );
    assert.doesNotMatch(hook, /xcodebuild|gradlew|tauri|docs\/evidence|register\.json/);
  }
});

test('the preview never touches the evidence register or claims a smoke', () => {
  const workflow = workflowCode();
  assert.doesNotMatch(workflow, /docs\/evidence|register\.json|check-evidence|native-smoke/);
  assert.doesNotMatch(workflow, /git (?:push|commit|tag)|gh release|contents: write/);
  assert.match(read(WORKFLOW), /A preview is not evidence\./);
});

test('the default flow uses the application id and its own accessible names', () => {
  const flow = read(FLOW);
  assert.match(flow, /^appId: \$\{APP_ID\}$/m);
  assert.equal(workflowCode().split(`app-id: ${APP_ID}\n`).length, 3, 'both jobs pass the id');
  assert.match(read('src-tauri/tauri.conf.json'), new RegExp(`"identifier": "${APP_ID.replaceAll('.', '\\.')}"`));
  const app = read('src/App.svelte');
  assert.match(app, /<h1>minima<\/h1>/);
  assert.match(app, /aria-label=\{strings\.importEpub\}/);
  const catalog = read('src/lib/strings.ts');
  assert.match(catalog, /importEpub: 'Import EPUB'/);
  assert.match(catalog, /settings: 'Settings'/);
  assert.match(flow, /assertVisible: 'minima'/);
  assert.match(flow, /extendedWaitUntil:\n +visible: 'Import EPUB'/);
  assert.match(flow, /tapOn: 'Settings'/);
  assert.doesNotMatch(flow, /\b(?:id|point|index):/, 'no coordinates, indexes or test-only ids');
});
