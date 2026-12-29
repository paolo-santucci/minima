/* SPDX-License-Identifier: MPL-2.0 */
//
// L0 policy checks for the manually dispatched native-smoke workflow (TASK-12).
//
// The workflow has exactly one job: it binds the dispatch to the trusted
// default-branch tip (`github.sha`), selects the owner-prepared runner labels
// through one pinned target map, runs one lane adapter into a unique per-run
// output root and uploads only the allowlisted provenance and sanitized lane
// logs. These assertions read the file as a small YAML subset; they are
// static. No runner, dispatch, device, network or Git write is involved, and a
// static pass never proves that a lane ran: only an owner-dispatched run on a
// prepared self-hosted runner is that proof.
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const ROOT = fileURLToPath(new URL('../', import.meta.url));
const WORKFLOW_REL = '.github/workflows/native-smoke.yml';
const TARGETS = ['android', 'ios', 'flatpak'];
const ACTIONS = ['preflight', 'generate', 'build', 'install', 'launch'];
const RUNNER_LABELS = {
  android: ['self-hosted', 'linux', 'x64', 'minima-native-android'],
  ios: ['self-hosted', 'macOS', 'arm64', 'minima-native-ios'],
  flatpak: ['self-hosted', 'linux', 'x64', 'minima-native-flatpak'],
};
const INPUTS = ['android_serial', 'commit', 'flatpak_profile', 'foliate_archive', 'ios_udid', 'mode', 'target'];
const ALLOWED_ACTIONS = ['actions/checkout@v4', 'actions/upload-artifact@v4'];
const ALLOWED_REDIRECTS = ['"$GITHUB_STEP_SUMMARY"', '"$GITHUB_ENV"', '/dev/null'];
const OUTPUT_ROOT = '${{ runner.temp }}/native-smoke-${{ github.run_id }}-${{ github.run_attempt }}';
const INPUT_TARGET = '${{ inputs.target }}';
const MAX_LINES = 450;

const indentOf = (line) => line.length - line.trimStart().length;
const isSkipped = (line) => line.trim() === '' || line.trimStart().startsWith('#');

function unquote(value) {
  const trimmed = value.trim();
  if (trimmed.length >= 2 && trimmed.startsWith("'") && trimmed.endsWith("'")) {
    return trimmed.slice(1, -1).replaceAll("''", "'");
  }
  if (trimmed.length >= 2 && trimmed.startsWith('"') && trimmed.endsWith('"')) {
    return trimmed.slice(1, -1);
  }
  return trimmed;
}

function splitKey(line) {
  const trimmed = line.trim();
  const separator = trimmed.indexOf(': ');
  if (separator === -1) {
    return { key: trimmed.replace(/:$/, ''), value: '' };
  }
  return { key: trimmed.slice(0, separator), value: trimmed.slice(separator + 2).trim() };
}

function nextMeaningful(lines, start) {
  for (let scan = start; scan < lines.length; scan += 1) {
    if (!isSkipped(lines[scan])) return lines[scan];
  }
  return null;
}

/**
 * Parses the indentation-based YAML subset this workflow uses: block mappings,
 * block sequences, scalar items, quoted scalars and `|` literal blocks. It is
 * not a general YAML parser; it is strict enough that a malformed workflow
 * fails the parse instead of passing the assertions by accident.
 */
