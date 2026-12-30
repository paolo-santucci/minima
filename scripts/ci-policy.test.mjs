/* SPDX-License-Identifier: MPL-2.0 */
//
// L0 policy checks for the CI workflow TASK-11 owns. The unit under test is
// static text: the tests prove that CI installs only from the tracked locks,
// provisions Foliate once with a verified digest instead of letting the
// postinstall fetch it, runs the evidence and tooling checks, and keeps the
// existing browser/Linux-library gates. A static pass never proves a workflow
// run; the "CI" workflow on GitHub is that proof.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import { FOLIATE_REVISION, FOLIATE_SHA256 } from './prepare-foliate.mjs';

const ROOT = fileURLToPath(new URL('../', import.meta.url));
const WORKFLOW = '.github/workflows/ci.yml';
const PACKAGE = 'package.json';
const JOBS = ['frontend', 'e2e', 'linux-native'];
const PROVISION_STEP = 'Provision pinned Foliate source';
const INSTALL_STEP = 'Install from the committed lockfile';

const BASELINE_SCRIPTS = Object.freeze({
  postinstall: 'node scripts/prepare-foliate.mjs',
  dev: 'vite',
  build: 'vite build',
  check: 'svelte-check --tsconfig ./tsconfig.json',
  test: 'vitest run src',
  tauri: 'tauri',
  'test:e2e': 'playwright test',
});

function read(relativePath) {
  return readFileSync(path.join(ROOT, relativePath), 'utf8');
}

/**
 * Split the `jobs:` block into its top-level jobs. Job headers are the only
 * keys indented exactly two spaces; step lists and job keys are deeper.
 */
function jobsOf(workflow) {
  const lines = workflow.split('\n');
  const jobsIndex = lines.indexOf('jobs:');
  assert.notEqual(jobsIndex, -1, 'ci.yml has a jobs: block');
  const jobs = new Map();
  let current = null;
  for (const line of lines.slice(jobsIndex + 1)) {
    const header = /^ {2}([A-Za-z0-9_-]+):$/.exec(line);
    if (header !== null) {
      current = { name: header[1], text: '' };
      jobs.set(header[1], current);
      continue;
    }
    if (current !== null) current.text += `${line}\n`;
  }
  return jobs;
}

/** The text of one `- name: ...` step, stopped at the next step of the list. */
function workflowStep(jobText, name) {
  const lines = jobText.split('\n');
  const start = lines.findIndex((line) => line.trim() === `- name: ${name}`);
  assert.notEqual(start, -1, `the job has no step named "${name}"`);
  const next = lines.findIndex((line, index) => index > start && /^ {6}- /.test(line));
  return lines.slice(start, next === -1 ? undefined : next).join('\n');
}

function job(name) {
  const jobs = jobsOf(read(WORKFLOW));
  assert.ok(jobs.has(name), `ci.yml has a ${name} job`);
  return jobs.get(name).text;
}

test('CI never installs from an unlocked npm resolution', () => {
  const workflow = read(WORKFLOW);
  assert.doesNotMatch(workflow, /\bnpm install\b/, 'npm install is replaced by npm ci');
  assert.doesNotMatch(workflow, /\bnpm i\b/);
  assert.match(workflow, /\bnpm ci\b/);
});

test('every job installs with npm ci after an explicit Foliate provisioning step', () => {
  for (const name of JOBS) {
    const steps = job(name);
    const provisionAt = steps.indexOf(`- name: ${PROVISION_STEP}`);
    const installAt = steps.indexOf(`- name: ${INSTALL_STEP}`);
    assert.notEqual(provisionAt, -1, `${name} provisions Foliate`);
    assert.notEqual(installAt, -1, `${name} installs from the lock`);
    assert.ok(provisionAt < installAt, `${name} provisions Foliate before npm ci`);
    const install = workflowStep(steps, INSTALL_STEP);
    assert.match(install, /^ {8}run: npm ci$/m, `${name} runs plain npm ci`);
    assert.doesNotMatch(install, /codeload|johnfactotum|MINIMA_FOLIATE_SOURCE/);
  }
});

