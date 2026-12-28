/* SPDX-License-Identifier: MPL-2.0 */
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  chmodSync,
  copyFileSync,
  existsSync,
  cpSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const LIB = fileURLToPath(new URL('./lib.sh', import.meta.url));
const SCRIPT = fileURLToPath(new URL('./android.sh', import.meta.url));
const FIXTURE = fileURLToPath(
  new URL('../../tests/fixtures/native-smoke/minima-smoke.epub', import.meta.url),
);
const COMMIT = '60eca289b480d88ba0f8c3fdc6ca11f464786148';
const APP_ID = 'io.github.paolosantucci.minima';
const APK_REL =
  'src-tauri/gen/android/app/build/outputs/apk/universal/debug/app-universal-debug.apk';
const DEVICE_LABEL =
  'disposable x86_64 emulator (emulator-N, ro.kernel.qemu=1, sys.boot_completed=1)';
const MOBILE_IOS_PLIST = fileURLToPath(
  new URL('../../src-tauri/Info.ios.plist', import.meta.url),
);
const MOBILE_ANDROID_FRAGMENT = fileURLToPath(
  new URL('../../src-tauri/mobile/android-intent-filter.xml', import.meta.url),
);
const TAURI_CONFIG = fileURLToPath(new URL('../../src-tauri/tauri.conf.json', import.meta.url));
const GENERATED_MANIFEST_REL = 'src-tauri/gen/android/app/src/main/AndroidManifest.xml';
const DEEP_LINK_FRAGMENT_REL = 'src-tauri/mobile/android-intent-filter.xml';
const ICONS = fileURLToPath(new URL('../../src-tauri/icons/', import.meta.url));
const KOTLIN = fileURLToPath(new URL('../../src-tauri/mobile/kotlin/', import.meta.url));
const KOTLIN_REL = 'src-tauri/mobile/kotlin';
const GENERATED_PACKAGE_REL = 'src-tauri/gen/android/app/src/main/java/io/github/paolosantucci/minima';
const ICONS_REL = 'src-tauri/icons/android';
const GENERATED_RES_REL = 'src-tauri/gen/android/app/src/main/res';
const TEMPLATE_ICON_DRAWABLES = [
  'drawable/ic_launcher_background.xml',
  'drawable-v24/ic_launcher_foreground.xml',
];

// Tauri's generated AndroidManifest shape: the deep-link filter must land
// inside this activity, not beside it.
const GENERATED_MANIFEST = `<?xml version="1.0" encoding="utf-8"?>
<manifest xmlns:android="http://schemas.android.com/apk/res/android">
    <application>
        <activity android:name=".MainActivity">
            <intent-filter>
                <action android:name="android.intent.action.MAIN" />
                <category android:name="android.intent.category.LAUNCHER" />
            </intent-filter>
        </activity>
    </application>
</manifest>
`;

// The platform files are authored here but compiled by no lane in this
// container. Parsing them with a real plist/XML reader keeps the assertion
// honest without pretending a mobile build ran.
const PLIST_DUMP = `
import json, plistlib, sys
with open(sys.argv[1], "rb") as handle:
    data = plistlib.load(handle)
print(json.dumps(data))
`;

const XML_DUMP = `
import json, sys, xml.etree.ElementTree as ET
ANDROID = "{http://schemas.android.com/apk/res/android}"
def walk(element):
    attributes = {
        (key[len(ANDROID):] if key.startswith(ANDROID) else key): value
        for key, value in element.attrib.items()
    }
    return {
        "tag": element.tag,
        "attributes": attributes,
        "children": [walk(child) for child in element],
    }
print(json.dumps(walk(ET.parse(sys.argv[1]).getroot())))
`;

function pythonJson(source, path) {
  const result = spawnSync('python3', ['-c', source, path], { encoding: 'utf8' });
  assert.equal(result.status, 0, `python3 could not read ${path}: ${result.stderr}`);
  return JSON.parse(result.stdout);
}

function countTag(node, tag) {
  return (
    (node.tag === tag ? 1 : 0) +
    node.children.reduce((total, child) => total + countTag(child, tag), 0)
  );
}

