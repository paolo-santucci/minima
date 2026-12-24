/* SPDX-License-Identifier: MPL-2.0 */
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const IOS = fileURLToPath(new URL('./ios.sh', import.meta.url));
const FIXTURE_SOURCE = fileURLToPath(
  new URL('../../tests/fixtures/native-smoke/minima-smoke.epub', import.meta.url),
);
const COMMIT = '60eca289b480d88ba0f8c3fdc6ca11f464786148';
const APP_ID = 'io.github.paolosantucci.minima';
const FIXTURE_SHA = '36e00433e53813441865618a52204d44a7576f74654a44e25ab5080dbd80fa46';
const UDID = '12345678-1234-1234-1234-123456789ABC';
const APP_DIR = 'src-tauri/gen/apple/build/arm64-sim/Minima.app';
const PROJECT_DIR = 'src-tauri/gen/apple/minima.xcodeproj';
const SCHEME = `${PROJECT_DIR}/xcshareddata/xcschemes/minima_iOS.xcscheme`;
const AFFECTED = ['IOS', 'PLAT', 'AC-01', 'G1'];
const UNKNOWN = /^unknown: /;

function realCommand(name) {
  const directories = (process.env.PATH ?? '').split(':').filter(Boolean);
  for (const directory of directories) {
    const candidate = join(directory, name);
    if (existsSync(candidate)) return candidate;
  }
  for (const directory of ['/bin', '/usr/bin']) {
    const candidate = join(directory, name);
    if (existsSync(candidate)) return candidate;
  }
  throw new Error(`test host is missing ${name}`);
}

function executable(path, body) {
  writeFileSync(path, body, { mode: 0o755 });
}

