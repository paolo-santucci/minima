/* SPDX-License-Identifier: MPL-2.0 */
//
// Rules of scripts/rerun-unacquired-runs.mjs, run as a process against a fake
// `gh`, and L0 policy checks for the workflow that calls it. No network, token
// or real run is involved: whether GitHub accepts a rerun is proved only by the
// "Rerun unacquired runs" workflow on main.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import { WORKFLOWS } from './rerun-unacquired-runs.mjs';

const ROOT = fileURLToPath(new URL('../', import.meta.url));
const SCRIPT = path.join(ROOT, 'scripts/rerun-unacquired-runs.mjs');
const WORKFLOW_DIR = '.github/workflows';
const WORKFLOW = `${WORKFLOW_DIR}/rerun-unacquired-runs.yml`;
const HEAD = 'a'.repeat(40);
const NEWER = 'b'.repeat(40);
const NO_RUNNER = 'The job was not acquired by Runner of type hosted even after multiple attempts';
const CAPACITY = 'Due to capacity constraints, jobs targeting macOS arm64 runners may experience longer queue times.';
const BUILD_FAILED = 'Process completed with exit code 1.';

// Answers `gh api` from fixture.json and records every call. An endpoint with
// no fixture is a 404, as on GitHub; { fail } stands for any other API error.
const FAKE_GH = `#!${process.execPath}
const fs = require('node:fs');
const args = process.argv.slice(2);
fs.appendFileSync(__dirname + '/calls.jsonl', JSON.stringify(args) + '\\n');
const endpoint = args.find((arg) => arg.startsWith('repos/'));
const key = (args.includes('POST') ? 'POST ' : '') + endpoint.split('?')[0].replace('repos/o/r/', '')
  + (endpoint.includes('status=failure') ? '?failed' : '');
const answer = JSON.parse(fs.readFileSync(__dirname + '/fixture.json', 'utf8'))[key];
if (answer === undefined || answer.fail) {
  console.error('gh: ' + (answer ? answer.fail : 'Not Found (HTTP 404)'));
  process.exit(1);
}
console.log(JSON.stringify(answer));
`;

const RUNS = 'actions/workflows/device-preview.yml/runs';

function failedRun(overrides = {}) {
  return {
    id: 7,
    run_number: 70,
    event: 'pull_request',
    head_branch: 'topic/x',
    head_sha: HEAD,
    run_attempt: 1,
    head_repository: { owner: { login: 'o' } },
    ...overrides,
  };
}

/** GitHub's answers for one run whose only unsuccessful job found no runner. */
function fixtureFor(run, { messages = [[CAPACITY, NO_RUNNER]], extra = {} } = {}) {
  const jobs = [
    { id: 1, name: 'Android emulator', conclusion: 'success' },
    { id: 2, name: 'Not wanted', conclusion: 'skipped' },
    ...messages.map((_, index) => ({ id: 100 + index, name: `job ${index}`, conclusion: 'cancelled' })),
  ];
  return {
    [`${RUNS}?failed`]: { workflow_runs: [run] },
    [RUNS]: { workflow_runs: [run] },
    [`actions/runs/${run.id}/jobs`]: { jobs },
    ...Object.fromEntries(
      messages.map((list, index) => [
        `check-runs/${100 + index}/annotations`,
        list.map((message) => ({ message })),
      ]),
    ),
    pulls: [{ head: { sha: HEAD } }],
    'branches/topic%2Fx': { commit: { sha: HEAD } },
    'branches/main': { commit: { sha: HEAD } },
    [`POST actions/runs/${run.id}/rerun-failed-jobs`]: {},
    ...extra,
  };
}