function parseYamlSubset(source) {
  const lines = source.split('\n');
  const root = {};
  const stack = [{ indent: -1, node: root }];
  let index = 0;

  while (index < lines.length) {
    const line = lines[index];
    if (isSkipped(line)) {
      index += 1;
      continue;
    }
    const indent = indentOf(line);
    while (stack.length > 1 && indent <= stack[stack.length - 1].indent) stack.pop();
    const parent = stack[stack.length - 1].node;
    const trimmed = line.trim();

    if (trimmed === '-' || trimmed.startsWith('- ')) {
      assert.ok(Array.isArray(parent), `sequence item outside a sequence at line ${index + 1}`);
      const rest = trimmed === '-' ? '' : trimmed.slice(2).trim();
      let item;
      if (rest === '') {
        item = {};
      } else if (rest.endsWith(':') && !rest.includes(': ')) {
        item = { [rest.slice(0, -1)]: {} };
      } else if (rest.includes(': ')) {
        const { key, value } = splitKey(rest);
        item = { [key]: unquote(value) };
      } else {
        item = unquote(rest);
      }
      parent.push(item);
      if (typeof item === 'object' && item !== null) {
        stack.push({ indent, node: item });
      }
      index += 1;
      continue;
    }

    assert.ok(parent !== null && typeof parent === 'object' && !Array.isArray(parent),
      `mapping key outside a mapping at line ${index + 1}`);
    const { key, value } = splitKey(line);

    if (value === '|' || value === '|-' || value === '>') {
      const collected = [];
      index += 1;
      while (index < lines.length) {
        const candidate = lines[index];
        if (candidate.trim() !== '' && indentOf(candidate) <= indent) break;
        collected.push(candidate);
        index += 1;
      }
      const contentIndent = Math.min(
        ...collected.filter((entry) => entry.trim() !== '').map(indentOf),
      );
      parent[key] = collected
        .map((entry) => (entry.trim() === '' ? '' : entry.slice(contentIndent)))
        .join('\n');
      continue;
    }

    if (value === '') {
      const following = nextMeaningful(lines, index + 1);
      const childIndent = following === null ? -1 : indentOf(following);
      const childIsSequence = following !== null && following.trim().startsWith('- ');
      if (childIndent > indent) {
        parent[key] = childIsSequence ? [] : {};
        stack.push({ indent, node: parent[key] });
      } else {
        parent[key] = '';
      }
      index += 1;
      continue;
    }

    parent[key] = unquote(value);
    index += 1;
  }
  return root;
}

function workflowText() {
  return readFileSync(path.join(ROOT, WORKFLOW_REL), 'utf8');
}

let parsed;

function document() {
  if (parsed === undefined) parsed = parseYamlSubset(workflowText());
  return parsed;
}

function job() {
  const jobs = document().jobs;
  assert.deepEqual(Object.keys(jobs), ['native'], 'exactly one dispatch job exists');
  return jobs.native;
}

function stepNamed(name) {
  const step = (job().steps ?? []).find((entry) => entry.name === name);
  assert.ok(step, `the job has no step named "${name}"`);
  return step;
}

function allSteps() {
  return job().steps ?? [];
}

const asBool = (value) => value === 'true' || value === true;

test('the workflow exists, is dispatch-only and has one job', () => {
  assert.ok(existsSync(path.join(ROOT, WORKFLOW_REL)), `${WORKFLOW_REL} exists`);
  assert.deepEqual(Object.keys(document().on), ['workflow_dispatch']);
  assert.doesNotMatch(workflowText(), /refs\/pull/);
});

test('the dispatch surface requires one target, the exact commit and a bounded mode', () => {
  const inputs = document().on.workflow_dispatch.inputs;
  assert.deepEqual(Object.keys(inputs).sort(), INPUTS);

  assert.equal(asBool(inputs.target.required), true);
  assert.equal(inputs.target.type, 'choice');
  assert.deepEqual(inputs.target.options, TARGETS);

  assert.equal(asBool(inputs.commit.required), true);
  assert.equal(inputs.commit.type, 'string');

  assert.equal(asBool(inputs.mode.required), true);
  assert.equal(inputs.mode.type, 'choice');
  assert.deepEqual(inputs.mode.options, ['inspect', 'automate']);
  assert.equal(inputs.mode.default, 'inspect');

  for (const optional of ['foliate_archive', 'android_serial', 'ios_udid', 'flatpak_profile']) {
    assert.equal(asBool(inputs[optional].required), false, `${optional} is optional`);
    assert.equal(inputs[optional].type, 'string', `${optional} is a string path/identifier`);
  }
});

test('the job is gated on the default branch, the dispatched tip and a known target', () => {
  const condition = job().if;
  assert.match(condition, /github\.ref == 'refs\/heads\/main'/);
  assert.match(condition, /inputs\.commit == github\.sha/,
    'a commit other than the trusted default-branch tip fails closed before queueing');
  assert.match(condition, /contains\(fromJSON\('\["android","ios","flatpak"\]'\), inputs\.target\)/,
    'an unknown target fails closed before a runner is queued');
  assert.doesNotMatch(condition, /merge-base|is-ancestor/,
    'no ancestry walk or arbitrary selected ancestor is accepted');
});

