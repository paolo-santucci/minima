// SPDX-License-Identifier: MPL-2.0
import { execFileSync } from 'node:child_process';

/**
 * Calls the GitHub REST API of the repository GITHUB_REPOSITORY (owner/name)
 * with `gh`, which reads GH_TOKEN; an error carries gh's message.
 */
export function api(endpoint, ...options) {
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