function execute(fixture, { dryRun = 'false' } = {}) {
  const dir = mkdtempSync(path.join(tmpdir(), 'minima-rerun-'));
  try {
    writeFileSync(path.join(dir, 'fixture.json'), JSON.stringify(fixture));
    writeFileSync(path.join(dir, 'gh'), FAKE_GH);
    chmodSync(path.join(dir, 'gh'), 0o755);
    const env = { ...process.env, PATH: `${dir}:${process.env.PATH}`, GITHUB_REPOSITORY: 'o/r', DRY_RUN: dryRun };
    if (dryRun === undefined || dryRun === null) delete env.DRY_RUN;
    const result = spawnSync(process.execPath, [SCRIPT], { encoding: 'utf8', env });
    const log = path.join(dir, 'calls.jsonl');
    const calls = existsSync(log)
      ? readFileSync(log, 'utf8').trim().split('\n').map((line) => JSON.parse(line))
      : [];
    return { ...result, calls, posts: calls.filter((args) => args.includes('POST')) };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

function assertRerun(result) {
  assert.equal(result.status, 0, result.stdout + result.stderr);
  assert.deepEqual(result.posts, [
    ['api', '-X', 'POST', 'repos/o/r/actions/runs/7/rerun-failed-jobs'],
  ]);
  assert.match(result.stdout, /^RERUN run 7 /m);
}

function assertSkipped(result, reason) {
  assert.equal(result.status, 0, result.stdout + result.stderr);
  assert.deepEqual(result.posts, []);
  assert.match(result.stdout, /^SKIP {2}run 7 /m);
  assert.match(result.stdout, reason);
}

test('a pull request run whose only failures found no runner is rerun', () => {
  assertRerun(execute(fixtureFor(failedRun())));
});

test('a run dispatched on the default branch is rerun while its commit is the head', () => {
  const run = failedRun({ event: 'workflow_dispatch', head_branch: 'main' });
  assertRerun(execute(fixtureFor(run, { extra: { pulls: [] } })));
});

test('a run is rerun when several jobs all found no runner', () => {
  assertRerun(execute(fixtureFor(failedRun(), { messages: [[NO_RUNNER], [NO_RUNNER]] })));
});

test('one job that failed for another reason leaves the whole run alone', () => {
  for (const messages of [[[BUILD_FAILED]], [[NO_RUNNER], [BUILD_FAILED]], [[NO_RUNNER], []]]) {
    assertSkipped(execute(fixtureFor(failedRun(), { messages })), /failed for another reason/);
  }
});

test('the annotation counts only when the message begins with it', () => {
  const messages = [[`Log said: ${NO_RUNNER}`]];
  assertSkipped(execute(fixtureFor(failedRun(), { messages })), /failed for another reason/);
});

test('a run without an unsuccessful job is left alone', () => {
  assertSkipped(execute(fixtureFor(failedRun(), { messages: [] })), /no unsuccessful job/);
});

test('a pull request run is left alone once the request moved on or closed', () => {
  for (const pulls of [[{ head: { sha: NEWER } }], []]) {
    assertSkipped(execute(fixtureFor(failedRun(), { extra: { pulls } })), /no longer the head/);
  }
  const forkDeleted = failedRun({ head_repository: null });
  assertSkipped(execute(fixtureFor(forkDeleted)), /no longer the head/);
});

test('a branch run is left alone once the branch moved on or was deleted', () => {
  const run = failedRun({ event: 'workflow_dispatch' });
  const moved = { 'branches/topic%2Fx': { commit: { sha: NEWER } } };
  assertSkipped(execute(fixtureFor(run, { extra: moved })), /no longer the head/);
  const deleted = { 'branches/topic%2Fx': undefined };
  assertSkipped(execute(fixtureFor(run, { extra: deleted })), /no longer the head/);
});

test('a run is rerun at most three times', () => {
  assertRerun(execute(fixtureFor(failedRun({ run_attempt: 3 }))));
  assertSkipped(execute(fixtureFor(failedRun({ run_attempt: 4 }))), /3 reruns already used/);
});

test('a version tag is never rerun', () => {
  for (const tag of ['v1.2.0', '0.1.0']) {
    const run = failedRun({ event: 'push', head_branch: tag });
    const extra = { [`branches/${tag}`]: { commit: { sha: HEAD } } };
    assertSkipped(execute(fixtureFor(run, { extra })), /version tag/);
  }
});

test('a run replaced by a newer one on the same ref is left alone', () => {
  const run = failedRun();
  const extra = { [RUNS]: { workflow_runs: [failedRun({ id: 8, run_number: 71 }), run] } };
  assertSkipped(execute(fixtureFor(run, { extra })), /newer run/);
});

test('a dry run reports the decision and posts nothing', () => {
  for (const dryRun of ['true', null, 'yes']) {
    const result = execute(fixtureFor(failedRun()), { dryRun });
    assert.equal(result.status, 0, result.stderr);
    assert.deepEqual(result.posts, []);
    assert.match(result.stdout, /^WOULD RERUN run 7 /m);
  }
});

test('only failed runs of the last 24 hours are requested', () => {
  const { calls, stdout, status } = execute({ [`${RUNS}?failed`]: { workflow_runs: [] } });
  assert.equal(status, 0);
  assert.equal(calls.length, 1);
  const query = new URL(calls[0].at(-1), 'https://api.github.com/').searchParams;
  assert.equal(query.get('status'), 'failure');
  const age = Date.now() - Date.parse(query.get('created').replace(/^>=/, ''));
  assert.ok(Math.abs(age - 24 * 60 * 60 * 1000) < 60_000, `unexpected age ${age}`);
  assert.match(stdout, /device-preview\.yml: no failed run/);
});

test('an API error is reported as an error, never as a rule, and the next run is still examined', () => {
  const broken = failedRun({ id: 6, head_branch: 'other' });
  const fixture = fixtureFor(failedRun());
  fixture[`${RUNS}?failed`].workflow_runs.unshift(broken);
  fixture['actions/runs/6/jobs'] = { fail: 'Server Error (HTTP 502)' };
  const result = execute(fixture);
  assert.equal(result.status, 1);
  assert.match(result.stdout, /^::error::run 6 .*HTTP 502/m);
  assert.doesNotMatch(result.stdout, /^SKIP/m);
  assert.equal(result.posts.length, 1);
});

test('a refused rerun is an error', () => {
  const extra = { 'POST actions/runs/7/rerun-failed-jobs': { fail: 'Forbidden (HTTP 403)' } };
  const result = execute(fixtureFor(failedRun(), { extra }));
  assert.equal(result.status, 1);
  assert.match(result.stdout, /^::error::run 7 .*HTTP 403/m);
  assert.doesNotMatch(result.stdout, /^RERUN/m);
});

/** A workflow without its comment lines, so prose cannot satisfy a check. */
function workflowCode(relativePath) {
  return readFileSync(path.join(ROOT, relativePath), 'utf8')
    .split('\n')
    .filter((line) => !line.trimStart().startsWith('#'))
    .join('\n');
}

const CAN_PUBLISH = /: write\b|write-all|secrets\.|^ {4}environment:|^ {4}tags:/m;

test('the examined workflows are exactly those on hosted macOS runners that cannot publish', () => {
  const examined = readdirSync(path.join(ROOT, WORKFLOW_DIR)).filter((name) => {
    const code = workflowCode(`${WORKFLOW_DIR}/${name}`);
    return /^ *(?:runs-on|os): .*\bmacos-/m.test(code) && !CAN_PUBLISH.test(code);
  });
  assert.deepEqual([...WORKFLOWS].sort(), examined.sort());
});

test('no examined workflow can publish', () => {
  for (const name of WORKFLOWS) {
    const code = workflowCode(`${WORKFLOW_DIR}/${name}`);
    assert.doesNotMatch(code, CAN_PUBLISH, name);
  }
});

test('the workflow runs off the hour from the schedule and dry by default by hand', () => {
  const code = workflowCode(WORKFLOW);
  const minutes = /- cron: '(\d+),(\d+) \* \* \* \*'/.exec(code)?.slice(1).map(Number);
  assert.ok(minutes, 'the schedule has two runs an hour');
  assert.equal(minutes[1] - minutes[0], 30);
  assert.ok(!minutes.includes(0));
  assert.match(code, /^ {6}dry_run:\n(?: {8}.*\n)*? {8}type: boolean\n {8}default: true$/m);
  assert.match(code, /^ {10}DRY_RUN: \$\{\{ github\.event_name != 'schedule' && inputs\.dry_run \}\}$/m);
  assert.match(code, /^ {8}run: node scripts\/rerun-unacquired-runs\.mjs$/m);
  assert.doesNotMatch(code, /^ {2}(?:push|pull_request|pull_request_target|workflow_run):/m);
});

test('the workflow holds the minimum token and no other secret', () => {
  const code = workflowCode(WORKFLOW);
  assert.match(
    code,
    /^permissions:\n {2}contents: read\n {2}actions: write\n {2}checks: read\n {2}pull-requests: read\n\n/m,
  );
  assert.equal((code.match(/^ *permissions:/gm) ?? []).length, 1);
  assert.doesNotMatch(code, /secrets\./);
  assert.match(code, /^ {10}GH_TOKEN: \$\{\{ github\.token \}\}$/m);
  assert.match(code, /persist-credentials: false/);
});