function manifestFixture(t, body = GENERATED_MANIFEST) {
  const root = mkdtempSync(join(tmpdir(), 'minima-android-manifest-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const manifest = join(root, 'AndroidManifest.xml');
  writeFileSync(manifest, body);
  return manifest;
}

function mergeFragment(manifest, fragment = MOBILE_ANDROID_FRAGMENT) {
  return spawnSync(
    '/bin/bash',
    ['-c', 'source "$1"; merge_android_intent_filter "$2" "$3"', 'merge', SCRIPT, manifest, fragment],
    { encoding: 'utf8' },
  );
}

function writeExecutable(path, body) {
  writeFileSync(path, `#!/usr/bin/env bash\nset -u\n${body}\n`, { mode: 0o755 });
}

const LOCAL_CLI_BODY = `printf 'local-tauri %s cwd=%s\\n' "$*" "$PWD" >>"$MINIMA_TEST_ARGV_LOG"
if [[ "\${MINIMA_TEST_FAIL_BUILD:-}" == 1 && "\${1:-}" == android && "\${2:-}" == build ]]; then
  echo 'simulated build failure' >&2
  exit 1
fi
if [[ "\${MINIMA_TEST_CREATE_APK:-}" == 1 && "\${1:-}" == android && "\${2:-}" == build ]]; then
  mkdir -p src-tauri/gen/android/app/build/outputs/apk/universal/debug
  printf 'fixture apk bytes\\n' > src-tauri/gen/android/app/build/outputs/apk/universal/debug/app-universal-debug.apk
fi
if [[ "\${1:-}" == android && "\${2:-}" == init ]]; then
  mkdir -p src-tauri/gen/android/app/src/main
  cat > src-tauri/gen/android/app/src/main/AndroidManifest.xml <<'MINIMA_MANIFEST'
<?xml version="1.0" encoding="utf-8"?>
<manifest xmlns:android="http://schemas.android.com/apk/res/android">
    <application>
        <activity android:name=".MainActivity">
            <intent-filter>
                <action android:name="android.intent.action.MAIN" />
                <category android:name="android.intent.category.LAUNCHER" />
            </intent-filter>
        </activity>
    </application>
</manifest>
MINIMA_MANIFEST
  if [[ "\${MINIMA_TEST_NO_ACTIVITY:-}" != 1 ]]; then
    mkdir -p src-tauri/gen/android/app/src/main/java/io/github/paolosantucci/minima
    echo 'class MainActivity : TauriActivity()' > src-tauri/gen/android/app/src/main/java/io/github/paolosantucci/minima/MainActivity.kt
  fi
  res=src-tauri/gen/android/app/src/main/res
  mkdir -p "$res/drawable" "$res/drawable-v24" "$res/mipmap-mdpi"
  echo '<color>#3DDC84</color>' > "$res/drawable/ic_launcher_background.xml"
  echo '<vector/>' > "$res/drawable-v24/ic_launcher_foreground.xml"
  echo 'template icon' > "$res/mipmap-mdpi/ic_launcher.png"
fi
if [[ "\${1:-}" == --version ]]; then echo 'tauri-cli 2.13.0'; fi
echo "cwd=$PWD"
exit 0`;

function fakeTools(bin, root) {
  writeExecutable(
    join(bin, 'java'),
    `echo 'openjdk version "21.0.2" 2025-01-21' >&2
exit 0`,
  );
  writeExecutable(
    join(bin, 'adb'),
    `printf 'adb %s\\n' "$*" >>"\${MINIMA_TEST_ARGV_LOG}"
if [[ "\${1:-}" == version ]]; then
  echo 'Android Debug Bridge version 1.0.41'
  exit 0
fi
if [[ "\${1:-}" == -s ]]; then
  echo "selected-serial=\${2:-}"
  case "$*" in
    *ro.kernel.qemu*) echo "\${MINIMA_TEST_QEMU:-1}" ;;
    *ro.product.cpu.abi*) echo "\${MINIMA_TEST_ABI:-x86_64}" ;;
    *sys.boot_completed*) echo "\${MINIMA_TEST_BOOT:-1}" ;;
    *ro.build.version.release*) echo "\${MINIMA_TEST_ANDROID_VERSION:-15}" ;;
    *pidof*) echo "\${MINIMA_TEST_PID-1234}" ;;
  esac
fi
exit 0`,
  );
  writeExecutable(
    join(bin, 'emulator'),
    `printf 'emulator %s\\n' "$*" >>"\${MINIMA_TEST_ARGV_LOG}"
if [[ "\${1:-}" == -version ]]; then
  echo 'Android emulator version 35.1.4'
fi
exit 0`,
  );
  writeExecutable(
    join(bin, 'sdkmanager'),
    `printf 'sdkmanager %s\\n' "$*" >>"\${MINIMA_TEST_ARGV_LOG}"
if [[ "\${1:-}" == --version ]]; then
  echo '9.0'
fi
exit 0`,
  );
  writeExecutable(
    join(bin, 'rustup'),
    `printf 'rustup %s\\n' "$*" >>"\${MINIMA_TEST_ARGV_LOG}"
case "\${1:-}" in
  --version) echo 'rustup 1.28.1' ;;
  target) printf 'x86_64-unknown-linux-gnu\\nx86_64-linux-android\\n' ;;
esac
exit 0`,
  );
  writeExecutable(
    join(bin, 'npm'),
    `printf 'npm %s cwd=%s foliate=%s\\n' "$*" "$PWD" "\${MINIMA_FOLIATE_SOURCE:-}" >>"\${MINIMA_TEST_ARGV_LOG}"
echo "npm-cwd=$PWD"
echo "npm-foliate=\${MINIMA_FOLIATE_SOURCE:-}"
if [[ "\${1:-}" == ci ]]; then
  mkdir -p node_modules/.bin
  cp "$MINIMA_TEST_LOCAL_CLI_TEMPLATE" node_modules/.bin/tauri
  chmod +x node_modules/.bin/tauri
fi
exit 0`,
  );
  writeExecutable(
    join(bin, 'tauri'),
    `printf 'path-tauri %s\\n' "$*" >>"\${MINIMA_TEST_ARGV_LOG}"
exit 99`,
  );
  writeExecutable(
    join(bin, 'aapt2'),
    `printf 'path-aapt2 %s\\n' "$*" >>"\${MINIMA_TEST_ARGV_LOG}"
echo "package: name='com.decoy.path' versionCode='1'"
exit 0`,
  );
}

function minimalPathBin(root) {
  const minimal = join(root, 'minimal-bin');
  mkdirSync(minimal);
  // `bash` runs the fake executables' `#!/usr/bin/env bash` shebangs; the rest
  // are what the shared helper needs on a path otherwise free of host tools.
  for (const name of ['node', 'mkdir', 'mktemp', 'mv', 'rm', 'sha256sum', 'cat', 'bash']) {
    const resolved = spawnSync('/bin/bash', ['--noprofile', '--norc', '-c', `command -v ${name}`], {
      encoding: 'utf8',
    }).stdout.trim();
    assert.ok(resolved, `test host needs ${name}`);
    symlinkSync(resolved, join(minimal, name));
  }
  return minimal;
}

function installLocalCli(repo, template) {
  const local = join(repo, 'node_modules', '.bin', 'tauri');
  mkdirSync(dirname(local), { recursive: true });
  copyFileSync(template, local);
  chmodSync(local, 0o755);
}

function setup(t, options = {}) {
  const root = mkdtempSync(join(tmpdir(), 'minima-android-lane-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));

  const repo = join(root, 'repo');
  const native = join(repo, 'scripts', 'native');
  mkdirSync(native, { recursive: true });
  copyFileSync(LIB, join(native, 'lib.sh'));
  copyFileSync(SCRIPT, join(native, 'android.sh'));
  writeFileSync(join(repo, 'package-lock.json'), '{}\n');
  mkdirSync(join(repo, 'src-tauri'), { recursive: true });
  writeFileSync(join(repo, 'src-tauri', 'Cargo.lock'), '# fixture lock\n');
  mkdirSync(join(repo, 'tests', 'fixtures', 'native-smoke'), { recursive: true });
  copyFileSync(FIXTURE, join(repo, 'tests', 'fixtures', 'native-smoke', 'minima-smoke.epub'));
  mkdirSync(join(repo, 'src-tauri', 'mobile'), { recursive: true });
  copyFileSync(MOBILE_ANDROID_FRAGMENT, join(repo, DEEP_LINK_FRAGMENT_REL));

  cpSync(join(ICONS, 'android'), join(repo, ICONS_REL), { recursive: true });
  cpSync(KOTLIN, join(repo, KOTLIN_REL), { recursive: true });

  const template = join(root, 'local-tauri-template');
  writeExecutable(template, LOCAL_CLI_BODY);
  if (options.localCli !== false) {
    installLocalCli(repo, template);
  }

  const bin = join(root, 'bin');
  mkdirSync(bin);
  fakeTools(bin, root);

  const sdk = join(root, 'sdk');
  for (const relative of [
    'platforms/android-37.0',
    'build-tools/36.0.0',
    'ndk/29.0.13846066',
    'licenses',
    'platform-tools',
    'emulator',
    'cmdline-tools/latest/bin',
  ]) {
    mkdirSync(join(sdk, relative), { recursive: true });
  }
  if (options.licenses !== false) {
    writeFileSync(join(sdk, 'licenses', 'android-sdk-license'), 'accepted\n');
  }
  if (options.aapt2 !== false) {
    writeExecutable(
      join(sdk, 'build-tools', '36.0.0', 'aapt2'),
      `printf 'aapt2 %s\\n' "$*" >>"\${MINIMA_TEST_ARGV_LOG}"
echo "package: name='\${MINIMA_TEST_AAPT2_PACKAGE:-io.github.paolosantucci.minima}' versionCode='1'"
exit 0`,
    );
  }

  const archive = join(root, 'foliate.tar.gz');
  writeFileSync(archive, 'fixture foliate archive\n');

  const argvLog = join(root, 'argv.log');
  const out = join(root, 'out');
  const env = {
    ...process.env,
    PATH: `${bin}:${process.env.PATH}`,
    ANDROID_SDK_ROOT: sdk,
    MINIMA_ANDROID_SERIAL: 'emulator-5554',
    MINIMA_FOLIATE_SOURCE: archive,
    MINIMA_NATIVE_COMMIT: COMMIT,
    MINIMA_TEST_ARGV_LOG: argvLog,
    MINIMA_TEST_LOCAL_CLI_TEMPLATE: template,
  };
  delete env.ANDROID_HOME;
  delete env.JAVA_HOME;
  delete env.MINIMA_TAURI_CLI;
  delete env.MINIMA_TESTED_COMMIT;

  if (options.serial === false) delete env.MINIMA_ANDROID_SERIAL;
  else if (typeof options.serial === 'string') env.MINIMA_ANDROID_SERIAL = options.serial;
  if (options.archive === false) delete env.MINIMA_FOLIATE_SOURCE;
  if (options.qemu !== undefined) env.MINIMA_TEST_QEMU = options.qemu;
  if (options.abi !== undefined) env.MINIMA_TEST_ABI = options.abi;
  if (options.boot !== undefined) env.MINIMA_TEST_BOOT = options.boot;
  if (options.pid !== undefined) env.MINIMA_TEST_PID = options.pid;
  if (options.createApkOnBuild === true) env.MINIMA_TEST_CREATE_APK = '1';
  else delete env.MINIMA_TEST_CREATE_APK;
  if (options.failBuild === true) env.MINIMA_TEST_FAIL_BUILD = '1';
  else delete env.MINIMA_TEST_FAIL_BUILD;
  if (options.aapt2Package !== undefined) env.MINIMA_TEST_AAPT2_PACKAGE = options.aapt2Package;
  else delete env.MINIMA_TEST_AAPT2_PACKAGE;

  if (options.tools === false) {
    env.PATH = minimalPathBin(root);
    delete env.ANDROID_SDK_ROOT;
    delete env.ANDROID_HOME;
    delete env.MINIMA_ANDROID_SERIAL;
    delete env.MINIMA_FOLIATE_SOURCE;
    rmSync(join(repo, 'node_modules'), { recursive: true, force: true });
  }

  if (options.failRedact === true) {
    const broken = join(root, 'broken-bin');
    mkdirSync(broken);
    writeExecutable(join(broken, 'sed'), 'exit 1');
    env.PATH = `${broken}:${env.PATH}`;
  }

  if (options.createApk === true) createApk(repo);

  return { root, repo, out, env, argvLog, sdk, archive, template };
}

function createApk(repo) {
  const apk = join(repo, APK_REL);
  mkdirSync(dirname(apk), { recursive: true });
  writeFileSync(apk, 'fixture apk bytes\n');
}

function runAndroid(harness, action, extra = {}) {
  return spawnSync('/bin/bash', [join(harness.repo, 'scripts', 'native', 'android.sh'), action, harness.out], {
    encoding: 'utf8',
    env: { ...harness.env, ...extra },
    timeout: 30_000,
  });
}

function argv(harness) {
  return existsSync(harness.argvLog) ? readFileSync(harness.argvLog, 'utf8') : '';
}

function provenance(harness) {
  return JSON.parse(readFileSync(join(harness.out, 'provenance.json'), 'utf8'));
}

function logText(harness, action) {
  const path = join(harness.out, `android-${action}.log`);
  return existsSync(path) ? readFileSync(path, 'utf8') : '';
}

function sha256File(path) {
  return createHash('sha256').update(readFileSync(path)).digest('hex');
}

test('preflight reports checkout-local tools and an unknown device class without a serial', (t) => {
  const harness = setup(t, { serial: false });
  const result = runAndroid(harness, 'preflight');

  assert.equal(result.status, 0, result.stderr);
  const report = provenance(harness);
  assert.equal(report.result.disposition, 'pending');
  assert.equal(report.result.native.appId, APP_ID);
  assert.match(report.result.native.fixtureSha256, /^[0-9a-f]{64}$/);
  assert.match(report.runtime.deviceClass, /^unknown: /);
  assert.equal(report.lockProof, null);
  assert.equal(report.result.blocker, null);
  assert.equal(report.tools['tauri-cli'], 'tauri-cli 2.13.0');
  assert.doesNotMatch(argv(harness), /path-tauri/);
  assert.doesNotMatch(report.commands.join('\n'), / android (init|build) /);
  assert.deepEqual(
    report.generation.inputs.map((input) => input.ref),
    [
      'package-lock.json',
      'src-tauri/Cargo.lock',
      'tests/fixtures/native-smoke/minima-smoke.epub',
    ],
  );
});

test('blocked preflight still carries the exact app id and fixture when present', (t) => {
  const harness = setup(t, { tools: false, localCli: false, archive: false, serial: false });
  const result = runAndroid(harness, 'preflight');

  assert.equal(result.status, 2, result.stderr);
  const report = provenance(harness);
  assert.equal(report.result.disposition, 'blocked');
  assert.equal(report.result.native.appId, APP_ID);
  assert.match(report.result.native.fixtureSha256, /^[0-9a-f]{64}$/);
  for (const step of ['build', 'install', 'launch', 'import', 'open', 'navigate', 'reopen', 'sqlite']) {
    assert.equal(report.result.native.steps[step], 'not-run', step);
  }
  const missing = report.result.blocker.missingTools;
  for (const expected of [
    'java',
    'sdkmanager',
    'emulator',
    'adb',
    'rustup',
    'ANDROID_SDK_ROOT or ANDROID_HOME',
    'npm',
    'MINIMA_FOLIATE_SOURCE (absolute readable archive)',
  ]) {
    assert.ok(missing.includes(expected), `missing ${expected}: ${missing.join(', ')}`);
  }
  assert.deepEqual(report.result.blocker.affectedIds, ['AND', 'PLAT', 'NFR', 'G1']);
  assert.doesNotMatch(report.commands.join('\n'), / android (init|build|install) /);
  assert.equal(argv(harness), '');
});

test('an unset JAVA_HOME never resolves java from the filesystem root', (t) => {
  // A host JDK outside the selected toolchain must not satisfy the prerequisite
  // just because `/bin/java` happens to exist (GitHub's Ubuntu runners ship one).
  const source = readFileSync(SCRIPT, 'utf8');
  assert.doesNotMatch(source, /JAVA_HOME:-\}/);
  assert.match(source, /resolve_tool java "\$\{JAVA_HOME:\+\$JAVA_HOME\/bin\/java\}"/);

  const harness = setup(t, { tools: false, archive: false, serial: false });
  const jdk = join(harness.root, 'jdk');
  mkdirSync(join(jdk, 'bin'), { recursive: true });
  writeExecutable(
    join(jdk, 'bin', 'java'),
    `echo 'openjdk version "21.0.2" 2025-01-21' >&2
exit 0`,
  );
  harness.env.JAVA_HOME = jdk;
  const result = runAndroid(harness, 'preflight');

  assert.equal(result.status, 2, result.stderr);
  const report = provenance(harness);
  assert.ok(!report.result.blocker.missingTools.includes('java'), 'JAVA_HOME satisfies java');
  assert.match(report.tools.java ?? '', /openjdk/);
});

test('preflight with a selected but not-running emulator keeps the device class unknown', (t) => {
  const harness = setup(t, { qemu: '0' });
  const result = runAndroid(harness, 'preflight');

  assert.equal(result.status, 0, result.stderr);
  assert.match(provenance(harness).runtime.deviceClass, /^unknown: /);
});

test('preflight with an incomplete node_modules blocks naming the local Tauri CLI', (t) => {
  const harness = setup(t, { localCli: false });
  mkdirSync(join(harness.repo, 'node_modules'));
  const result = runAndroid(harness, 'preflight');

  assert.equal(result.status, 2, result.stderr);
  assert.ok(
    provenance(harness).result.blocker.missingTools.includes(
      'local Tauri CLI (node_modules/.bin/tauri)',
    ),
  );
  assert.doesNotMatch(argv(harness), /path-tauri/);
});

test('generate on a clean checkout runs npm ci with the explicit archive, then the local CLI', (t) => {
  const harness = setup(t, { localCli: false });
  const result = runAndroid(harness, 'generate');

  assert.equal(result.status, 0, result.stderr);
  const calls = argv(harness);
  assert.match(calls, /npm ci cwd=.*\/repo foliate=.*foliate\.tar\.gz/);
  assert.match(calls, /local-tauri android init --ci --skip-targets-install cwd=.*\/repo/);
  assert.doesNotMatch(calls, /path-tauri/);
  assert.ok(existsSync(join(harness.repo, 'node_modules', '.bin', 'tauri')));

  const report = provenance(harness);
  assert.equal(report.result.disposition, 'pending');
  assert.equal(report.lockProof, null);
  assert.ok(report.commands.includes('MINIMA_FOLIATE_SOURCE=<foliate-archive> npm ci'));
  assert.match(report.generation.command, /^<repo>\/node_modules\/\.bin\/tauri android init --ci --skip-targets-install$/);
  const raw = JSON.stringify(report);
  assert.ok(!raw.includes(harness.repo), 'provenance redacts the checkout path');
  assert.ok(!raw.includes(harness.archive), 'provenance redacts the archive path');
  const log = logText(harness, 'generate');
  assert.match(log, /<repo>/);
  assert.match(log, /<foliate-archive>/);
  assert.ok(!log.includes(harness.repo));
  assert.ok(!log.includes(harness.archive));
});

test('generate without MINIMA_FOLIATE_SOURCE is blocked before npm ci', (t) => {
  const harness = setup(t, { archive: false });
  const result = runAndroid(harness, 'generate');

  assert.equal(result.status, 2, result.stderr);
  assert.ok(
    provenance(harness).result.blocker.missingTools.includes(
      'MINIMA_FOLIATE_SOURCE (absolute readable archive)',
    ),
  );
  assert.doesNotMatch(argv(harness), /npm ci/);
});

test('authored-not-compiled iOS plist declares exactly one minima URL scheme', () => {
  const raw = readFileSync(MOBILE_IOS_PLIST, 'utf8');
  const plist = pythonJson(PLIST_DUMP, MOBILE_IOS_PLIST);

  assert.ok(Array.isArray(plist.CFBundleURLTypes), 'CFBundleURLTypes is an array');
  assert.equal(plist.CFBundleURLTypes.length, 1, 'exactly one CFBundleURLTypes entry');
  assert.deepEqual(plist.CFBundleURLTypes[0].CFBundleURLSchemes, ['minima']);
  assert.equal((raw.match(/CFBundleURLTypes/g) ?? []).length, 1);
  assert.doesNotMatch(raw, /client[_-]?secret/i);
  assert.doesNotMatch(raw, /api[_-]?key|password|token/i);
});

test('authored-not-compiled Android fragment declares one VIEW/BROWSABLE/DEFAULT minima filter', () => {
  const raw = readFileSync(MOBILE_ANDROID_FRAGMENT, 'utf8');
  const fragment = pythonJson(XML_DUMP, MOBILE_ANDROID_FRAGMENT);

  assert.equal(countTag(fragment, 'intent-filter'), 1, 'exactly one intent-filter');
  const actions = fragment.children.filter((child) => child.tag === 'action');
  const categories = fragment.children.filter((child) => child.tag === 'category');
  const data = fragment.children.filter((child) => child.tag === 'data');
  assert.equal(actions.length, 1);
  assert.equal(actions[0].attributes.name, 'android.intent.action.VIEW');
  assert.deepEqual(
    categories.map((category) => category.attributes.name).sort(),
    ['android.intent.category.BROWSABLE', 'android.intent.category.DEFAULT'],
  );
  assert.deepEqual(data.map((element) => element.attributes), [
    { scheme: 'minima', host: 'oauth' }, { scheme: 'minima', host: 'highlight' },
  ]);
  assert.doesNotMatch(raw, /client[_-]?secret/i);
});

test('authored-not-compiled Android merge applied twice keeps exactly one fragment', (t) => {
  const manifest = manifestFixture(t);

  for (let run = 1; run <= 2; run += 1) {
    const result = mergeFragment(manifest);
    assert.equal(result.status, 0, `merge run ${run}: ${result.stderr}`);
  }

  const merged = readFileSync(manifest, 'utf8');
  assert.equal((merged.match(/android:scheme="minima"/g) ?? []).length, 2);
  assert.equal((merged.match(/android:host="oauth"/g) ?? []).length, 1);
  assert.equal((merged.match(/android\.intent\.action\.VIEW/g) ?? []).length, 1);
  const tree = pythonJson(XML_DUMP, manifest);
  assert.equal(countTag(tree, 'intent-filter'), 2, 'launcher filter plus one deep link');
  const deepLink = [];
  const collect = (node) => {
    if (node.tag === 'intent-filter' &&
      node.children.some((child) =>
        child.tag === 'data' &&
        child.attributes.scheme === 'minima' &&
        child.attributes.host === 'oauth')) {
      deepLink.push(node);
    }
    node.children.forEach(collect);
  };
  collect(tree);
  assert.equal(deepLink.length, 1);
});

test('authored-not-compiled Android merge leaves an already-merged manifest byte-identical', (t) => {
  const manifest = manifestFixture(t);
  const first = mergeFragment(manifest);
  assert.equal(first.status, 0, first.stderr);

  const before = createHash('sha256').update(readFileSync(manifest)).digest('hex');
  const second = mergeFragment(manifest);
  assert.equal(second.status, 0, second.stderr);
  assert.equal(
    createHash('sha256').update(readFileSync(manifest)).digest('hex'),
    before,
  );
});

for (const [registration, host] of [['scheme-only', ''], ['callback-only', ' android:host="oauth"']]) test(`authored-not-compiled Android merge rejects a stale ${registration} registration`, (t) => {
  const stale = GENERATED_MANIFEST.replace(
    '        </activity>',
    `            <intent-filter>
                <action android:name="android.intent.action.VIEW" />
                <category android:name="android.intent.category.DEFAULT" />
                <category android:name="android.intent.category.BROWSABLE" />
                <data android:scheme="minima"${host} />
            </intent-filter>
        </activity>`,
  );
  const manifest = manifestFixture(t, stale);
  const before = createHash('sha256').update(readFileSync(manifest)).digest('hex');

  const result = mergeFragment(manifest);
  assert.equal(result.status, 2, result.stderr);
  assert.equal(
    createHash('sha256').update(readFileSync(manifest)).digest('hex'),
    before,
    'a stale over-broad filter is not silently duplicated',
  );
});

test('generate merges the reviewed fragment after android init', (t) => {
  const harness = setup(t, { localCli: false });
  const result = runAndroid(harness, 'generate');

  assert.equal(result.status, 0, result.stderr);
  const manifest = readFileSync(join(harness.repo, GENERATED_MANIFEST_REL), 'utf8');
  assert.equal((manifest.match(/android:scheme="minima"/g) ?? []).length, 2);
  assert.equal((manifest.match(/android:host="oauth"/g) ?? []).length, 1);
  assert.match(argv(harness), /local-tauri android init/);
});

test('generate puts the reviewed Kotlin sources over the template activity', (t) => {
  const harness = setup(t, { localCli: false });
  const result = runAndroid(harness, 'generate');

  assert.equal(result.status, 0, result.stderr);
  for (const name of readdirSync(KOTLIN)) {
    assert.equal(
      readFileSync(join(harness.repo, GENERATED_PACKAGE_REL, name), 'utf8'),
      readFileSync(join(KOTLIN, name), 'utf8'),
      name,
    );
  }
});

test('generate fails when the template activity is not where the sources go', (t) => {
  const harness = setup(t, { localCli: false });
  const result = runAndroid(harness, 'generate', { MINIMA_TEST_NO_ACTIVITY: '1' });

  assert.equal(result.status, 1, result.stderr);
  assert.ok(!existsSync(join(harness.repo, GENERATED_PACKAGE_REL)));
});

test('the Kotlin plugin of the export has every command the Rust side calls', () => {
  const kotlin = readFileSync(join(KOTLIN, 'ExportPlugin.kt'), 'utf8');
  const rust = ['vault_android.rs', 'note_share.rs']
    .map((name) => readFileSync(join(KOTLIN, '../../src', name), 'utf8')).join('\n');
  const called = [...rust.matchAll(/\.(?:call|ask)\(\s*"(\w+)"/g)].map((match) => match[1]);
  const offered = [...kotlin.matchAll(/@Command\s+fun (\w+)\(/g)].map((match) => match[1]);
  assert.deepEqual([...new Set(called)].sort(), offered.sort());
});

test('generate replaces the template launcher icons with the tracked brand set', (t) => {
  const harness = setup(t, { localCli: false });
  const result = runAndroid(harness, 'generate');

  assert.equal(result.status, 0, result.stderr);
  const res = join(harness.repo, GENERATED_RES_REL);
  const tracked = readdirSync(join(ICONS, 'android'), { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) => join(entry.parentPath, entry.name).slice(join(ICONS, 'android').length + 1));
  assert.ok(tracked.length > 0);
  for (const name of tracked) {
    assert.equal(sha256File(join(res, name)), sha256File(join(ICONS, 'android', name)), name);
  }
  for (const name of TEMPLATE_ICON_DRAWABLES) assert.ok(!existsSync(join(res, name)), name);
});

test('generate fails when the tracked brand icon set is missing', (t) => {
  const harness = setup(t, { localCli: false });
  rmSync(join(harness.repo, ICONS_REL), { recursive: true, force: true });
  const result = runAndroid(harness, 'generate');

  assert.equal(result.status, 1, result.stderr);
  assert.notEqual(provenance(harness).result.disposition, 'pending');
});

test('tracked Android launcher icons come from the washi brand source', () => {
  const brand = readFileSync(join(ICONS, 'minima-washi.svg'), 'utf8');
  const foreground = readFileSync(join(ICONS, 'minima-washi-foreground.svg'), 'utf8');
  for (const id of ['monogram', 'bookmark']) {
    const path = brand.match(new RegExp(`<path id="${id}"[^\n]*/>`))?.[0];
    assert.ok(path && foreground.includes(path), `foreground ${id} matches the brand path`);
  }
  assert.doesNotMatch(foreground, /id="background"/);
  assert.match(
    readFileSync(join(ICONS, 'android', 'values', 'ic_launcher_background.xml'), 'utf8'),
    /<color name="ic_launcher_background">#F7F1E5<\/color>/,
  );
  const adaptive = readFileSync(join(ICONS, 'android', 'mipmap-anydpi-v26', 'ic_launcher.xml'), 'utf8');
  assert.match(adaptive, /@mipmap\/ic_launcher_foreground/);
  assert.match(adaptive, /@color\/ic_launcher_background/);
  for (const density of ['mdpi', 'hdpi', 'xhdpi', 'xxhdpi', 'xxxhdpi']) {
    for (const name of ['ic_launcher.png', 'ic_launcher_round.png', 'ic_launcher_foreground.png']) {
      assert.ok(existsSync(join(ICONS, 'android', `mipmap-${density}`, name)), `${density}/${name}`);
    }
  }
});

test('desktop tauri.conf.json registers no mobile deep-link scheme', () => {
  const raw = readFileSync(TAURI_CONFIG, 'utf8');
  assert.doesNotMatch(raw, /deep[-_]?link/i);
  assert.doesNotMatch(raw, /minima:\/\//i);
  assert.doesNotMatch(raw, /CFBundleURLTypes/);
});

test('build validates the APK and digest before marking the step passed', (t) => {
  const harness = setup(t, { createApkOnBuild: true });
  const result = runAndroid(harness, 'build');

  assert.equal(result.status, 0, result.stderr);
  const report = provenance(harness);
  assert.equal(report.result.disposition, 'pending');
  assert.equal(report.result.native.steps.build, 'pass');
  assert.match(
    report.generation.command,
    /^<repo>\/node_modules\/\.bin\/tauri android build --ci --debug --target x86_64 --apk -- --locked$/,
  );
  assert.equal(report.lockProof, null);
  const apk = join(harness.repo, APK_REL);
  assert.deepEqual(report.result.native.package, {
    ref: APK_REL,
    sha256: sha256File(apk),
  });
  assert.doesNotMatch(argv(harness), /path-tauri/);
  const raw = JSON.stringify(report);
  assert.ok(!raw.includes(harness.repo));
  assert.ok(!raw.includes(harness.archive));
  assert.ok(!raw.includes('emulator-5554'));
  const log = logText(harness, 'build');
  assert.match(log, /<repo>/);
  assert.ok(!log.includes(harness.repo));
  assert.ok(!log.includes(harness.archive));
});

test('a successful CLI build without an APK fails and leaves build not-run', (t) => {
  const harness = setup(t, { createApkOnBuild: false });
  const result = runAndroid(harness, 'build');

  assert.equal(result.status, 1);
  const report = provenance(harness);
  assert.equal(report.result.disposition, 'fail');
  assert.equal(report.result.native.steps.build, 'not-run');
  assert.equal(report.result.native.package, null);
});

test('a CLI build failure exits 1 with a redacted log', (t) => {
  const harness = setup(t, { failBuild: true });
  const result = runAndroid(harness, 'build');

  assert.equal(result.status, 1);
  const report = provenance(harness);
  assert.equal(report.result.disposition, 'fail');
  assert.equal(report.result.native.steps.build, 'not-run');
  assert.match(logText(harness, 'build'), /simulated build failure/);
  assert.ok(!logText(harness, 'build').includes(harness.repo));
});

test('build on a clean checkout is blocked naming the missing local Tauri CLI', (t) => {
  const harness = setup(t, { localCli: false });
  const result = runAndroid(harness, 'build');

  assert.equal(result.status, 2, result.stderr);
  assert.ok(
    provenance(harness).result.blocker.missingTools.includes(
      'local Tauri CLI (node_modules/.bin/tauri)',
    ),
  );
  assert.doesNotMatch(argv(harness), /local-tauri|path-tauri/);
});

test('install rejects a physical-device serial before adb install', (t) => {
  const harness = setup(t, { serial: 'R58M1234', createApk: true });
  const result = runAndroid(harness, 'install');

  assert.equal(result.status, 2, result.stderr);
  const report = provenance(harness);
  assert.equal(report.result.disposition, 'blocked');
  assert.ok(report.result.blocker.missingTools.includes(DEVICE_LABEL));
  assert.match(report.runtime.deviceClass, /^unknown: /);
  assert.doesNotMatch(argv(harness), / install /);
});

test('install rejects an emulator whose ro.kernel.qemu is not 1 before adb install', (t) => {
  const harness = setup(t, { qemu: '0', createApk: true });
  const result = runAndroid(harness, 'install');

  assert.equal(result.status, 2, result.stderr);
  assert.ok(provenance(harness).result.blocker.missingTools.includes(DEVICE_LABEL));
  assert.doesNotMatch(argv(harness), / install /);
});

test('install rejects an emulator with a non-x86_64 ABI before adb install', (t) => {
  const harness = setup(t, { abi: 'arm64-v8a', createApk: true });
  const result = runAndroid(harness, 'install');

  assert.equal(result.status, 2, result.stderr);
  assert.ok(provenance(harness).result.blocker.missingTools.includes(DEVICE_LABEL));
  assert.doesNotMatch(argv(harness), / install /);
});

test('install rejects an APK whose embedded package is not minima', (t) => {
  const harness = setup(t, { createApk: true, aapt2Package: 'com.example.stale' });
  const result = runAndroid(harness, 'install');

  assert.equal(result.status, 1);
  const report = provenance(harness);
  assert.equal(report.result.disposition, 'fail');
  assert.equal(report.result.native.steps.install, 'not-run');
  assert.match(argv(harness), /aapt2 dump badging .*app-universal-debug\.apk/);
  assert.doesNotMatch(argv(harness), / install /);
});

test('install blocks when the trusted SDK aapt2 verifier is unavailable', (t) => {
  const harness = setup(t, { createApk: true, aapt2: false });
  const result = runAndroid(harness, 'install');

  assert.equal(result.status, 2, result.stderr);
  const report = provenance(harness);
  assert.equal(report.result.disposition, 'blocked');
  assert.ok(
    report.result.blocker.missingTools.includes('Android SDK build-tools 36.0.0 aapt2'),
  );
  assert.doesNotMatch(argv(harness), /aapt2 dump|path-aapt2| install /);
});

test('incompatible action log paths are rejected before install or launch', (t) => {
  for (const action of ['install', 'launch']) {
    const harness = setup(t, { createApk: true });
    mkdirSync(harness.out, { recursive: true });
    mkdirSync(join(harness.out, `android-${action}.log`));

    const result = runAndroid(harness, action);
    assert.equal(result.status, 2, result.stderr);
    assert.match(result.stderr, /not a regular file/);
    assert.equal(existsSync(join(harness.out, 'provenance.json')), false);
    assert.doesNotMatch(argv(harness), / install |am start|pidof/);
  }
});

test(
  'an unwritable action log header prevents install and launch',
  { skip: typeof process.getuid === 'function' && process.getuid() === 0 },
  (t) => {
    for (const action of ['install', 'launch']) {
      const harness = setup(t, { createApk: true });
      mkdirSync(harness.out, { recursive: true });
      const log = join(harness.out, `android-${action}.log`);
      writeFileSync(log, '');
      chmodSync(log, 0o444);

      const result = runAndroid(harness, action);
      assert.equal(result.status, 1, result.stderr);
      const report = provenance(harness);
      assert.equal(report.result.disposition, 'fail');
      assert.equal(report.result.native.steps[action], 'not-run');
      assert.doesNotMatch(argv(harness), / install |am start|pidof/);
      assert.doesNotMatch(report.commands.join('\n'), / install |am start|pidof/);
    }
  },
);

test('a sanitized log write failure fails provenance without marking install passed', (t) => {
  const harness = setup(t, { createApk: true, failRedact: true });
  const result = runAndroid(harness, 'install');

  assert.equal(result.status, 1);
  const report = provenance(harness);
  assert.equal(report.result.disposition, 'fail');
  assert.equal(report.result.native.steps.install, 'not-run');
  assert.match(argv(harness), / install /);
});

test('install and launch use the selected emulator, am start -W and pidof with redaction', (t) => {
  const harness = setup(t, { createApk: true });

  const install = runAndroid(harness, 'install');
  assert.equal(install.status, 0, install.stderr);
  let report = provenance(harness);
  assert.equal(report.result.native.steps.install, 'pass');
  assert.deepEqual(report.result.native.package, {
    ref: APK_REL,
    sha256: sha256File(join(harness.repo, APK_REL)),
  });
  assert.equal(report.runtime.deviceClass, 'disposable emulator (x86_64)');
  assert.match(argv(harness), /aapt2 dump badging .*app-universal-debug\.apk/);
  assert.doesNotMatch(argv(harness), /path-aapt2/);
  assert.match(argv(harness), /-s emulator-5554 install -r .*app-universal-debug\.apk/);
  let raw = JSON.stringify(report);
  assert.ok(!raw.includes('emulator-5554'), 'provenance redacts the serial');
  assert.ok(!raw.includes(harness.repo), 'provenance redacts the checkout path');
  assert.match(logText(harness, 'install'), /<serial>/);
  assert.match(logText(harness, 'install'), /<repo>/);
  assert.ok(!logText(harness, 'install').includes('emulator-5554'));
  assert.ok(!logText(harness, 'install').includes(harness.repo));

  const launch = runAndroid(harness, 'launch');
  assert.equal(launch.status, 0, launch.stderr);
  report = provenance(harness);
  assert.equal(report.result.native.steps.launch, 'pass');
  const calls = argv(harness);
  assert.match(calls, /-s emulator-5554 shell am start -W -n io\.github\.paolosantucci\.minima\/\.MainActivity/);
  assert.match(calls, /-s emulator-5554 shell pidof io\.github\.paolosantucci\.minima/);
  raw = JSON.stringify(report);
  assert.ok(!raw.includes('emulator-5554'));
  assert.ok(!logText(harness, 'launch').includes('emulator-5554'));
});

test('launch fails when pidof exposes no process', (t) => {
  const harness = setup(t, { pid: '', createApk: true });
  const result = runAndroid(harness, 'launch');

  assert.equal(result.status, 1);
  const report = provenance(harness);
  assert.equal(report.result.disposition, 'fail');
  assert.equal(report.result.native.steps.launch, 'not-run');
  assert.match(argv(harness), /shell am start -W/);
  assert.match(argv(harness), /shell pidof io\.github\.paolosantucci\.minima/);
});

test('missing MINIMA_NATIVE_COMMIT and invalid action exit 2 without provenance', (t) => {
  const harness = setup(t);

  const badAction = runAndroid(harness, 'deploy');
  assert.equal(badAction.status, 2);

  const missingCommit = spawnSync(
    '/bin/bash',
    [join(harness.repo, 'scripts', 'native', 'android.sh'), 'preflight', harness.out],
    {
      encoding: 'utf8',
      env: { ...harness.env, MINIMA_NATIVE_COMMIT: '' },
      timeout: 30_000,
    },
  );
  assert.equal(missingCommit.status, 2);
  assert.match(missingCommit.stderr, /MINIMA_NATIVE_COMMIT/);
  assert.equal(existsSync(join(harness.out, 'provenance.json')), false);
});

test('static policy: checkout-local CLI, emulator checks, redaction and no widening', () => {
  const source = readFileSync(SCRIPT, 'utf8');

  assert.doesNotMatch(source, /\bsudo\b/);
  assert.doesNotMatch(source, /\bsetcap\b/);
  assert.doesNotMatch(source, /\bchmod\b/);
  assert.doesNotMatch(source, /\bchown\b/);
  assert.doesNotMatch(source, /--licenses/);
  assert.doesNotMatch(source, /\byes\s*\|/);
  assert.doesNotMatch(source, /localhost|127\.0\.0\.1|devUrl|dev-url/i);
  assert.doesNotMatch(source, /\bnpm\s+install\b/);
  assert.doesNotMatch(source, /\bsqlite3?\b|CREATE TABLE|INSERT INTO/);
  assert.doesNotMatch(source, /\btauri-plugin-/);
  assert.doesNotMatch(source, /mkdir[^\n]*gen\/android/);
  assert.doesNotMatch(source, /native_set_lock_proof/);
  assert.doesNotMatch(source, /MINIMA_TAURI_CLI|MINIMA_TESTED_COMMIT/);
  assert.doesNotMatch(source, /resolve_tool tauri/);
  assert.doesNotMatch(source, /git -C|rev-parse/);
  assert.doesNotMatch(source, /pm clear|emu kill|wipe-data/);

  assert.match(source, /MINIMA_NATIVE_COMMIT/);
  assert.match(source, /MINIMA_FOLIATE_SOURCE/);
  assert.match(source, /npm ci/);
  assert.match(source, /node_modules\/\.bin\/tauri/);
  assert.match(source, /ro\.kernel\.qemu/);
  assert.match(source, /sys\.boot_completed/);
  assert.match(source, /x86_64/);
  assert.match(source, /am start -W/);
  assert.match(source, /pidof/);
  assert.match(source, /redact_text/);
  assert.match(source, /redact_log/);
  assert.match(source, /verify_apk_identity/);
  assert.match(source, /dump badging/);
  assert.match(source, /build-tools\/\$SDK_BUILD_TOOLS\/aapt2/);
  assert.doesNotMatch(source, /resolve_tool aapt2/);
  assert.doesNotMatch(source, /run_tauri|run_npm_ci/);
  assert.match(source, /run_action "\$ROOT"/);
  assert.match(source, /env MINIMA_FOLIATE_SOURCE="\$archive" "\$npm_cmd" ci/);
  assert.match(source, /x86_64-linux-android/);
  assert.match(source, /android-37/);
  assert.match(source, /36\.0\.0/);
  assert.match(source, /29\.0\.13846066/);
  assert.match(source, /io\.github\.paolosantucci\.minima/);
  assert.match(source, /app-universal-debug\.apk/);
  assert.match(source, /android build --ci --debug --target x86_64 --apk -- --locked/);
  assert.match(source, /tauri-cli 2\.13\.0/);
  assert.match(source, /cargo-mobile2 0\.23\.0/);
});

test('the Kotlin of the volume keys shares its names with the page and exposes two booleans', () => {
  const kotlin = readFileSync(join(KOTLIN, 'VolumeKeys.kt'), 'utf8');
  const page = readFileSync(fileURLToPath(new URL('../../src/lib/volume-keys.ts', import.meta.url)), 'utf8');
  for (const name of ['MinimaVolumeKeys', 'minima-volume-key']) {
    assert.ok(kotlin.includes(name) && page.includes(`'${name}'`), name);
  }
  assert.deepEqual(kotlin.match(/@JavascriptInterface\s+fun [^{]+/g), ['@JavascriptInterface\n  fun capture(on: Boolean) ']);
});

test('the Kotlin of the system bars shares its names with the page and exposes one boolean', () => {
  const kotlin = readFileSync(join(KOTLIN, 'SystemBars.kt'), 'utf8');
  const page = readFileSync(fileURLToPath(new URL('../../src/lib/system-bars.ts', import.meta.url)), 'utf8');
  assert.ok(kotlin.includes('"MinimaSystemBars"') && page.includes("'MinimaSystemBars'"));
  assert.ok(page.includes('.darkPage(') && page.includes('.hide('));
  assert.deepEqual(kotlin.match(/@JavascriptInterface\s+fun [^{]+/g), ['@JavascriptInterface\n  fun darkPage(dark: Boolean) ', '@JavascriptInterface\n  fun hide(hidden: Boolean) ']);
});

test('the system bars are never left to the system theme, which draws a band behind them', () => {
  const activity = readFileSync(join(KOTLIN, 'MainActivity.kt'), 'utf8');
  const bars = readFileSync(join(KOTLIN, 'SystemBars.kt'), 'utf8');
  assert.doesNotMatch(activity, /enableEdgeToEdge/);
  assert.doesNotMatch(bars, /enableEdgeToEdge\(\)|SystemBarStyle\.auto\(/);
});

test('the Kotlin of the insets shares its names with the page and only lets it ask', () => {
  const kotlin = readFileSync(join(KOTLIN, 'ShellInsets.kt'), 'utf8');
  const page = readFileSync(fileURLToPath(new URL('../../src/lib/shell-insets.ts', import.meta.url)), 'utf8');
  for (const name of ['MinimaInsets', 'minima-insets']) {
    assert.ok(kotlin.includes(name) && page.includes(`'${name}'`), name);
  }
  for (const side of ['top', 'right', 'bottom', 'left']) assert.ok(kotlin.includes(`${side}: `) && page.includes(`'${side}'`), side);
  assert.ok(kotlin.includes('reading: ') && page.includes('.reading'));
  assert.deepEqual(kotlin.match(/@JavascriptInterface\s+fun [^{]+/g), ['@JavascriptInterface\n  fun request() ']);
});
