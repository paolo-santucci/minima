// SPDX-License-Identifier: MPL-2.0
// The floating "Highlight selection" button became the Selection bar (spec FR-01): its old label
// must not survive in a spec, a component or a string, or a migrated call site could go stale.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

const root = new URL('..', import.meta.url).pathname;
const RETIRED = 'Highlight selection';

/** Every file under a directory, depth first; the directories hold sources only. */
function filesUnder(dir) {
  return readdirSync(dir, { withFileTypes: true }).flatMap(entry => {
    const path = join(dir, entry.name);
    return entry.isDirectory() ? filesUnder(path) : [path];
  });
}

test('the retired Highlight selection label appears in no spec or source', () => {
  const offenders = ['e2e', 'src']
    .flatMap(dir => filesUnder(join(root, dir)))
    .filter(path => readFileSync(path, 'utf8').includes(RETIRED))
    .map(path => path.slice(root.length));
  assert.deepEqual(offenders, []);
});