test('CI provisions the pinned Foliate archive and verifies its digest', () => {
  for (const name of JOBS) {
    const step = workflowStep(job(name), PROVISION_STEP);
    assert.match(step, new RegExp(`revision=${FOLIATE_REVISION}`));
    assert.match(step, new RegExp(`sha256=${FOLIATE_SHA256}`));
    assert.match(
      step,
      /codeload\.github\.com\/johnfactotum\/foliate-js\/tar\.gz\/\$revision/,
      `${name} downloads the archive for the pinned revision only`,
    );
    assert.match(step, /printf '%s {2}%s\\n' "\$sha256" "\$archive" \| sha256sum --check --strict/);
    assert.match(
      step,
      /echo "MINIMA_FOLIATE_SOURCE=\$archive" >> "\$GITHUB_ENV"/,
      `${name} exports the verified archive to later steps`,
    );
    assert.doesNotMatch(step, /(?:latest|\bmaster\b|\bmain\b)/);
  }
});

test('CI never falls back to the network preparer', () => {
  const workflow = read(WORKFLOW)
    .split('\n')
    .filter((line) => !line.trimStart().startsWith('#'))
    .join('\n');
  assert.doesNotMatch(workflow, /prepare-foliate\.mjs/);
  assert.doesNotMatch(workflow, /git clone|git fetch[^\n]*foliate/i);
});

test('the Linux job fetches and tests Cargo only from the tracked lock', () => {
  const steps = job('linux-native');
  assert.match(
    steps,
    /^ {8}run: cargo fetch --manifest-path src-tauri\/Cargo\.toml --locked$/m,
  );
  assert.match(
    steps,
    /^ {8}run: cargo test --manifest-path src-tauri\/Cargo\.toml --lib --locked$/m,
  );
  const cargoLines = read(WORKFLOW)
    .split('\n')
    .filter((line) => /\bcargo (?:fetch|test)\b/.test(line));
  assert.ok(cargoLines.length >= 2, 'CI invokes Cargo fetch and test');
  for (const line of cargoLines) {
    assert.match(line, /--locked/, `unlocked Cargo invocation: ${line.trim()}`);
  }
});

test('CI validates the evidence register through the package script, once', () => {
  const workflow = read(WORKFLOW);
  const invocations = workflow.match(/^ {8}run: npm run check:evidence$/gm) ?? [];
  assert.equal(invocations.length, 1, 'the register validator runs exactly once');
  const steps = job('frontend');
  assert.match(steps, /^ {8}run: npm run check:evidence$/m);
  assert.doesNotMatch(workflow, /node scripts\/check-evidence\.mjs/);
});

test('CI runs the repository tooling tests, native adapter tests included', () => {
  const workflow = read(WORKFLOW);
  assert.match(workflow, /^ {8}run: npm run test:tooling$/m);
  const tooling = JSON.parse(read(PACKAGE)).scripts['test:tooling'];
  assert.match(tooling, /\bscripts\/\*\.test\.mjs\b/);
  assert.match(tooling, /\bscripts\/native\/\*\.test\.mjs\b/);
});

test('package.json adds exactly the evidence and tooling scripts', () => {
  const { scripts } = JSON.parse(read(PACKAGE));
  for (const [name, command] of Object.entries(BASELINE_SCRIPTS)) {
    assert.equal(scripts[name], command, `the existing "${name}" script is unchanged`);
  }
  const added = Object.keys(scripts).filter((name) => !(name in BASELINE_SCRIPTS));
  assert.deepEqual(added.sort(), ['check:evidence', 'test:tooling']);
  assert.equal(scripts['check:evidence'], 'node scripts/check-evidence.mjs');
  assert.equal(scripts['test:tooling'], 'node --test scripts/*.test.mjs scripts/native/*.test.mjs');
});

test('CI keeps the existing blocking browser and Linux-library gates', () => {
  const frontend = job('frontend');
  for (const gate of [
    /^ {8}run: npm audit$/m,
    /^ {6}- run: npm run check$/m,
    /^ {6}- run: npm test$/m,
    /^ {6}- run: npm run build$/m,
  ]) {
    assert.match(frontend, gate);
  }
  assert.doesNotMatch(
    frontend,
    /playwright/i,
    'browser tests run in the e2e matrix, not the frontend job',
  );
  const e2e = job('e2e');
  assert.match(
    e2e,
    /^ {6}- run: npx playwright test --project=\$\{\{ matrix\.browser \}\} --shard=\$\{\{ matrix\.shard \}\}\/\$\{\{ matrix\.shards \}\} --workers=\$\{\{ matrix\.workers \}\}$/m,
  );
  assert.match(job('linux-native'), /^ {6}- run: npm run build$/m);
});