test('the single job maps each target to its fixed owner-prepared runner labels', () => {
  const value = job()['runs-on'];
  assert.equal(typeof value, 'string');
  const match = /^\$\{\{ fromJSON\('(\{.*\})'\)\[inputs\.target\] \}\}$/.exec(value);
  assert.ok(match, 'runs-on is one pinned fromJSON target map indexed by the input');
  assert.deepEqual(JSON.parse(match[1]), RUNNER_LABELS,
    'every target keeps its explicit self-hosted label list');
  assert.equal(job()['timeout-minutes'], '120');
  assert.deepEqual(job().concurrency, {
    group: 'native-smoke-${{ inputs.target }}',
    'cancel-in-progress': 'false',
  });
  assert.deepEqual(document().permissions, { contents: 'read' });
  assert.deepEqual(job().permissions, { contents: 'read' });
  assert.equal(job().environment, undefined);
  assert.equal(document().defaults?.run?.shell, 'bash');
});

test('checkout keeps no credentials and fetches only the dispatched commit', () => {
  assert.doesNotMatch(workflowText(), /secrets\./);
  const checkout = stepNamed('Checkout the dispatched commit');
  assert.equal(checkout.uses, 'actions/checkout@v4');
  assert.equal(asBool(checkout.with['persist-credentials']), false);
  assert.equal(checkout.with['fetch-depth'], '1');
  assert.equal(checkout.with.submodules, 'false');
  assert.equal(checkout.with.ref, undefined, 'checkout follows the trusted dispatch ref, not an input');
  assert.equal(checkout.with.token, undefined);
});

test('the dispatch commit is validated as a full SHA equal to github.sha', () => {
  const validate = stepNamed('Validate dispatch inputs');
  assert.equal(validate.env.COMMIT, '${{ inputs.commit }}');
  assert.match(validate.run, /\[0-9a-f\]\{40\}/);
  assert.match(validate.run, /if \[ "\$COMMIT" != "\$GITHUB_SHA" \]/);
  assert.match(validate.run, /the commit input must equal the dispatched default-branch tip/);
  assert.match(validate.run, /emulator-\[0-9\]\+/);
  assert.match(validate.run, /\[0-9A-Fa-f\]\{8\}-/, 'the simulator UDID format is checked');
  assert.match(validate.run, /Flatpak automate install\/launch require an explicit provisioned disposable profile/);
  assert.match(validate.run, /Android automate install\/launch require the disposable emulator serial/);
  assert.match(validate.run, /iOS automate install\/launch require the booted simulator UDID/);
});

test('the checkout is proven to be the dispatched commit before any lane work', () => {
  const verify = stepNamed('Verify the checkout is the dispatched commit');
  assert.match(verify.run, /git rev-parse HEAD/);
  assert.match(verify.run, /\$GITHUB_SHA/);
  assert.match(verify.run, /"\$head" != "\$COMMIT"/);

  const names = allSteps().map((step) => step.name);
  const position = (name) => {
    const at = names.indexOf(name);
    assert.notEqual(at, -1, `the job has the "${name}" step`);
    return at;
  };
  const validate = position('Validate dispatch inputs');
  const prepare = position('Prepare the run output root');
  const checkout = position('Checkout the dispatched commit');
  const lane = position('Run the native lane');
  const summarize = position('Summarize provenance');
  const upload = position('Upload native evidence');
  assert.ok(validate < prepare && prepare < checkout, 'inputs are validated before the checkout');
  assert.ok(checkout < position('Verify the checkout is the dispatched commit'), 'the checkout precedes its proof');
  assert.ok(position('Verify the checkout is the dispatched commit') < lane, 'the lane never runs before the proof');
  assert.ok(lane < summarize && summarize < upload);
  assert.equal(names.at(-1), 'Upload native evidence');
});

test('the output root is unique per run and attempt and is never reused', () => {
  const prepare = stepNamed('Prepare the run output root');
  assert.equal(prepare.env.OUT_ROOT,
    '${{ runner.temp }}/native-smoke-${{ github.run_id }}-${{ github.run_attempt }}');
  assert.match(prepare.run, /\*\/native-smoke-\[0-9\]\*-\[0-9\]\*/,
    'the root shape is checked against the per-run naming');
  assert.match(prepare.run, /if \[ -e "\$OUT_ROOT" \]/);
  assert.match(prepare.run, /refusing to reuse/);
  assert.match(prepare.run, /mkdir -p "\$OUT_ROOT"/);
});

