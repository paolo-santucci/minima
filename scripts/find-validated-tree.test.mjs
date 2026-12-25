/* SPDX-License-Identifier: MPL-2.0 */
//
// Rules of scripts/find-validated-tree.mjs, run as a process against a fake
// `gh`. No network, token or real run is involved: only a push to main proves
// that GitHub finds the marker of the pull request.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const SCRIPT = fileURLToPath(new URL('./find-validated-tree.mjs', import.meta.url));
const TREE = 'c'.repeat(40);
const REPOSITORY_ID = 42;

// Answers `gh api` from fixture.json; an endpoint without a fixture is a 404.
const FAKE_GH = `#!${process.execPath}
const fs = require('node:fs');
const endpoint = process.argv.slice(2).find((arg) => arg.startsWith('repos/')).replace('repos/o/r/', '');
const answer = JSON.parse(fs.readFileSync(__dirname + '/fixture.json', 'utf8'))[endpoint];
if (answer === undefined) {
  console.error('gh: Not Found (HTTP 404)');
  process.exit(1);
}
console.log(JSON.stringify(answer));
`;

const ARTIFACTS = `actions/artifacts?name=ci-validated-${TREE}&per_page=100`;

function fixtureFor({ artifact = {}, run = {} } = {}) {
  return {
    [ARTIFACTS]: { artifacts: [{ expired: false, workflow_run: { id: 7 }, ...artifact }] },
    'actions/runs/7': {
      path: '.github/workflows/ci.yml',
      event: 'pull_request',
      conclusion: 'success',
      html_url: 'https://github.com/o/r/actions/runs/7',
      repository: { id: REPOSITORY_ID },
      head_repository: { id: REPOSITORY_ID },
      ...run,
    },
  };
}

function execute(fixture) {
  const dir = mkdtempSync(path.join(tmpdir(), 'minima-validated-'));
  try {
    const output = path.join(dir, 'output');
    writeFileSync(output, '');
    writeFileSync(path.join(dir, 'fixture.json'), JSON.stringify(fixture));
    writeFileSync(path.join(dir, 'gh'), FAKE_GH);
    chmodSync(path.join(dir, 'gh'), 0o755);
    const env = {
      ...process.env,
      PATH: `${dir}:${process.env.PATH}`,
      GITHUB_REPOSITORY: 'o/r',
      GITHUB_OUTPUT: output,
      TREE,
    };
    const result = spawnSync(process.execPath, [SCRIPT], { encoding: 'utf8', env });
    return { ...result, output: readFileSync(output, 'utf8') };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

function assertNotValidated(result) {
  assert.equal(result.status, 0, result.stdout + result.stderr);
  assert.equal(result.output, 'validated=false\n');
}

test('a tree that passed CI in a pull request of this repository is validated', () => {
  const result = execute(fixtureFor());
  assert.equal(result.status, 0, result.stdout + result.stderr);
  assert.equal(result.output, 'validated=true\n');
  assert.match(result.stdout, /actions\/runs\/7/, 'the log names the run that validated the tree');
});

test('a tree without a marker is not validated', () => {
  assertNotValidated(execute({ [ARTIFACTS]: { artifacts: [] } }));
});

test('an expired marker does not count', () => {
  assertNotValidated(execute(fixtureFor({ artifact: { expired: true } })));
});

for (const [reason, run] of [
  ['did not succeed', { conclusion: 'failure' }],
  ['has not finished', { conclusion: null }],
  ['belongs to another workflow', { path: '.github/workflows/other.yml' }],
  ['was not a pull request run', { event: 'workflow_dispatch' }],
  ['came from a fork', { head_repository: { id: 99 } }],
  ['came from a deleted repository', { head_repository: null }],
]) {
  test(`a marker does not count when its run ${reason}`, () => {
    assertNotValidated(execute(fixtureFor({ run })));
  });
}

test('an API error leaves the tree unvalidated, so CI runs', () => {
  const result = execute({});
  assertNotValidated(result);
  assert.match(result.stdout, /^::warning::.*HTTP 404/m);
});
