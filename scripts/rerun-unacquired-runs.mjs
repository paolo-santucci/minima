// SPDX-License-Identifier: MPL-2.0
/**
 * Reruns the failed jobs of workflow runs that failed only because GitHub had
 * no free runner for them. Called by .github/workflows/rerun-unacquired-runs.yml;
 * the rules for people are in docs/development.md, "Runs without a runner".
 *
 * Environment: GITHUB_REPOSITORY (owner/name), GH_TOKEN for `gh`, and DRY_RUN.
 * Only DRY_RUN=false reruns anything; without it the script just reports.
 */
import { execFileSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';

/**
 * The workflows on hosted macOS runners, the ones short of capacity. None may
 * publish: a workflow that does (container.yml) stays manual and off this list.
 */
export const WORKFLOWS = Object.freeze(['device-preview.yml']);

const NO_RUNNER = 'The job was not acquired by Runner';
const MAX_RERUNS = 3;
const WINDOW_MS = 24 * 60 * 60 * 1000;
const VERSION_TAG = /^v?\d+\.\d+/;

/** Calls the GitHub REST API of this repository; an error carries gh's message. */
function api(endpoint, ...options) {
  const path = `repos/${process.env.GITHUB_REPOSITORY}/${endpoint}`;
  try {
    const output = execFileSync('gh', ['api', ...options, path], {
      encoding: 'utf8',
      maxBuffer: 64 * 1024 * 1024,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    return output.trim() === '' ? null : JSON.parse(output);
  } catch (error) {
    throw new Error((error.stderr || error.message).trim().split('\n').at(-1), { cause: error });
  }
}

function failedRuns(workflow) {
  const since = new Date(Date.now() - WINDOW_MS).toISOString().replace(/\.\d+Z$/, 'Z');
  const query = new URLSearchParams({ status: 'failure', created: `>=${since}`, per_page: '100' });
  return api(`actions/workflows/${workflow}/runs?${query}`).workflow_runs;
}

function isHeadOfOpenPullRequest(run) {
  const owner = run.head_repository?.owner.login;
  if (owner === undefined) return false;
  const query = new URLSearchParams({ state: 'open', head: `${owner}:${run.head_branch}`, per_page: '100' });
  return api(`pulls?${query}`).some((pull) => pull.head.sha === run.head_sha);
}

function isHeadOfBranch(run) {
  try {
    const branch = api(`branches/${encodeURIComponent(run.head_branch)}`);
    return branch.commit.sha === run.head_sha;
  } catch (error) {
    if (error.message.includes('HTTP 404')) return false;
    throw error;
  }
}

function isCurrent(run) {
  return run.event === 'pull_request' ? isHeadOfOpenPullRequest(run) : isHeadOfBranch(run);
}

/**
 * True when the workflow started again for the same ref. Both runs share one
 * concurrency group, so rerunning the older one would cancel the newer one.
 */
function isReplaced(workflow, run) {
  const query = new URLSearchParams({
    event: run.event,
    branch: run.head_branch,
    head_sha: run.head_sha,
    per_page: '100',
  });
  const { workflow_runs: runs } = api(`actions/workflows/${workflow}/runs?${query}`);
  return runs.some((other) => other.run_number > run.run_number);
}

function unsuccessfulJobs(run) {
  const { jobs } = api(`actions/runs/${run.id}/jobs?filter=latest&per_page=100`);
  return jobs.filter((job) => job.conclusion !== 'success' && job.conclusion !== 'skipped');
}

function foundNoRunner(job) {
  return api(`check-runs/${job.id}/annotations?per_page=100`).some((annotation) =>
    annotation.message.startsWith(NO_RUNNER),
  );
}

/** Why the run must be left alone, or null when it may be rerun. */
function reasonToSkip(workflow, run) {
  if (run.event !== 'pull_request' && VERSION_TAG.test(run.head_branch)) {
    return 'version tag, publishing stays manual';
  }
  if (run.run_attempt > MAX_RERUNS) return `${MAX_RERUNS} reruns already used`;
  if (!isCurrent(run)) return 'its commit is no longer the head of its branch or open pull request';
  if (isReplaced(workflow, run)) return 'a newer run exists for the same ref';
  const jobs = unsuccessfulJobs(run);
  if (jobs.length === 0) return 'no unsuccessful job';
  const failed = jobs.find((job) => !foundNoRunner(job));
  return failed === undefined ? null : `job "${failed.name}" failed for another reason`;
}

/** Applies the rules to one run and returns the log line that says what was done. */
function processRun(workflow, run, dryRun) {
  const label = `run ${run.id} (${workflow}, ${run.event}, ${run.head_branch}, attempt ${run.run_attempt})`;
  const reason = reasonToSkip(workflow, run);
  if (reason !== null) return `SKIP  ${label}: ${reason}`;
  if (dryRun) return `WOULD RERUN ${label}: its unsuccessful jobs found no runner`;
  api(`actions/runs/${run.id}/rerun-failed-jobs`, '-X', 'POST');
  return `RERUN ${label}: its unsuccessful jobs found no runner`;
}

function main() {
  if (!process.env.GITHUB_REPOSITORY) throw new Error('set GITHUB_REPOSITORY to owner/name');
  const dryRun = process.env.DRY_RUN !== 'false';
  if (dryRun) console.log('Dry run: nothing is started.');
  for (const workflow of WORKFLOWS) {
    const runs = failedRuns(workflow);
    if (runs.length === 0) console.log(`${workflow}: no failed run in the last 24 hours`);
    for (const run of runs) {
      try {
        console.log(processRun(workflow, run, dryRun));
      } catch (error) {
        console.log(`::error::run ${run.id} (${workflow}): ${error.message}`);
        process.exitCode = 1;
      }
    }
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main();