test('the browser jobs run in the Playwright image of the locked version and download nothing else', () => {
  const e2e = job('e2e');
  const locked = JSON.parse(read('package-lock.json')).packages['node_modules/@playwright/test'].version;
  const image = /^ {4}container: (\S+)$/m.exec(e2e)?.[1];
  assert.equal(image, `mcr.microsoft.com/playwright:v${locked}-noble`, 'update the image together with the lockfile');
  assert.doesNotMatch(e2e, /playwright install|apt-get/, 'an Ubuntu mirror can be too slow for a gate');
  assert.match(e2e, /^ {4}defaults:\n {6}run:\n {8}shell: bash$/m, 'the steps are bash, the image defaults to sh');
});

test('the e2e matrix covers every shard of both browsers and uploads per-leg failures', () => {
  const e2e = job('e2e');
  assert.match(e2e, /^ {6}fail-fast: false$/m);
  const legs = [...e2e.matchAll(/^ {10}- \{ browser: (\w+), shard: (\d+), shards: (\d+), workers: \d+ \}$/gm)];
  for (const browser of ['chromium', 'webkit']) {
    const own = legs.filter((leg) => leg[1] === browser);
    assert.ok(own.length > 0, `${browser} runs`);
    assert.deepEqual(own.map((leg) => Number(leg[2])), own.map((_, index) => index + 1), `${browser} skips no shard`);
    for (const leg of own) assert.equal(Number(leg[3]), own.length, `${browser} splits by its own shard count`);
  }
  assert.match(
    e2e,
    /^ {4}name: .*matrix\.browser.*matrix\.shard/m,
    'the e2e job name exposes the browser and shard',
  );
  assert.match(
    e2e,
    /- uses: actions\/upload-artifact@v4\n {8}if: failure\(\)\n {8}with:\n {10}name: playwright-failures-\$\{\{ matrix\.browser \}\}-shard-\$\{\{ matrix\.shard \}\}\n {10}path: test-results\//,
    'failures upload per browser and shard',
  );
});

test('CI runs pull requests once per ref and cancels superseded runs', () => {
  const workflow = read(WORKFLOW);
  assert.match(
    workflow,
    /^ {2}push:\n {4}branches: \[main\]$/m,
    'branch pushes run CI on main only, so PR pushes do not duplicate pull_request runs',
  );
  assert.match(
    workflow,
    /^ {2}pull_request:\n {4}branches: \[main\]$/m,
  );
  assert.match(
    workflow,
    /^concurrency:\n {2}group: ci-\$\{\{ github\.ref \}\}\n {2}cancel-in-progress: true$/m,
  );
});

test('a push skips the gates only when its files already passed in a pull request', () => {
  const lookup = job('already-validated');
  assert.match(lookup, /^ {4}if: github\.event_name == 'push'$/m, 'a pull request always runs in full');
  assert.match(lookup, /TREE=\$\(git rev-parse 'HEAD\^\{tree\}'\) node scripts\/find-validated-tree\.mjs/);
  for (const name of JOBS) {
    assert.match(job(name), /^ {4}needs: already-validated$/m);
    assert.match(
      job(name),
      /^ {4}if: \$\{\{ !cancelled\(\) && needs\.already-validated\.outputs\.validated != 'true' \}\}$/m,
      `${name} also runs when the lookup was skipped or failed`,
    );
  }
});

test('the marker of a validated tree is written only after every gate passed', () => {
  const record = job('record-validated-tree');
  assert.match(record, new RegExp(`^ {4}needs: \\[${JOBS.join(', ')}\\]$`, 'm'));
  assert.match(record, /github\.event_name == 'pull_request'/);
  for (const name of JOBS) {
    assert.ok(record.includes(`needs.${name}.result == 'success'`), `${name} must have passed`);
  }
  assert.match(record, /^ {10}name: ci-validated-\$\{\{ env\.TREE \}\}$/m);
});

test('CI introduces no native job, self-hosted runner or secret', () => {
  const workflow = read(WORKFLOW);
  const jobs = jobsOf(workflow);
  assert.deepEqual([...jobs.keys()], ['already-validated', ...JOBS, 'record-validated-tree']);
  for (const name of jobs.keys()) {
    assert.match(job(name), /^ {4}runs-on: ubuntu-24\.04$/m, `${name} stays on GitHub-hosted Linux`);
  }
  assert.doesNotMatch(workflow, /self-hosted|environment:|secrets\.[A-Za-z]/);
  assert.match(workflow, /^permissions:\n {2}contents: read$/m);
});