test('one shared lane step calls the adapter for the dispatched target only', () => {
  const lane = stepNamed('Run the native lane');
  assert.equal(lane.env.TARGET, '${{ inputs.target }}');
  assert.equal(lane.env.OUT_ROOT, OUTPUT_ROOT);
  assert.equal(lane.env.MODE, '${{ inputs.mode }}');
  assert.equal(lane.env.COMMIT, '${{ inputs.commit }}');
  assert.equal(lane.env.DEVICE_SERIAL, '${{ inputs.android_serial }}');
  assert.equal(lane.env.DEVICE_UDID, '${{ inputs.ios_udid }}');
  assert.equal(lane.env.FLATPAK_PROFILE, '${{ inputs.flatpak_profile }}');

  for (const target of TARGETS) {
    assert.match(lane.run, new RegExp(`'scripts/native/${target}\\.sh'`),
      `the shared step maps ${target} to its adapter`);
  }
  assert.match(lane.run, /"\$script" "\$action" "\$out"/);
  assert.match(lane.run, /out="\$OUT_ROOT\/\$action"/);
  assert.match(lane.run, /refusing to reuse/);
  assert.match(lane.run, /export MINIMA_NATIVE_COMMIT="\$COMMIT"/);
  assert.match(lane.run, /for stage in preflight generate build install launch/);
  assert.match(lane.run, /if \[ "\$MODE" = 'automate' \]/);
  assert.match(lane.run, /export MINIMA_ANDROID_SERIAL="\$DEVICE_SERIAL"/);
  assert.match(lane.run, /export MINIMA_IOS_UDID="\$DEVICE_UDID"/);

  for (const target of TARGETS) {
    const occurrences = workflowText().split(`scripts/native/${target}.sh`).length - 1;
    assert.equal(occurrences, 1, `scripts/native/${target}.sh is named once, not per job`);
  }
});

test('the Flatpak lane hands the bundle and only an operator-provided profile', () => {
  const lane = stepNamed('Run the native lane');
  assert.match(lane.run, /export MINIMA_FLATPAK_BUNDLE="\$OUT_ROOT\/build\/io\.github\.paolo_santucci\.minima\.flatpak"/);
  assert.match(lane.run, /export MINIMA_FLATPAK_REPO="\$GITHUB_WORKSPACE"/);
  assert.match(lane.run, / {2}if \[ -n "\$FLATPAK_PROFILE" \]; then\n {4}export MINIMA_FLATPAK_PROFILE="\$FLATPAK_PROFILE"/);
  assert.match(lane.run, /export MINIMA_NPM_CACHE=/);
  assert.match(lane.run, /export MINIMA_CARGO_CACHE=/);
});

