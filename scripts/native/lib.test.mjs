/* SPDX-License-Identifier: MPL-2.0 */
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import {
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const LIB = fileURLToPath(new URL('./lib.sh', import.meta.url));
const COMMIT = '60eca289b480d88ba0f8c3fdc6ca11f464786148';
const SHA = 'a'.repeat(64);
const FIXTURE = 'b'.repeat(64);
const UNKNOWN = /^unknown: /;

function bash(body, args = [], env = {}) {
  return spawnSync(
    'bash',
    ['--noprofile', '--norc', '-c', body, 'native-lib-test', LIB, ...args],
    { encoding: 'utf8', env: { ...process.env, ...env } },
  );
}

function newOutdir(t) {
  const root = mkdtempSync(join(tmpdir(), 'minima-native-lib-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  return join(root, 'out');
}

function readProvenance(out) {
  return JSON.parse(readFileSync(join(out, 'provenance.json'), 'utf8'));
}

test('native_init creates the output directory and enum-derived log path', (t) => {
  const out = newOutdir(t);
  const result = bash(
    `set -euo pipefail
source "$1"
native_parse_args android preflight "$2" "$3"
native_init
native_require_value "emulator serial" "emulator-5554"
printf '%s\\n' "$NATIVE_LOG"`,
    [out, COMMIT],
  );

  assert.equal(result.status, 0, result.stderr);
  assert.ok(existsSync(out));
  assert.equal(result.stdout.trim(), `${out}/android-preflight.log`);
});

test('blocked prerequisites name exact tools and inventory IDs', (t) => {
  const out = newOutdir(t);
  const result = bash(
    `set -euo pipefail
source "$1"
native_parse_args ios build "$2" "$3"
native_init
native_require_command minima-missing-alpha
native_require_command minima-missing-beta
native_block "macOS with Xcode" AC-13 IOS
native_finish`,
    [out, COMMIT],
  );

  assert.equal(result.status, 2, result.stderr);
  const provenance = readProvenance(out);
  assert.equal(provenance.result.disposition, 'blocked');
  assert.deepEqual(provenance.result.blocker, {
    missingTools: ['minima-missing-alpha', 'minima-missing-beta'],
    prerequisite: 'macOS with Xcode',
    affectedIds: ['AC-13', 'IOS'],
  });
  assert.deepEqual(provenance.hostPrerequisites, ['macOS with Xcode']);
});

test('missing explicit device/profile selection is a blocker, not a pass', (t) => {
  const out = newOutdir(t);
  const result = bash(
    `source "$1"
native_parse_args android install "$2" "$3"
native_init
native_require_value "emulator serial" ""
native_block "explicit emulator selection" AND AC-12
native_finish`,
    [out, COMMIT],
  );

  assert.equal(result.status, 2);
  const provenance = readProvenance(out);
  assert.equal(provenance.result.disposition, 'blocked');
  assert.deepEqual(provenance.result.blocker.missingTools, ['emulator serial']);
  assert.deepEqual(provenance.result.blocker.affectedIds, ['AND', 'AC-12']);
});

test('affected IDs must be §5.1 inventory references', (t) => {
  const out = newOutdir(t);
  const result = bash(
    `source "$1"
native_parse_args android preflight "$2" "$3"
native_init
native_block "missing SDK" FR-13`,
    [out, COMMIT],
  );

  assert.equal(result.status, 2);
  assert.match(result.stderr, /not a §5\.1 inventory reference/);
  assert.equal(existsSync(join(out, 'provenance.json')), false);
});

test('missing tools without an explicit native_block are malformed', (t) => {
  const out = newOutdir(t);
  const result = bash(
    `source "$1"
native_parse_args android preflight "$2" "$3"
native_init
native_require_command minima-missing-tool
native_finish`,
    [out, COMMIT],
  );

  assert.equal(result.status, 2);
  assert.match(result.stderr, /malformed result/);
  assert.equal(existsSync(join(out, 'provenance.json')), false);
});

test('invalid action is rejected without touching an existing provenance file', (t) => {
  const out = newOutdir(t);
  mkdirSync(out, { recursive: true });
  const sentinel = '{"result":{"disposition":"pass"}}';
  writeFileSync(join(out, 'provenance.json'), sentinel);

  const result = bash(
    `source "$1"
native_parse_args android deploy "$2" "$3"`,
    [out, COMMIT],
  );

  assert.equal(result.status, 2);
  assert.match(result.stderr, /native_parse_args/);
  assert.equal(readFileSync(join(out, 'provenance.json'), 'utf8'), sentinel);
});

test('missing output directory is rejected as invalid invocation', () => {
  const result = bash(
    `source "$1"
native_parse_args android preflight "" "${COMMIT}"`,
  );

  assert.equal(result.status, 2);
  assert.match(result.stderr, /output directory/i);
});

test('commit is required and must be the exact full SHA', (t) => {
  const out = newOutdir(t);
  const missing = bash(
    `source "$1"
native_parse_args android preflight "$2" ""`,
    [out],
  );
  const abbreviated = bash(
    `source "$1"
native_parse_args android preflight "$2" 60eca28`,
    [out],
  );

  assert.equal(missing.status, 2);
  assert.equal(abbreviated.status, 2);
  assert.match(abbreviated.stderr, /full 40-hex/);
  assert.equal(existsSync(join(out, 'provenance.json')), false);
});

test('successful action reports pending evidence, not pass', (t) => {
  const out = newOutdir(t);
  const result = bash(
    `set -u
source "$1"
native_parse_args android preflight "$2" "$3"
native_init
native_action_complete
native_finish`,
    [out, COMMIT],
  );

  assert.equal(result.status, 0, result.stderr);
  const provenance = readProvenance(out);

  assert.equal(provenance.schemaVersion, 1);
  assert.equal(provenance.target, 'android');
  assert.equal(provenance.commit, COMMIT);
  assert.match(provenance.generation.command, UNKNOWN);
  assert.deepEqual(provenance.generation.tools, {});
  assert.deepEqual(provenance.generation.inputs, []);
  assert.deepEqual(provenance.hostPrerequisites, []);
  assert.equal(provenance.runnerImage, 'unknown: not provided by adapter');
  assert.deepEqual(provenance.commands, []);
  assert.equal(provenance.lockProof, null);
  for (const key of ['os', 'version', 'arch', 'deviceClass', 'webview']) {
    assert.match(provenance.runtime[key], UNKNOWN, key);
  }
  assert.equal(provenance.result.commit, COMMIT);
  assert.equal(provenance.result.tier, 'landed-component');
  assert.equal(provenance.result.environment, 'source-review');
  assert.equal(provenance.result.provider, 'n/a');
  assert.equal(provenance.result.disposition, 'pending');
  assert.equal(provenance.result.reachedPath, null);
  assert.equal(provenance.result.blocker, null);
  assert.equal(provenance.result.native, null);
  assert.deepEqual(provenance.result.artifact, { ref: 'provenance.json', sha256: null });
});

test('installed-smoke evidence stays pending while manual steps are not-run', (t) => {
  const out = newOutdir(t);
  const result = bash(
    `source "$1"
native_parse_args android build "$2" "$3"
native_init
native_enable_native io.github.paolosantucci.minima "${FIXTURE}"
native_mark_step build pass
native_mark_step install pass
native_mark_step launch pass
native_action_complete
native_finish`,
    [out, COMMIT],
  );

  assert.equal(result.status, 0, result.stderr);
  const provenance = readProvenance(out);
  assert.equal(provenance.result.disposition, 'pending');
  assert.equal(provenance.result.native.steps.build, 'pass');
  assert.equal(provenance.result.native.steps.install, 'pass');
  assert.equal(provenance.result.native.steps.launch, 'pass');
  for (const step of ['import', 'open', 'navigate', 'reopen', 'sqlite']) {
    assert.equal(provenance.result.native.steps[step], 'not-run', step);
  }
});

test('a fully observed installed record with registered facts can pass', (t) => {
  const out = newOutdir(t);
  const result = bash(
    `source "$1"
native_parse_args android install "$2" "$3"
native_init
native_set_evidence product-wiring installed-native-smoke "library/reader?book=smoke"
native_set_runtime Android 15 x86_64 emulator "Chrome 130.0.6723.58"
native_set_tool java 21.0.2
native_set_generation "npm run tauri -- android build --debug -- --locked"
native_add_input package-lock.json null
native_set_lock_proof src-tauri/Cargo.lock "${SHA}"
native_set_runner "local:fedora-42"
native_enable_native io.github.paolosantucci.minima "${FIXTURE}"
native_set_package app-universal-debug.apk "${SHA}"
native_mark_step build pass
native_mark_step install pass
native_mark_step launch pass
native_mark_step import pass
native_mark_step open pass
native_mark_step navigate pass
native_mark_step reopen pass
native_mark_step sqlite pass
native_action_complete
native_finish`,
    [out, COMMIT],
  );

  assert.equal(result.status, 0, result.stderr);
  const provenance = readProvenance(out);
  assert.equal(provenance.result.disposition, 'pass');
  assert.equal(provenance.result.tier, 'product-wiring');
  assert.equal(provenance.result.environment, 'installed-native-smoke');
  assert.equal(provenance.result.reachedPath, 'library/reader?book=smoke');
  for (const step of ['build', 'install', 'launch', 'import', 'open', 'navigate', 'reopen', 'sqlite']) {
    assert.equal(provenance.result.native.steps[step], 'pass', step);
  }
  assert.deepEqual(provenance.result.native.package, {
    ref: 'app-universal-debug.apk',
    sha256: SHA,
  });
  assert.deepEqual(provenance.generation.tools, { java: '21.0.2' });
  assert.deepEqual(provenance.generation.inputs, [
    { ref: 'package-lock.json', sha256: null },
  ]);
  assert.deepEqual(provenance.lockProof, { ref: 'src-tauri/Cargo.lock', sha256: SHA });
});

test('installed evidence takes the app ID of its own target', (t) => {
  const accepts = (target, appId) =>
    bash(
      `source "$1"
native_parse_args ${target} install "$2" "$3"
NATIVE_APP_ID=${appId}
native_app_id_is_known`,
      [newOutdir(t), COMMIT],
    ).status === 0;

  assert.equal(accepts('flatpak', 'io.github.paolo_santucci.minima'), true);
  assert.equal(accepts('flatpak', 'io.github.paolosantucci.minima'), false);
  for (const target of ['android', 'ios']) {
    assert.equal(accepts(target, 'io.github.paolosantucci.minima'), true, target);
    assert.equal(accepts(target, 'io.github.paolo_santucci.minima'), false, target);
  }
});

test('all-pass steps without a registered package digest are malformed', (t) => {
  const out = newOutdir(t);
  const result = bash(
    `source "$1"
native_parse_args android install "$2" "$3"
native_init
native_set_evidence product-wiring installed-native-smoke "library/reader"
native_enable_native io.github.paolosantucci.minima "${FIXTURE}"
native_mark_step build pass
native_mark_step install pass
native_mark_step launch pass
native_mark_step import pass
native_mark_step open pass
native_mark_step navigate pass
native_mark_step reopen pass
native_mark_step sqlite pass
native_action_complete
native_finish`,
    [out, COMMIT],
  );

  assert.equal(result.status, 2);
  assert.match(result.stderr, /malformed result/);
  assert.equal(existsSync(join(out, 'provenance.json')), false);
});

test('an action that was not marked complete is malformed, not not-run', (t) => {
  const out = newOutdir(t);
  const result = bash(
    `source "$1"
native_parse_args android install "$2" "$3"
native_init
native_finish`,
    [out, COMMIT],
  );

  assert.equal(result.status, 2);
  assert.match(result.stderr, /not marked complete/);
  assert.equal(existsSync(join(out, 'provenance.json')), false);
});

test('an execution failure finishes as fail exit 1', (t) => {
  const out = newOutdir(t);
  const result = bash(
    `source "$1"
native_parse_args android build "$2" "$3"
native_init
native_fail "adb install exited 1"
native_finish`,
    [out, COMMIT],
  );

  assert.equal(result.status, 1);
  assert.equal(readProvenance(out).result.disposition, 'fail');
});

test('a skipped smoke step is not a disposition and is rejected', (t) => {
  const out = newOutdir(t);
  const result = bash(
    `source "$1"
native_parse_args android build "$2" "$3"
native_init
native_enable_native io.github.paolosantucci.minima "${FIXTURE}"
native_mark_step build skipped`,
    [out, COMMIT],
  );

  assert.equal(result.status, 2);
  assert.match(result.stderr, /skipped/);
  assert.equal(existsSync(join(out, 'provenance.json')), false);
});

test('JSON serialization round-trips every control character', (t) => {
  const out = newOutdir(t);
  const weird = 'quote:" slash:\\ tab:\t newline:\n cr:\r ctrl:\u0001';
  const result = bash(
    `set -euo pipefail
source "$1"
native_parse_args android build "$2" "$3"
native_init
native_set_tool weird "$WEIRD"
native_set_generation "$HOME/$WEIRD"
native_add_command "$WEIRD"
native_add_command "tool $2/$WEIRD"
native_set_runtime Linux 6 x86_64 desktop "$WEIRD"
native_action_complete
native_finish`,
    [out, COMMIT],
    { WEIRD: weird },
  );

  assert.equal(result.status, 0, result.stderr);
  const raw = readFileSync(join(out, 'provenance.json'), 'utf8');
  const provenance = readProvenance(out);
  assert.equal(provenance.generation.tools.weird, weird);
  assert.equal(provenance.generation.command, `<home>/${weird}`);
  assert.deepEqual(provenance.commands, [weird, `tool <output>/${weird}`]);
  assert.equal(provenance.runtime.webview, weird);
  assert.ok(raw.includes('\\u0001'), 'control character is escaped');
  assert.ok(raw.includes('\\n'), 'newline is escaped');
  assert.ok(raw.includes('\\t'), 'tab is escaped');
  assert.ok(raw.includes('\\r'), 'carriage return is escaped');
  assert.ok(raw.includes('\\"'), 'quote is escaped');
  assert.ok(raw.includes('\\\\'), 'backslash is escaped');
});

test('finish writes atomically through a temporary file and leaves no residue', (t) => {
  const out = newOutdir(t);
  const result = bash(
    `set -euo pipefail
source "$1"
native_parse_args ios preflight "$2" "$3"
native_init
native_action_complete
native_finish`,
    [out, COMMIT],
  );

  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(readdirSync(out).filter((name) => name.startsWith('.provenance')), []);
  assert.ok(existsSync(join(out, 'provenance.json')));
});

test('serializer rejects a malformed record stream structurally', () => {
  const result = bash(
    `source "$1"
printf 'orphan-key\\0' | node -e "$NATIVE_SERIALIZER_JS"`,
  );

  assert.equal(result.status, 2);
  assert.match(result.stderr, /malformed provenance record stream/);
});

test('native_init rejects a directory at the provenance destination', (t) => {
  const out = newOutdir(t);
  mkdirSync(out, { recursive: true });
  mkdirSync(join(out, 'provenance.json'));

  const result = bash(
    `source "$1"
native_parse_args android preflight "$2" "$3"
native_init`,
    [out, COMMIT],
  );

  assert.equal(result.status, 2);
  assert.match(result.stderr, /invalid output destination/);
  assert.ok(lstatSync(join(out, 'provenance.json')).isDirectory());
});

test('native_init rejects a symlink at the provenance destination', (t) => {
  const out = newOutdir(t);
  mkdirSync(out, { recursive: true });
  const victim = join(out, 'victim.json');
  writeFileSync(victim, 'sentinel');
  symlinkSync(victim, join(out, 'provenance.json'));

  const result = bash(
    `source "$1"
native_parse_args android preflight "$2" "$3"
native_init`,
    [out, COMMIT],
  );

  assert.equal(result.status, 2);
  assert.match(result.stderr, /invalid output destination/);
  assert.equal(readFileSync(victim, 'utf8'), 'sentinel');
  assert.ok(lstatSync(join(out, 'provenance.json')).isSymbolicLink());
});

test('native_init rejects a directory at the lane log destination', (t) => {
  const out = newOutdir(t);
  mkdirSync(out, { recursive: true });
  mkdirSync(join(out, 'android-preflight.log'));

  const result = bash(
    `source "$1"
native_parse_args android preflight "$2" "$3"
native_init`,
    [out, COMMIT],
  );

  assert.equal(result.status, 2);
  assert.match(result.stderr, /invalid output destination/);
  assert.equal(existsSync(join(out, 'provenance.json')), false);
});

test('native_init rejects a symlink at the lane log destination', (t) => {
  const out = newOutdir(t);
  mkdirSync(out, { recursive: true });
  const victim = join(out, 'victim.log');
  writeFileSync(victim, 'sentinel');
  symlinkSync(victim, join(out, 'android-preflight.log'));

  const result = bash(
    `source "$1"
native_parse_args android preflight "$2" "$3"
native_init`,
    [out, COMMIT],
  );

  assert.equal(result.status, 2);
  assert.match(result.stderr, /invalid output destination/);
  assert.equal(readFileSync(victim, 'utf8'), 'sentinel');
  assert.equal(existsSync(join(out, 'provenance.json')), false);
});

test('native_finish refuses a provenance directory created after init', (t) => {
  const out = newOutdir(t);
  const result = bash(
    `set -euo pipefail
source "$1"
native_parse_args android preflight "$2" "$3"
native_init
mkdir "$2/provenance.json"
native_action_complete
native_finish`,
    [out, COMMIT],
  );

  assert.equal(result.status, 2);
  assert.match(result.stderr, /invalid output destination/);
  assert.ok(lstatSync(join(out, 'provenance.json')).isDirectory());
  assert.deepEqual(readdirSync(join(out, 'provenance.json')), []);
  assert.deepEqual(readdirSync(out).filter((name) => name.startsWith('.provenance')), []);
});

test('native_finish refuses a provenance symlink created after init', (t) => {
  const out = newOutdir(t);
  const result = bash(
    `set -euo pipefail
source "$1"
native_parse_args android preflight "$2" "$3"
native_init
printf 'sentinel' > "$2/victim.json"
ln -s "$2/victim.json" "$2/provenance.json"
native_action_complete
native_finish`,
    [out, COMMIT],
  );

  assert.equal(result.status, 2);
  assert.match(result.stderr, /invalid output destination/);
  assert.equal(readFileSync(join(out, 'victim.json'), 'utf8'), 'sentinel');
  assert.ok(lstatSync(join(out, 'provenance.json')).isSymbolicLink());
  assert.deepEqual(readdirSync(out).filter((name) => name.startsWith('.provenance')), []);
});

test('native_init rejects a non-regular provenance target (FIFO)', (t) => {
  const out = newOutdir(t);
  mkdirSync(out, { recursive: true });
  const fifo = join(out, 'provenance.json');
  const made = spawnSync('mkfifo', [fifo]);
  if (made.status !== 0) {
    t.skip('mkfifo is unavailable');
    return;
  }

  const result = bash(
    `source "$1"
native_parse_args android preflight "$2" "$3"
native_init`,
    [out, COMMIT],
  );

  assert.equal(result.status, 2);
  assert.match(result.stderr, /invalid output destination/);
  assert.ok(lstatSync(fifo).isFIFO());
});

test('native_init rejects an output path that is not a directory', (t) => {
  const out = newOutdir(t);
  writeFileSync(out, 'not a directory');

  const result = bash(
    `source "$1"
native_parse_args android preflight "$2" "$3"
native_init`,
    [out, COMMIT],
  );

  assert.equal(result.status, 2);
  assert.match(result.stderr, /invalid output destination/);
  assert.equal(readFileSync(out, 'utf8'), 'not a directory');
});

test('existing regular provenance and log remain usable across actions', (t) => {
  const out = newOutdir(t);
  mkdirSync(out, { recursive: true });
  writeFileSync(join(out, 'provenance.json'), 'previous action');
  writeFileSync(join(out, 'android-preflight.log'), 'previous log');

  const result = bash(
    `set -euo pipefail
source "$1"
native_parse_args android preflight "$2" "$3"
native_init
native_action_complete
native_finish`,
    [out, COMMIT],
  );

  assert.equal(result.status, 0, result.stderr);
  assert.ok(lstatSync(join(out, 'provenance.json')).isFile());
  assert.equal(readProvenance(out).result.disposition, 'pending');
  assert.equal(readFileSync(join(out, 'android-preflight.log'), 'utf8'), 'previous log');
  assert.deepEqual(readdirSync(out).filter((name) => name.startsWith('.provenance')), []);
});

test('static policy: no privilege escalation, personal-data deletion, or hand-written formatter', () => {
  const source = readFileSync(LIB, 'utf8');

  assert.doesNotMatch(source, /\bsudo\b/);
  assert.doesNotMatch(source, /\bsetcap\b/);
  assert.doesNotMatch(source, /\bchmod\b/);
  assert.doesNotMatch(source, /\bchown\b/);
  assert.doesNotMatch(source, /--filesystem=(home|host)/);
  assert.doesNotMatch(source, /\brm\s+-[a-zA-Z]*r[a-zA-Z]*f?\s+[^\n]*\$\{?HOME/);
  assert.doesNotMatch(source, /\beval\b/);
  assert.match(source, /JSON\.stringify/);
  assert.doesNotMatch(source, /native_json_escape/);
  assert.match(source, /mktemp/);
  assert.match(source, /fs\.renameSync/);
  assert.doesNotMatch(source, /\bmv\s/);
});
