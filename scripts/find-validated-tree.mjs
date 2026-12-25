// SPDX-License-Identifier: MPL-2.0
/**
 * Tells CI whether a pull request run already passed on exactly these files, so
 * a merge does not test them twice. Called by .github/workflows/ci.yml; the
 * rules for people are in docs/development.md, "Continuous integration".
 *
 * Environment: GITHUB_REPOSITORY (owner/name), GH_TOKEN for `gh`, TREE (the Git
 * tree of the pushed commit) and GITHUB_OUTPUT, which gets `validated`. Any
 * doubt or API error means `validated=false`: CI then runs in full.
 */
import { appendFileSync } from 'node:fs';

import { api } from './github-api.mjs';

const WORKFLOW_PATH = '.github/workflows/ci.yml';

/** A fork could upload a marker from a workflow of its own, so it never counts. */
function passedPullRequestCi(run) {
  return (
    run.path === WORKFLOW_PATH &&
    run.event === 'pull_request' &&
    run.conclusion === 'success' &&
    run.head_repository?.id === run.repository.id
  );
}

function findValidatingRun(tree) {
  const query = new URLSearchParams({ name: `ci-validated-${tree}`, per_page: '100' });
  const { artifacts } = api(`actions/artifacts?${query}`);
  return artifacts
    .filter((artifact) => !artifact.expired)
    .map((artifact) => api(`actions/runs/${artifact.workflow_run.id}`))
    .find(passedPullRequestCi);
}

function isValidated(tree) {
  try {
    const run = findValidatingRun(tree);
    console.log(run ? `Tree ${tree} already passed CI in ${run.html_url}` : `Tree ${tree} has not passed CI yet`);
    return run !== undefined;
  } catch (error) {
    console.log(`::warning::CI runs in full, the earlier runs could not be read: ${error.message}`);
    return false;
  }
}

appendFileSync(process.env.GITHUB_OUTPUT, `validated=${isValidated(process.env.TREE)}\n`);