test('no profile is manufactured, cleaned or otherwise deleted', () => {
  const text = workflowText();
  assert.doesNotMatch(text, /minima-flatpak-profile/);
  assert.doesNotMatch(text, /\brm\s/);
  assert.doesNotMatch(text, /\/tmp\//);
  for (const step of allSteps()) {
    if (typeof step.run !== 'string') continue;
    assert.doesNotMatch(step.run, /uninstall|--delete-data|flatpak (?:uninstall|run --command=rm)/,
      `step "${step.name}" leaves installed state for the operator`);
  }
});

test('artifacts are the exact allowlisted provenance and sanitized lane logs', () => {
  const upload = stepNamed('Upload native evidence');
  assert.equal(upload.if, 'always()');
  assert.match(upload.uses, /^actions\/upload-artifact@v4$/);
  assert.equal(upload.with.name, 'native-smoke-${{ inputs.target }}');
  assert.equal(upload.with['if-no-files-found'], 'warn');
  assert.ok(Number(upload.with['retention-days']) > 0);

  const paths = upload.with.path.split('\n').map((line) => line.trim()).filter((line) => line !== '');
  assert.equal(paths.length, ACTIONS.length * 2, 'exactly two allowlisted files per action');
  for (const action of ACTIONS) {
    const directory = `${OUTPUT_ROOT}/${action}`;
    const logPath = `${directory}/${INPUT_TARGET}-${action}.log`;
    assert.ok(paths.includes(`${directory}/provenance.json`), `${action} provenance is uploaded`);
    assert.ok(paths.includes(logPath), `${action} sanitized log is uploaded`);
  }
  for (const value of paths) {
    assert.doesNotMatch(value, /\*/, 'no glob can widen the upload');
    assert.doesNotMatch(value, /flatpak-stage|cache|inputs\/|manifest\.yml|\.flatpak$|profile/,
      `unexpected upload path: ${value}`);
  }
});

test('the summary reads only the allowlisted provenance and never invents smoke', () => {
  const summarize = stepNamed('Summarize provenance');
  assert.equal(summarize.if, 'always()');
  assert.equal(summarize.env.OUT_ROOT, OUTPUT_ROOT);
  assert.match(summarize.run, /const actions = \['preflight', 'generate', 'build', 'install', 'launch'\]/);
  assert.doesNotMatch(summarize.run, /readdirSync/,
    'the summary never walks the output tree, so staging and caches stay untouched');
  assert.match(summarize.run, /result\.disposition/);
  assert.match(summarize.run, /not-run/);
  assert.match(summarize.run, /docs\/native-smoke\.md/);
  assert.match(summarize.run, /never edits `docs\/evidence\/register\.json`/);
});

test('run steps never interpolate an expression and write only to safe destinations', () => {
  for (const step of allSteps()) {
    if (typeof step.run !== 'string') continue;
    assert.ok(!step.run.includes('${{'), `step "${step.name}" interpolates an expression into its script`);
    assert.doesNotMatch(step.run, /git (?:add|commit|push|tag)\b/, `step "${step.name}" performs no Git write`);
    assert.doesNotMatch(step.run, /(?:>>?|\btee)\s+\S*docs\/evidence/, `step "${step.name}" writes no evidence file`);
    const redirects = [...step.run.matchAll(/>>?\s*("?[^\s"']+"?|\S+)/g)]
      .map((match) => match[1].replace(/;$/, ''));
    for (const redirect of redirects) {
      if (redirect.startsWith('&')) continue;
      assert.ok(ALLOWED_REDIRECTS.includes(redirect),
        `step "${step.name}" redirects to an unexpected destination: ${redirect}`);
    }
  }
});

test('the workflow needs no secret, licence acceptance, tool install or packaging material', () => {
  const text = workflowText();
  assert.doesNotMatch(text, /secrets\./);
  assert.doesNotMatch(text, /\b(?:sudo|apt-get|apt|dnf|brew)\b/);
  assert.doesNotMatch(text, /sdkmanager|--licenses|accept-licenses/i);
  assert.doesNotMatch(text, /keystore|\.jks\b|codesign|code-sign|notaris|notariz/i);
  assert.doesNotMatch(text, /dropbox|webdav|sync credential/i);
  assert.doesNotMatch(text, /\b(?:curl|wget)\b/);
  assert.doesNotMatch(text, /github\.event\.inputs/);
});

test('only the trusted checkout and artifact upload actions run', () => {
  const used = [...new Set(allSteps().map((step) => step.uses).filter((value) => value !== undefined))];
  assert.deepEqual(used.sort(), [...ALLOWED_ACTIONS].sort());
});

test('the workflow stays compact and has no duplicated lane blocks', () => {
  const lines = workflowText().split('\n').length;
  assert.ok(lines <= MAX_LINES, `the workflow is ${lines} lines, over the ${MAX_LINES}-line budget`);
  const laneSteps = allSteps().filter((step) => step.name === 'Run the native lane');
  assert.equal(laneSteps.length, 1, 'one shared lane step, not one per target');
  const checkoutSteps = allSteps().filter((step) => String(step.uses ?? '').startsWith('actions/checkout'));
  assert.equal(checkoutSteps.length, 1);
});

test('the lane scripts the step maps are the committed adapters', () => {
  for (const target of TARGETS) {
    const script = path.join(ROOT, 'scripts', 'native', `${target}.sh`);
    assert.ok(existsSync(script), `scripts/native/${target}.sh exists`);
    assert.match(readFileSync(script, 'utf8'), /MINIMA_NATIVE_COMMIT/,
      `scripts/native/${target}.sh reads the canonical commit`);
  }
});