function makeRepo(t, { tauri = true, identifier = APP_ID, fixture = true } = {}) {
  const root = mkdtempSync(join(tmpdir(), 'minima-ios-lane-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const repo = join(root, 'repo');
  mkdirSync(join(repo, 'src-tauri'), { recursive: true });
  writeFileSync(join(repo, 'package-lock.json'), '{}\n');
  writeFileSync(join(repo, 'src-tauri/Cargo.lock'), '# locked\n');
  writeFileSync(
    join(repo, 'src-tauri/tauri.conf.json'),
    JSON.stringify({ identifier }, null, 2),
  );
  writeFileSync(join(repo, 'foliate.tar.gz'), 'synthetic archive for the lane contract\n');
  if (fixture) {
    mkdirSync(join(repo, 'tests/fixtures/native-smoke'), { recursive: true });
    writeFileSync(
      join(repo, 'tests/fixtures/native-smoke/minima-smoke.epub'),
      readFileSync(FIXTURE_SOURCE),
    );
  }
  if (tauri) {
    mkdirSync(join(repo, 'node_modules/.bin'), { recursive: true });
    executable(
      join(repo, 'node_modules/.bin/tauri'),
      '#!/bin/sh\nprintf "tauri-cli 2.13.0\\n"\n',
    );
  }
  return { root, repo };
}

function makeApp(repo) {
  mkdirSync(join(repo, APP_DIR), { recursive: true });
  writeFileSync(join(repo, APP_DIR, 'Info.plist'), '<plist/>\n');
}

function makeBin(
  t,
  root,
  { host = 'Darwin', arch = 'arm64', tools = true, rustTarget = true } = {},
) {
  const bin = join(root, 'bin');
  mkdirSync(bin, { recursive: true });
  symlinkSync(process.execPath, join(bin, 'node'));
  for (const name of ['cat', 'chmod', 'mkdir', 'mktemp', 'mv']) {
    symlinkSync(realCommand(name), join(bin, name));
  }
  executable(
    join(bin, 'uname'),
    `#!/bin/sh
case "$1" in
  -s) printf '${host}\\n' ;;
  -m) printf '${arch}\\n' ;;
  -r) printf '${host === 'Darwin' ? '24.0.0' : '6.17.0'}\\n' ;;
  *) printf '${host}\\n' ;;
esac
`,
  );
  if (!tools) return bin;

  executable(join(bin, 'sw_vers'), '#!/bin/sh\nprintf "15.2\\n"\n');
  executable(
    join(bin, 'xcodebuild'),
    `#!/bin/sh
printf 'xcodebuild %s\\n' "$*" >> "$FAKE_LOG"
if [ "$1" = -version ]; then
  printf 'Xcode 16.2\\nBuild version 16C5032a\\n'
  exit 0
fi
printf 'unexpected direct xcodebuild invocation\\n' >&2
exit 97
`,
  );
  executable(join(bin, 'xcodegen'), '#!/bin/sh\nprintf "Version: 2.42.0\\n"\n');
  executable(join(bin, 'pod'), '#!/bin/sh\nprintf "1.16.2\\n"\n');
  executable(
    join(bin, 'plutil'),
    `#!/bin/sh
printf 'plutil %s\\n' "$*" >> "$FAKE_LOG"
if [ "\${FAKE_PLUTIL_FAIL:-0}" = 1 ]; then
  exit 1
fi
if [ "$1" = -extract ] && [ "$2" = CFBundleIdentifier ]; then
  printf '%s\\n' "\${FAKE_BUNDLE_ID:-${APP_ID}}"
  exit 0
fi
exit 1
`,
  );
  executable(
    join(bin, 'rustup'),
    `#!/bin/sh
printf 'rustup %s\\n' "$*" >> "$FAKE_LOG"
if [ "$1" = --version ]; then
  printf 'rustup 1.28.1\\n'
  exit 0
fi
if [ "$1" = target ] && [ "$2" = list ] && [ "$3" = --installed ]; then
  ${rustTarget ? "printf 'aarch64-apple-ios-sim\\n'" : ':'}
fi
exit 0
`,
  );
  executable(
    join(bin, 'xcrun'),
    `#!/bin/sh
printf 'xcrun %s\\n' "$*" >> "$FAKE_LOG"
printf 'simctl stdout: %s\\n' "$*"
if [ "$1" = simctl ] && [ "$2" = list ]; then
  if [ "$3" = runtimes ]; then
    printf 'iOS 18.2 (18.2 - 22C150) - com.apple.CoreSimulator.SimRuntime.iOS-18-2\\n'
  elif [ "$3" = devices ] && [ "$4" = booted ]; then
    printf '    iPhone 16 (${UDID}) (Booted)\\n'
  fi
fi
exit 0
`,
  );
  executable(
    join(bin, 'npm'),
    `#!/bin/sh
printf 'npm %s\\n' "$*" >> "$FAKE_LOG"
case " $* " in
  *" ci "*)
    mkdir -p node_modules/.bin
    cat > node_modules/.bin/tauri <<'TAURI'
#!/bin/sh
printf 'tauri-cli 2.13.0\\n'
TAURI
    chmod +x node_modules/.bin/tauri
    ;;
  *" ios init "*)
    mkdir -p ${PROJECT_DIR}/xcshareddata/xcschemes
    : > ${SCHEME}
    ;;
  *" ios build "*)
    mkdir -p ${APP_DIR}
    ;;
esac
exit 0
`,
  );
  return bin;
}

function runLane(repo, bin, root, action, extraEnv = {}) {
  return spawnSync('/bin/bash', [IOS, action, join(root, `out-${action}`)], {
    cwd: repo,
    encoding: 'utf8',
    env: {
      ...process.env,
      PATH: bin,
      HOME: join(root, 'home'),
      FAKE_LOG: join(root, 'commands.log'),
      MINIMA_NATIVE_COMMIT: COMMIT,
      MINIMA_IOS_UDID: UDID,
      MINIMA_FOLIATE_SOURCE: join(repo, 'foliate.tar.gz'),
      ...extraEnv,
    },
  });
}

function readProvenance(root, action) {
  return JSON.parse(
    readFileSync(join(root, `out-${action}`, 'provenance.json'), 'utf8'),
  );
}

function readCommandLog(root) {
  const path = join(root, 'commands.log');
  return existsSync(path) ? readFileSync(path, 'utf8') : '';
}

function readLaneLog(root, action) {
  const path = join(root, `out-${action}`, `ios-${action}.log`);
  return existsSync(path) ? readFileSync(path, 'utf8') : '';
}

test('preflight succeeds on a prepared Apple Silicon simulator host', (t) => {
  const { root, repo } = makeRepo(t);
  const bin = makeBin(t, root);
  const result = runLane(repo, bin, root, 'preflight');

  assert.equal(result.status, 0, result.stderr);
  const provenance = readProvenance(root, 'preflight');
  const serialized = JSON.stringify(provenance);
  assert.equal(provenance.target, 'ios');
  assert.equal(provenance.commit, COMMIT);
  assert.equal(provenance.result.disposition, 'pending');
  assert.equal(provenance.result.blocker, null);
  assert.equal(provenance.lockProof, null);
  assert.equal(provenance.result.native.appId, APP_ID);
  assert.equal(provenance.result.native.fixtureSha256, FIXTURE_SHA);
  for (const step of ['build', 'install', 'launch', 'import', 'open', 'navigate', 'reopen', 'sqlite']) {
    assert.equal(provenance.result.native.steps[step], 'not-run', step);
  }
  assert.equal(provenance.tools['simulator selection'], 'explicit booted UDID (redacted)');
  assert.equal(provenance.tools['tauri-cli'], 'tauri-cli 2.13.0');
  assert.equal(provenance.tools['rustup'], 'rustup 1.28.1');
  assert.match(provenance.generation.command, UNKNOWN);
  assert.equal(provenance.runtime.os, 'macOS');
  assert.equal(provenance.runtime.arch, 'arm64');
  assert.equal(provenance.runtime.deviceClass, 'iOS simulator');
  assert.match(provenance.runtime.webview, UNKNOWN);
  assert.ok(provenance.commands.includes('xcrun simctl list devices booted'));
  assert.ok(!serialized.includes(UDID), 'the simulator UDID is redacted');
  assert.equal(existsSync(join(repo, 'src-tauri/gen')), false, 'preflight is read-only');
});

test('generate from a clean checkout installs the CLI via npm ci before init', (t) => {
  const { root, repo } = makeRepo(t, { tauri: false });
  const bin = makeBin(t, root);
  assert.equal(existsSync(join(repo, 'node_modules/.bin/tauri')), false);

  const result = runLane(repo, bin, root, 'generate');

  assert.equal(result.status, 0, result.stderr);
  const provenance = readProvenance(root, 'generate');
  assert.equal(provenance.result.disposition, 'pending');
  assert.equal(
    provenance.generation.command,
    'npm run tauri -- ios init --ci --skip-targets-install',
  );
  assert.equal(provenance.tools['tauri-cli'], 'tauri-cli 2.13.0');
  assert.deepEqual(provenance.generation.inputs, [
    { ref: 'package-lock.json', sha256: null },
    { ref: 'src-tauri/Cargo.lock', sha256: null },
    { ref: 'MINIMA_FOLIATE_SOURCE', sha256: null },
  ]);
  const log = readCommandLog(root);
  const ci = log.indexOf('npm ci');
  const init = log.indexOf('npm run tauri -- ios init --ci --skip-targets-install');
  assert.ok(ci >= 0, 'npm ci ran');
  assert.ok(init > ci, 'init ran after the locked install');
  assert.doesNotMatch(log, /ios build/);
  assert.ok(existsSync(join(repo, SCHEME)), 'fake generator produced the minima_iOS scheme');
  assert.ok(existsSync(join(repo, 'node_modules/.bin/tauri')));
});

test('generate blocks before npm ci when the Rust simulator target is absent', (t) => {
  const { root, repo } = makeRepo(t);
  const bin = makeBin(t, root, { rustTarget: false });
  const result = runLane(repo, bin, root, 'generate');

  assert.equal(result.status, 2);
  const provenance = readProvenance(root, 'generate');
  assert.equal(provenance.result.disposition, 'blocked');
  assert.ok(
    provenance.result.blocker.missingTools.includes('Rust target aarch64-apple-ios-sim'),
  );
  assert.deepEqual(provenance.result.blocker.affectedIds, AFFECTED);
  assert.doesNotMatch(provenance.result.blocker.prerequisite, /local locked Tauri CLI/);
  assert.doesNotMatch(readCommandLog(root), /^npm ci$/m);
  assert.equal(existsSync(join(repo, 'src-tauri/gen')), false);
});

test('build keeps evidence pending until an operator supplies the package digest', (t) => {
  const { root, repo } = makeRepo(t);
  const bin = makeBin(t, root);
  mkdirSync(join(repo, `${PROJECT_DIR}/xcshareddata/xcschemes`), { recursive: true });
  writeFileSync(join(repo, SCHEME), '');

  const result = runLane(repo, bin, root, 'build');

  assert.equal(result.status, 0, result.stderr);
  const provenance = readProvenance(root, 'build');
  const command =
    'npm run tauri -- ios build --debug --target aarch64-sim --no-sign --ci -- --locked';
  assert.ok(provenance.commands.includes(command));
  assert.equal(provenance.result.disposition, 'pending');
  assert.equal(provenance.lockProof, null);
  assert.equal(provenance.result.native.steps.build, 'pending');
  assert.equal(provenance.result.native.package, null);
  assert.match(readLaneLog(root, 'build'), /package archive.*operator-owned/i);
  assert.match(readCommandLog(root), new RegExp(`^${command}$`, 'm'));
  assert.match(readCommandLog(root), /xcodebuild -version/);
  assert.ok(existsSync(join(repo, APP_DIR)));
});

test('a Linux host blocks with accurate provenance and no macOS claim', (t) => {
  const { root, repo } = makeRepo(t);
  const bin = makeBin(t, root, { host: 'Linux', arch: 'x86_64', tools: false });
  const result = runLane(repo, bin, root, 'preflight');

  assert.equal(result.status, 2);
  const provenance = readProvenance(root, 'preflight');
  const serialized = JSON.stringify(provenance);
  assert.equal(provenance.result.disposition, 'blocked');
  const missing = provenance.result.blocker.missingTools;
  for (const name of [
    'macOS (Darwin) host',
    'Apple Silicon (arm64) host',
    'xcodebuild',
    'Xcode licence acceptance and first launch',
    'xcodegen',
    'pod',
    'xcrun',
    'npm',
    'iOS simulator runtime',
    'rustup',
    'Rust target aarch64-apple-ios-sim',
    'booted simulator UDID (MINIMA_IOS_UDID)',
  ]) {
    assert.ok(missing.includes(name), `missing ${name}`);
  }
  assert.deepEqual(provenance.result.blocker.affectedIds, AFFECTED);
  assert.match(provenance.result.blocker.prerequisite, /local locked Tauri CLI/);
  assert.doesNotMatch(serialized, /AC-13/);
  assert.equal(provenance.runtime.os, 'Linux');
  assert.equal(provenance.runtime.arch, 'x86_64');
  assert.match(provenance.runtime.deviceClass, UNKNOWN);
  assert.match(provenance.runnerImage, /^unknown: Linux host/);
  assert.equal(provenance.result.native.appId, APP_ID);
  assert.equal(provenance.result.native.fixtureSha256, FIXTURE_SHA);
  for (const step of ['build', 'install', 'launch', 'import', 'open', 'navigate', 'reopen', 'sqlite']) {
    assert.equal(provenance.result.native.steps[step], 'not-run', step);
  }
  assert.ok(!serialized.includes(UDID), 'no unselected UDID is logged');
  assert.equal(existsSync(join(root, 'out-preflight', 'ios-preflight.log')), false);
  assert.equal(existsSync(join(repo, 'src-tauri/gen')), false);
});

test('a non-arm64 Darwin host blocks before generation', (t) => {
  const { root, repo } = makeRepo(t);
  const bin = makeBin(t, root, { host: 'Darwin', arch: 'x86_64' });
  const result = runLane(repo, bin, root, 'generate');

  assert.equal(result.status, 2);
  const provenance = readProvenance(root, 'generate');
  assert.ok(
    provenance.result.blocker.missingTools.includes('Apple Silicon (arm64) host'),
  );
  assert.deepEqual(provenance.result.blocker.affectedIds, AFFECTED);
  assert.doesNotMatch(readCommandLog(root), /^npm ci$/m);
});

test('a missing or unbooted simulator UDID blocks install/launch before simctl', (t) => {
  const { root, repo } = makeRepo(t);
  const bin = makeBin(t, root);
  const result = runLane(repo, bin, root, 'launch', { MINIMA_IOS_UDID: '' });

  assert.equal(result.status, 2);
  const provenance = readProvenance(root, 'launch');
  assert.equal(provenance.result.disposition, 'blocked');
  assert.ok(
    provenance.result.blocker.missingTools.includes(
      'booted simulator UDID (MINIMA_IOS_UDID)',
    ),
  );
  assert.deepEqual(provenance.result.blocker.affectedIds, AFFECTED);
  assert.equal(provenance.result.native.appId, APP_ID);
  const log = readCommandLog(root);
  assert.match(log, /xcodebuild -version/);
  assert.doesNotMatch(log, /simctl launch/);
  assert.doesNotMatch(log, /xcodebuild (build|archive|-scheme)/);
});

test('install and launch record observations and redact the UDID', (t) => {
  const { root, repo } = makeRepo(t);
  const bin = makeBin(t, root);
  makeApp(repo);

  const install = runLane(repo, bin, root, 'install');
  assert.equal(install.status, 0, install.stderr);
  const installProvenance = readProvenance(root, 'install');
  assert.equal(installProvenance.result.disposition, 'pending');
  assert.equal(installProvenance.result.native.steps.install, 'pass');
  assert.ok(
    installProvenance.commands.includes(`xcrun simctl install <UDID> ${APP_DIR}`),
  );
  assert.ok(!JSON.stringify(installProvenance).includes(UDID), 'provenance is redacted');
  assert.doesNotMatch(readLaneLog(root, 'install'), new RegExp(UDID));
  assert.match(readLaneLog(root, 'install'), /<UDID>/);

  const launch = runLane(repo, bin, root, 'launch');
  assert.equal(launch.status, 0, launch.stderr);
  const launchProvenance = readProvenance(root, 'launch');
  assert.equal(launchProvenance.result.disposition, 'pending');
  assert.equal(launchProvenance.result.native.steps.launch, 'pass');
  assert.ok(
    launchProvenance.commands.includes(`xcrun simctl launch <UDID> ${APP_ID}`),
  );
  assert.ok(!JSON.stringify(launchProvenance).includes(UDID), 'provenance is redacted');
  assert.doesNotMatch(readLaneLog(root, 'launch'), new RegExp(UDID));
  assert.match(readLaneLog(root, 'launch'), /<UDID>/);
});

test('the app identifier is compared as parsed JSON, not by substring', (t) => {
  const { root, repo } = makeRepo(t, {
    identifier: 'com.example.not-minima',
    // The exact expected value appears only outside the identifier field.
    note: APP_ID,
  });
  const bin = makeBin(t, root);
  const result = runLane(repo, bin, root, 'preflight');

  assert.equal(result.status, 2);
  const provenance = readProvenance(root, 'preflight');
  assert.ok(
    provenance.result.blocker.missingTools.includes(
      `application identifier ${APP_ID}`,
    ),
  );
  assert.deepEqual(provenance.result.blocker.affectedIds, AFFECTED);
});

test('a mismatched .app CFBundleIdentifier stops install and launch before simctl', (t) => {
  for (const action of ['install', 'launch']) {
    const { root, repo } = makeRepo(t);
    const bin = makeBin(t, root);
    makeApp(repo);

    const result = runLane(repo, bin, root, action, {
      FAKE_BUNDLE_ID: 'com.example.mismatch',
    });

    assert.notEqual(result.status, 0, `${action} must not succeed`);
    const provenance = readProvenance(root, action);
    assert.equal(provenance.result.disposition, 'fail');
    assert.ok(
      provenance.commands.some((command) =>
        command.includes('plutil -extract CFBundleIdentifier'),
      ),
    );
    assert.doesNotMatch(
      readCommandLog(root),
      new RegExp(`^xcrun simctl ${action}`, 'm'),
    );
    assert.doesNotMatch(
      provenance.commands.join('\n'),
      new RegExp(`xcrun simctl ${action}`),
    );
  }
});

test('an unverifiable .app CFBundleIdentifier blocks before simctl', (t) => {
  const { root, repo } = makeRepo(t);
  const bin = makeBin(t, root);
  makeApp(repo);

  const result = runLane(repo, bin, root, 'install', { FAKE_PLUTIL_FAIL: '1' });

  assert.equal(result.status, 2);
  const provenance = readProvenance(root, 'install');
  assert.equal(provenance.result.disposition, 'blocked');
  assert.ok(
    provenance.result.blocker.missingTools.includes(
      'verified .app CFBundleIdentifier (plutil)',
    ),
  );
  assert.deepEqual(provenance.result.blocker.affectedIds, AFFECTED);
  assert.doesNotMatch(readCommandLog(root), /simctl install/);
});

test('an unusable action log stops install and launch before the device command', (t) => {
  for (const action of ['install', 'launch']) {
    const { root, repo } = makeRepo(t);
    const bin = makeBin(t, root);
    makeApp(repo);
    const out = join(root, `out-${action}`);
    mkdirSync(out, { recursive: true });
    const log = join(out, `ios-${action}.log`);
    writeFileSync(log, '');
    chmodSync(log, 0o000);

    const result = runLane(repo, bin, root, action);

    assert.equal(result.status, 1, result.stderr);
    const provenance = readProvenance(root, action);
    assert.equal(provenance.result.disposition, 'fail');
    assert.doesNotMatch(
      readCommandLog(root),
      new RegExp(`^xcrun simctl ${action}`, 'm'),
    );
    assert.doesNotMatch(
      provenance.commands.join('\n'),
      new RegExp(`xcrun simctl ${action}`),
    );
  }
});

test('static policy: no direct Xcode build, scaffold writer, dev URL, IPC or licence acceptance', () => {
  const source = readFileSync(IOS, 'utf8');

  assert.match(source, /^#!\/usr\/bin\/env bash/);
  assert.match(source, /io\.github\.paolosantucci\.minima/);
  assert.match(source, /ios init --ci --skip-targets-install/);
  assert.match(source, /ios build --debug --target aarch64-sim --no-sign --ci -- --locked/);
  assert.match(source, /aarch64-apple-ios-sim/);
  assert.match(source, /simctl install/);
  assert.match(source, /simctl launch/);
  assert.match(source, /MINIMA_IOS_UDID/);
  assert.match(source, /MINIMA_NATIVE_COMMIT/);
  assert.match(source, /MINIMA_FOLIATE_SOURCE/);
  assert.match(source, /<UDID>/);
  assert.match(source, /plutil -extract CFBundleIdentifier raw -o -/);
  assert.match(source, /Info\.plist/);
  assert.match(source, /IOS PLAT AC-01 G1/);
  assert.doesNotMatch(source, /AC-13/);

  assert.doesNotMatch(source, /xcodebuild\s+(build|archive|-scheme|-workspace|-project)/);
  assert.doesNotMatch(source, /simctl\s+(erase|delete|uninstall|shutdown|boot)\b/);
  assert.doesNotMatch(source, /\b(sudo|chmod|chown|security)\b/);
  assert.doesNotMatch(source, /-license\s+accept/);
  assert.doesNotMatch(source, /\bnpm\s+install\b/);
  assert.doesNotMatch(source, /devUrl|127\.0\.0\.1|https?:\/\//);
  assert.doesNotMatch(source, /\b(sqlite|invoke\(|plugin:)/);
  assert.doesNotMatch(source, /cat\s*>\s*["']?src-tauri/);
});

test('an absent exact commit is invalid invocation and writes no provenance', (t) => {
  const { root, repo } = makeRepo(t);
  const bin = makeBin(t, root);
  const result = runLane(repo, bin, root, 'preflight', { MINIMA_NATIVE_COMMIT: '' });

  assert.equal(result.status, 2);
  assert.match(result.stderr, /full 40-hex/);
  assert.equal(existsSync(join(root, 'out-preflight', 'provenance.json')), false);
});
