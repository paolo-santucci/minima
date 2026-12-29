/* SPDX-License-Identifier: MPL-2.0 */
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync, unlinkSync, readFileSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const SCRIPT = fileURLToPath(new URL('./check-evidence.mjs', import.meta.url));
const ROOT = path.resolve(path.dirname(SCRIPT), '..');
// The governing spec moved to the archive when the short plan closed; the
// fixture only needs some existing repository source document.
const SPEC_PATH = 'docs/specs/archive/sp-20261212-locked-baseline-native-bring-up-spec.md';
const REGISTER = 'docs/evidence/register.json';
const COMMIT = '60eca289b480d88ba0f8c3fdc6ca11f464786148';
// M3 foreground synchronization is bound to the verified local code commit and
// may only be recorded at the deterministic tiers the repository exercised.
const M3_COMMIT = '1da5badd4fbdc204245cd3dda6d73126917e7a72';
const M3_TIERS = ['landed-component', 'product-wiring'];
const M3_ENVIRONMENTS = ['linux-library', 'browser-simulation'];
// M4 materialization and content lifecycle is bound to its verified code commit
// under the same deterministic tiers and environments as M3.
const M4_COMMIT = 'd8fe2669282649193e9c45ad3a89a75807ab7980';
const HEX40 = /^[0-9a-f]{40}$/;
const SHA = '4878cd5f04073af5046ea543da73a963a7f9e1a4b30ddc63ac86cea5adf02f38';
const RUN_URL = 'https://github.com/paolo-santucci/minima/actions/runs/48957737097';
const APP_ID = 'io.github.paolosantucci.minima';
const FLATPAK_APP_ID = 'io.github.paolo_santucci.minima';

const work = mkdtempSync(path.join(tmpdir(), 'minima-evidence-'));
let counter = 0;

after(() => rmSync(work, { recursive: true, force: true }));

const FAMILIES = [
  'PRD', 'UX', 'PLAT', 'LIB', 'READ', 'TIME', 'ANN', 'OBS', 'SYN',
  'DBX', 'DAV', 'DAT', 'ARC', 'IOS', 'AND', 'SEC', 'NFR', 'ERR'
];
const LINUX = ['LINUX-14.3'];
const ACCEPTANCE = Array.from({ length: 16 }, (_, i) => `AC-${String(i + 1).padStart(2, '0')}`);
const GATES = Array.from({ length: 7 }, (_, i) => `G${i + 1}`);
const EXCLUSIONS = ['DRM', 'UX-016', 'LIB-007', 'ANN-006', 'OBS-009', 'DAT-005', 'TIME-004', 'SYN-028'];
const REQUIRED_IDS = [...FAMILIES, ...LINUX, ...ACCEPTANCE, ...GATES, ...EXCLUSIONS];

function runtime(overrides = {}) {
  return {
    os: 'Linux',
    version: '6.8.0',
    arch: 'x86_64',
    deviceClass: 'container',
    webview: 'WebKitGTK 2.44.0',
    ...overrides
  };
}

function unknownRuntime() {
  return {
    os: 'unknown: no Android host',
    version: 'unknown: no Android runtime',
    arch: 'unknown: no device provisioned',
    deviceClass: 'unknown: no emulator provisioned',
    webview: 'unknown: application not launched'
  };
}

function obligation(id, kind, options = {}) {
  return {
    id,
    kind,
    source: `${SPEC_PATH}#${id}`,
    scope: 'in-scope',
    state: 'open',
    supporting: [],
    closing: [],
    ...options
  };
}

function obligations() {
  return [
    ...FAMILIES.map((id) => obligation(id, 'family')),
    ...LINUX.map((id) => obligation(id, 'linux')),
    ...ACCEPTANCE.map((id) => obligation(id, 'acceptance')),
    ...GATES.map((id) => obligation(id, 'gate')),
    ...EXCLUSIONS.map((id) => obligation(id, 'exclusion', {
      source: `${SPEC_PATH}#excluded`,
      scope: 'out-of-scope',
      state: 'excluded'
    }))
  ];
}

function nativeEvidence(target, blocked) {
  const step = blocked ? 'not-run' : 'pass';
  return {
    target,
    appId: target === 'flatpak' ? FLATPAK_APP_ID : APP_ID,
    package: blocked ? null : { ref: SPEC_PATH, sha256: SHA },
    fixtureSha256: SHA,
    steps: {
      build: step,
      install: step,
      launch: step,
      import: step,
      open: step,
      navigate: step,
      reopen: step,
      sqlite: step
    }
  };
}

function evidenceList() {
  return [
    {
      id: 'baseline-ci',
      artifact: { ref: RUN_URL, sha256: null },
      commit: COMMIT,
      tier: 'landed-component',
      environment: 'browser-simulation',
      runtime: runtime({ os: 'unknown: executed in CI browser', deviceClass: 'browser' }),
      provider: 'n/a',
      disposition: 'pass',
      reachedPath: null,
      blocker: null,
      native: null
    },
    {
      id: 'source-reached-wiring',
      artifact: { ref: SPEC_PATH, sha256: null },
      commit: COMMIT,
      tier: 'product-wiring',
      environment: 'source-review',
      runtime: runtime(),
      provider: 'n/a',
      disposition: 'pass',
      reachedPath: 'src/lib/reader/reader.ts',
      blocker: null,
      native: null
    },
    {
      id: 'local-native-startup',
      artifact: { ref: SPEC_PATH, sha256: null },
      commit: COMMIT,
      tier: 'landed-component',
      environment: 'local-native-startup',
      runtime: runtime(),
      provider: 'n/a',
      disposition: 'pass',
      reachedPath: null,
      blocker: null,
      native: null
    },
    {
      id: 'installed-android-pass',
      artifact: { ref: SPEC_PATH, sha256: null },
      commit: COMMIT,
      tier: 'product-wiring',
      environment: 'installed-native-smoke',
      runtime: runtime({ os: 'Android', version: '14 (API 34)', arch: 'arm64-v8a', deviceClass: 'emulator' }),
      provider: 'n/a',
      disposition: 'pass',
      reachedPath: 'src/App.svelte',
      blocker: null,
      native: nativeEvidence('android', false)
    },
    {
      id: 'blocked-android',
      artifact: { ref: SPEC_PATH, sha256: null },
      commit: COMMIT,
      tier: 'landed-component',
      environment: 'installed-native-smoke',
      runtime: unknownRuntime(),
      provider: 'n/a',
      disposition: 'blocked',
      reachedPath: null,
      blocker: {
        missingTools: ['java', 'adb', 'emulator'],
        prerequisite: 'JDK 17, Android SDK/NDK, emulator and accepted licences',
        affectedIds: ['AND', 'AC-12']
      },
      native: nativeEvidence('android', true)
    },
    {
      id: 'blocked-ios',
      artifact: { ref: SPEC_PATH, sha256: null },
      commit: COMMIT,
      tier: 'landed-component',
      environment: 'installed-native-smoke',
      runtime: unknownRuntime(),
      provider: 'n/a',
      disposition: 'blocked',
      reachedPath: null,
      blocker: {
        missingTools: ['xcodebuild', 'xcrun'],
        prerequisite: 'macOS host with Xcode, its licence and a simulator runtime',
        affectedIds: ['IOS', 'AC-13']
      },
      native: nativeEvidence('ios', true)
    },
    {
      id: 'blocked-flatpak',
      artifact: { ref: SPEC_PATH, sha256: null },
      commit: COMMIT,
      tier: 'landed-component',
      environment: 'installed-native-smoke',
      runtime: unknownRuntime(),
      provider: 'n/a',
      disposition: 'blocked',
      reachedPath: null,
      blocker: {
        missingTools: ['flatpak', 'flatpak-builder'],
        prerequisite: 'Fedora x86_64 with GNOME Platform/SDK 51 and extensions',
        affectedIds: ['PLAT', 'AC-14']
      },
      native: nativeEvidence('flatpak', true)
    },
    {
      id: 'release-record-placeholder',
      artifact: { ref: RUN_URL, sha256: null },
      commit: COMMIT,
      tier: 'verified-release',
      environment: 'release',
      runtime: runtime(),
      provider: 'n/a',
      disposition: 'pass',
      reachedPath: null,
      blocker: null,
      native: null
    }
  ];
}

function validRegister() {
  return { schemaVersion: 1, obligations: obligations(), evidence: evidenceList() };
}

function writeRegister(value, label = 'register') {
  counter += 1;
  const file = path.join(work, `${label}-${counter}.json`);
  writeFileSync(file, JSON.stringify(value));
  return file;
}

function runChecker(args) {
  const result = spawnSync(process.execPath, [SCRIPT, ...args], { cwd: ROOT, encoding: 'utf8' });
  let json = null;
  try {
    json = JSON.parse(result.stdout);
  } catch {
    json = null;
  }
  return { status: result.status, json, stdout: result.stdout, stderr: result.stderr };
}

function hasError(json, code, id) {
  return Boolean(json && Array.isArray(json.errors)
    && json.errors.some((error) => error.code === code && (id === undefined || error.id === id)));
}

function expectInvalid(register, code, id, label) {
  const file = writeRegister(register, label);
  const result = runChecker([file]);
  assert.equal(result.status, 1, `${label}: expected exit 1, stderr=${result.stderr}`);
  assert.equal(result.json.valid, false);
  assert.ok(hasError(result.json, code, id),
    `${label}: expected ${code}${id ? ` for ${id}` : ''}, got ${JSON.stringify(result.json.errors)}`);
}

/**
 * Milestone evidence policy: rows are identified by their `m3-`/`m4-` prefix and
 * must stay at the deterministic tiers actually exercised, with no provider
 * claim and no release, installed or native-smoke substitution. The
 * schema validator accepts `verified-release` in general; this policy keeps
 * these milestones from using it. M3 and M4 exercised the same two
 * environments, so they share the allowed tiers and environments.
 */
function milestonePolicyViolations(prefix, evidence) {
  const violations = [];
  for (const record of evidence) {
    if (typeof record.id !== 'string' || !record.id.startsWith(prefix)) {
      continue;
    }
    if (!M3_TIERS.includes(record.tier)) {
      violations.push(`${record.id}: tier ${record.tier}`);
    }
    if (record.provider !== 'n/a') {
      violations.push(`${record.id}: provider ${record.provider}`);
    }
    if (!HEX40.test(record.commit)) {
      violations.push(`${record.id}: commit ${record.commit}`);
    }
    if (typeof record.reachedPath !== 'string' || record.reachedPath.trim() === '') {
      violations.push(`${record.id}: reachedPath`);
    }
    if (record.environment === 'release') {
      violations.push(`${record.id}: release environment`);
    }
    if (!M3_ENVIRONMENTS.includes(record.environment)) {
      violations.push(`${record.id}: environment ${record.environment}`);
    }
    if (record.native !== null) {
      violations.push(`${record.id}: native-smoke object`);
    }
  }
  return violations;
}

test('1: a complete valid register exits 0 with fixed inventory counts', () => {
  const file = writeRegister(validRegister(), 'valid');
  const result = runChecker([file]);
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(result.json, {
    valid: true,
    counts: { families: 18, linux: 1, acceptance: 16, gates: 7, exclusions: 8, evidence: 8 },
    errors: []
  });

  const source = readFileSync(SCRIPT, 'utf8');
  assert.equal(
    /node:child_process|node:https?['"]|writeFileSync|appendFileSync|createWriteStream|\bfetch\s*\(/.test(source),
    false,
    'validator must not write files or use the network'
  );
});

test('2: removing any required inventory ID exits 1 with MISSING_OBLIGATION', () => {
  assert.equal(REQUIRED_IDS.length, 50);
  for (const id of REQUIRED_IDS) {
    const register = validRegister();
    register.obligations = register.obligations.filter((item) => item.id !== id);
    expectInvalid(register, 'MISSING_OBLIGATION', id, `missing-${id}`);
  }
});

test('3: duplicate IDs, dangling references, missing artifacts, enums, commit and digest are rejected', () => {
  {
    const register = validRegister();
    register.obligations.push(structuredClone(register.obligations[0]));
    expectInvalid(register, 'DUPLICATE_OBLIGATION', 'PRD', 'duplicate-obligation');
  }
  {
    const register = validRegister();
    register.evidence.push(structuredClone(register.evidence[0]));
    expectInvalid(register, 'DUPLICATE_EVIDENCE', 'baseline-ci', 'duplicate-evidence');
  }
  {
    const register = validRegister();
    register.obligations[0].supporting = ['missing-evidence'];
    expectInvalid(register, 'DANGLING_REFERENCE', 'PRD', 'dangling-supporting');
  }
  {
    const register = validRegister();
    const target = register.obligations.find((item) => item.id === 'AC-01');
    target.closing = ['missing-evidence'];
    expectInvalid(register, 'DANGLING_REFERENCE', 'AC-01', 'dangling-closing');
  }
  {
    const register = validRegister();
    delete register.evidence[0].artifact;
    expectInvalid(register, 'MISSING_FIELD', 'baseline-ci', 'missing-artifact');
  }
  for (const property of ['reachedPath', 'blocker', 'native']) {
    const register = validRegister();
    delete register.evidence[0][property];
    expectInvalid(register, 'MISSING_FIELD', 'baseline-ci', `missing-${property}`);
  }
  {
    const register = validRegister();
    register.evidence[0].reachedPath = 42;
    expectInvalid(register, 'MISSING_FIELD', 'baseline-ci', 'wrong-reached-path-type');
  }
  {
    const register = validRegister();
    register.evidence[0].blocker = { missingTools: 'java', prerequisite: '', affectedIds: [] };
    expectInvalid(register, 'INVALID_BLOCKER', 'baseline-ci', 'wrong-blocker-members');
  }
  {
    const register = validRegister();
    register.evidence[0].native = {
      target: 'android', appId: APP_ID, package: null, fixtureSha256: SHA, steps: {}
    };
    expectInvalid(register, 'MISSING_FIELD', 'baseline-ci', 'wrong-native-members');
  }
  {
    const register = validRegister();
    register.evidence[0].native = nativeEvidence('android', true);
    register.evidence[0].native.appId = 'com.example.other';
    expectInvalid(register, 'INVALID_NATIVE', 'baseline-ci', 'foreign-native-app-id');
  }
  for (const target of ['android', 'ios']) {
    const register = validRegister();
    register.evidence[0].native = nativeEvidence(target, true);
    register.evidence[0].native.appId = FLATPAK_APP_ID;
    expectInvalid(register, 'INVALID_NATIVE', 'baseline-ci', `flatpak-app-id-on-${target}`);
  }
  for (const [target, appId] of [
    ['android', 'com.paolosantucci.minima'],
    ['flatpak', 'com.paolosantucci.minima'],
    ['flatpak', APP_ID],
    ['flatpak', FLATPAK_APP_ID],
  ]) {
    const register = validRegister();
    register.evidence[0].native = nativeEvidence(target, true);
    register.evidence[0].native.appId = appId;
    const result = runChecker([writeRegister(register, `accepted-${target}-${appId}`)]);
    assert.ok(
      !result.json.errors.some((error) => /native\.appId/.test(error.message ?? '')),
      `${appId} must pass the appId check on ${target}: ${JSON.stringify(result.json.errors)}`
    );
  }
  {
    const register = validRegister();
    register.evidence[0].artifact.ref = 'docs/evidence/does-not-exist.json';
    expectInvalid(register, 'DANGLING_ARTIFACT', 'baseline-ci', 'dangling-artifact');
  }
  {
    const register = validRegister();
    register.evidence[0].disposition = 'skipped';
    expectInvalid(register, 'INVALID_ENUM', 'baseline-ci', 'invalid-disposition');
  }
  {
    const register = validRegister();
    register.evidence[0].environment = 'simulated';
    expectInvalid(register, 'INVALID_ENUM', 'baseline-ci', 'invalid-environment');
  }
  {
    const register = validRegister();
    register.evidence[0].commit = '60eca28';
    expectInvalid(register, 'INVALID_COMMIT', 'baseline-ci', 'short-commit');
  }
  {
    const register = validRegister();
    register.evidence[0].artifact.sha256 = 'not-a-sha256';
    expectInvalid(register, 'INVALID_SHA256', 'baseline-ci', 'invalid-sha256');
  }
  {
    const register = validRegister();
    const exclusion = register.obligations.find((item) => item.id === 'DRM');
    exclusion.supporting = ['missing-evidence'];
    expectInvalid(register, 'DANGLING_REFERENCE', 'DRM', 'exclusion-dangling-supporting');
  }
  {
    const register = validRegister();
    register.obligations.find((item) => item.id === 'PRD').scope = 'out-of-scope';
    expectInvalid(register, 'INVALID_SCOPE', 'PRD', 'non-exclusion-out-of-scope');
  }
  {
    const register = validRegister();
    register.evidence[0].artifact.ref = '.';
    expectInvalid(register, 'INVALID_REFERENCE', 'baseline-ci', 'directory-ref');
  }
  {
    const register = validRegister();
    register.evidence[0].artifact.ref = 'docs';
    expectInvalid(register, 'INVALID_REFERENCE', 'baseline-ci', 'directory-root-ref');
  }
  for (const [label, ref] of [
    ['blank-url', 'https://'],
    ['blank-host', 'https:///artifact.tar.gz'],
    ['credentials', 'https://user:pass@example.com/artifact.tar.gz'],
    ['latest-run', 'https://github.com/paolo-santucci/minima/actions/runs/latest'],
    ['latest-download', 'https://example.com/latest/download/artifact.tar.gz'],
    ['encoded-latest', 'https://github.com/paolo-santucci/minima/actions/runs/%6c%61test'],
    ['double-encoded-latest', 'https://github.com/paolo-santucci/minima/actions/runs/%256c%2561test'],
    ['root-url', 'https://example.com/'],
    ['repo-root', 'https://github.com/paolo-santucci/minima'],
    ['branch-tree', 'https://github.com/paolo-santucci/minima/tree/main'],
    ['branch-blob', 'https://github.com/paolo-santucci/minima/blob/main/README.md'],
    ['release-tag', 'https://github.com/paolo-santucci/minima/releases/tag/v1.0.0'],
    ['non-numeric-run', 'https://github.com/paolo-santucci/minima/actions/runs/abc'],
    ['zero-run', 'https://github.com/paolo-santucci/minima/actions/runs/0'],
    ['generic-numeric-build', 'https://artifacts.example.com/builds/48957737097/minima.tar.gz']
  ]) {
    const register = validRegister();
    register.evidence[0].artifact.ref = ref;
    expectInvalid(register, 'INVALID_REFERENCE', 'baseline-ci', label);
  }
  for (const [label, ref] of [
    ['commit-url', 'https://github.com/paolo-santucci/minima/commit/60eca289b480d88ba0f8c3fdc6ca11f464786148'],
    ['blob-url', 'https://github.com/paolo-santucci/minima/blob/60eca289b480d88ba0f8c3fdc6ca11f464786148/README.md'],
    ['run-attempt', 'https://github.com/paolo-santucci/minima/actions/runs/48957737097/attempts/2'],
    ['run-artifact', 'https://github.com/paolo-santucci/minima/actions/runs/48957737097/artifacts/123456789'],
    ['digest-artifact', `https://artifacts.example.com/blobs/sha256:${SHA}`],
    ['hex-object', `https://objects.example.com/builds/${SHA}/minima.tar.gz`]
  ]) {
    const register = validRegister();
    register.evidence[0].artifact.ref = ref;
    const file = writeRegister(register, label);
    const result = runChecker([file]);
    assert.equal(result.status, 0, `${label}: ${JSON.stringify(result.json)}`);
    assert.equal(result.json.valid, true);
  }
  {
    const outside = path.join(work, 'outside-artifact.txt');
    writeFileSync(outside, 'outside repository');
    const link = path.join(ROOT, `.check-evidence-escape-${process.pid}`);
    symlinkSync(outside, link);
    try {
      const register = validRegister();
      register.evidence[0].artifact.ref = path.basename(link);
      expectInvalid(register, 'INVALID_REFERENCE', 'baseline-ci', 'symlink-escape');
    } finally {
      unlinkSync(link);
    }
  }
  {
    const canary = 'E-SECRET-REF-CANARY-9f';
    const register = validRegister();
    register.obligations[0].supporting = [canary];
    const file = writeRegister(register, 'no-echo');
    const result = runChecker([file]);
    assert.equal(result.status, 1);
    assert.ok(hasError(result.json, 'DANGLING_REFERENCE', 'PRD'));
    assert.equal(JSON.stringify(result.json).includes(canary), false, 'errors must not echo register-provided refs');
  }
});

test('4: blocked records require a blocker and must not report every native step as pass', () => {
  {
    const register = validRegister();
    register.evidence.find((item) => item.id === 'blocked-android').blocker = null;
    expectInvalid(register, 'INVALID_BLOCKER', 'blocked-android', 'blocked-without-blocker');
  }
  {
    const register = validRegister();
    const record = register.evidence.find((item) => item.id === 'blocked-android');
    for (const key of Object.keys(record.native.steps)) record.native.steps[key] = 'pass';
    expectInvalid(register, 'INVALID_BLOCKER', 'blocked-android', 'blocked-all-steps-pass');
  }
  {
    const register = validRegister();
    register.evidence.find((item) => item.id === 'blocked-android').blocker.missingTools = [];
    expectInvalid(register, 'INVALID_BLOCKER', 'blocked-android', 'blocked-empty-tools');
  }
  {
    const register = validRegister();
    register.evidence.find((item) => item.id === 'blocked-android').blocker.affectedIds = [];
    expectInvalid(register, 'INVALID_BLOCKER', 'blocked-android', 'blocked-empty-affected');
  }
  {
    const register = validRegister();
    const record = register.evidence.find((item) => item.id === 'blocked-android');
    record.native.steps.build = 'pass';
    record.native.package = null;
    expectInvalid(register, 'INVALID_NATIVE', 'blocked-android', 'build-pass-without-package');
  }
  {
    const register = validRegister();
    const record = register.evidence.find((item) => item.id === 'blocked-ios');
    record.native.steps.build = 'pass';
    record.native.package = { ref: SPEC_PATH, sha256: null };
    expectInvalid(register, 'INVALID_NATIVE', 'blocked-ios', 'build-pass-without-digest');
  }
});

test('5: no M1 gate may close and lower-tier evidence cannot close one', () => {
  {
    const register = validRegister();
    const gate = register.obligations.find((item) => item.id === 'G1');
    gate.state = 'closed';
    gate.closing = ['baseline-ci'];
    expectInvalid(register, 'FORBIDDEN_CLOSURE', 'G1', 'gate-closed');
  }
  {
    const register = validRegister();
    const gate = register.obligations.find((item) => item.id === 'G7');
    gate.closing = ['release-record-placeholder'];
    expectInvalid(register, 'FORBIDDEN_CLOSURE', 'G7', 'gate-closing-release');
  }
  {
    const register = validRegister();
    const gate = register.obligations.find((item) => item.id === 'G3');
    gate.supporting = ['baseline-ci', 'source-reached-wiring'];
    const file = writeRegister(register, 'gate-supporting');
    const result = runChecker([file]);
    assert.equal(result.status, 0, result.stderr);
    assert.equal(result.json.valid, true);
  }
});

test('6: installed pass requires product-wiring, package digest, reached path and native steps', () => {
  {
    const register = validRegister();
    register.evidence.find((item) => item.id === 'installed-android-pass').native.package = null;
    expectInvalid(register, 'INVALID_PASS', 'installed-android-pass', 'pass-without-package');
  }
  {
    const register = validRegister();
    register.evidence.find((item) => item.id === 'installed-android-pass').tier = 'landed-component';
    expectInvalid(register, 'INVALID_TIER', 'installed-android-pass', 'pass-without-wiring-tier');
  }
  {
    const register = validRegister();
    register.evidence.find((item) => item.id === 'installed-android-pass').reachedPath = null;
    expectInvalid(register, 'MISSING_FIELD', 'installed-android-pass', 'pass-without-reached-path');
  }
  {
    const register = validRegister();
    register.evidence.find((item) => item.id === 'installed-android-pass').native = null;
    expectInvalid(register, 'MISSING_FIELD', 'installed-android-pass', 'pass-without-native');
  }
  {
    const register = validRegister();
    const record = register.evidence.find((item) => item.id === 'installed-android-pass');
    record.native.steps.reopen = 'fail';
    expectInvalid(register, 'INVALID_PASS', 'installed-android-pass', 'pass-with-failed-step');
  }
  {
    const register = validRegister();
    const record = register.evidence.find((item) => item.id === 'installed-android-pass');
    record.blocker = {
      missingTools: ['none'],
      prerequisite: 'not blocked',
      affectedIds: ['AND']
    };
    expectInvalid(register, 'INVALID_PASS', 'installed-android-pass', 'pass-with-blocker');
  }
});

test('7: explicit unknown runtime reasons are accepted while invented or missing runtime is rejected', () => {
  {
    const register = validRegister();
    register.evidence[0].runtime = unknownRuntime();
    const file = writeRegister(register, 'unknown-runtime');
    const result = runChecker([file]);
    assert.equal(result.status, 0, result.stderr);
    assert.equal(result.json.valid, true);
  }
  {
    const register = validRegister();
    register.evidence[0].runtime.webview = 'unknown';
    expectInvalid(register, 'INVALID_RUNTIME', 'baseline-ci', 'unknown-without-reason');
  }
  {
    const register = validRegister();
    delete register.evidence[0].runtime;
    expectInvalid(register, 'MISSING_FIELD', 'baseline-ci', 'missing-runtime');
  }
  {
    const register = validRegister();
    register.evidence[0].runtime.webview = '';
    expectInvalid(register, 'MISSING_FIELD', 'baseline-ci', 'empty-runtime');
  }
});

test('8: invocation, read and JSON failures exit 2 without a success claim or stack trace', () => {
  const validFile = writeRegister(validRegister(), 'cli');

  const badArgument = runChecker([validFile, 'extra']);
  assert.equal(badArgument.status, 2);
  assert.equal(badArgument.json.valid, false);
  assert.ok(hasError(badArgument.json, 'BAD_ARGUMENT'));

  const missing = runChecker([path.join(work, 'does-not-exist.json')]);
  assert.equal(missing.status, 2);
  assert.equal(missing.json.valid, false);
  assert.ok(hasError(missing.json, 'READ_ERROR'));

  const malformedFile = path.join(work, 'malformed.json');
  writeFileSync(malformedFile, '{ not json');
  const malformed = runChecker([malformedFile]);
  assert.equal(malformed.status, 2);
  assert.equal(malformed.json.valid, false);
  assert.ok(hasError(malformed.json, 'JSON_PARSE'));

  for (const result of [badArgument, missing, malformed]) {
    assert.equal(result.json.errors.length >= 1, true);
    assert.equal(/at\s+\S+\s+\(/.test(result.stdout + result.stderr), false, 'no stack trace');
    assert.equal(result.json.valid, false);
  }

  unlinkSync(malformedFile);
});

test('9: M3 foreground evidence uses allowed tiers, real commit and reached paths', () => {
  const register = JSON.parse(readFileSync(path.join(ROOT, REGISTER), 'utf8'));
  const m3 = register.evidence.filter(
    (record) => typeof record.id === 'string' && record.id.startsWith('m3-')
  );

  assert.ok(m3.length >= 1, 'the register must record at least one M3 observation');
  assert.deepEqual(milestonePolicyViolations('m3-', m3), []);
  for (const record of m3) {
    assert.equal(record.commit, M3_COMMIT, `${record.id}: only the verified code commit is bound`);
    assert.equal(record.disposition, 'pass', `${record.id}: executed verification must pass`);
  }

  const environments = new Set(m3.map((record) => record.environment));
  assert.ok(environments.has('linux-library'), 'native library execution must be recorded');
  assert.ok(environments.has('browser-simulation'), 'browser execution must be recorded');
  assert.ok(
    m3.some((record) => /sync_foreground|foreground-session|foreground-status/.test(record.reachedPath)),
    'at least one row must name the new foreground modules'
  );
});

test('10: a synthetic M3 verified-release record fails the M3 policy', () => {
  const synthetic = {
    id: 'm3-synthetic-release',
    artifact: { ref: RUN_URL, sha256: null },
    commit: M3_COMMIT,
    tier: 'verified-release',
    environment: 'release',
    runtime: runtime(),
    provider: 'n/a',
    disposition: 'pass',
    reachedPath: 'src/lib/sync/foreground-session.ts',
    blocker: null,
    native: null
  };

  const violations = milestonePolicyViolations('m3-', [synthetic]);
  assert.ok(violations.length > 0, 'verified-release must be rejected for M3');
  assert.ok(violations.some((violation) => /verified-release|release environment/.test(violation)));
});

test('11: M4 materialization evidence uses allowed tiers, the verified commit and reached paths', () => {
  const register = JSON.parse(readFileSync(path.join(ROOT, REGISTER), 'utf8'));
  const m4 = register.evidence.filter(
    (record) => typeof record.id === 'string' && record.id.startsWith('m4-')
  );

  assert.ok(m4.length >= 1, 'the register must record at least one M4 observation');
  assert.deepEqual(milestonePolicyViolations('m4-', m4), []);
  for (const record of m4) {
    assert.equal(record.commit, M4_COMMIT, `${record.id}: only the verified code commit is bound`);
    assert.equal(record.disposition, 'pass', `${record.id}: executed verification must pass`);
  }

  assert.ok(
    m4.some((record) => record.environment === 'linux-library'
      && /materialization|content_store|reader_lease/.test(record.reachedPath)),
    'native library execution of the new modules must be recorded'
  );
  assert.ok(
    m4.some((record) => record.environment === 'browser-simulation'
      && record.tier === 'product-wiring'
      && /materialization|content-lifecycle|resume-review|annotation-review/.test(record.reachedPath)),
    'browser product wiring of the new modules must be recorded'
  );
});

test('12: a synthetic M4 verified-release or commit-less record fails the M4 policy', () => {
  const synthetic = {
    id: 'm4-synthetic-release',
    artifact: { ref: RUN_URL, sha256: null },
    commit: M4_COMMIT,
    tier: 'verified-release',
    environment: 'release',
    runtime: runtime(),
    provider: 'n/a',
    disposition: 'pass',
    reachedPath: 'src/lib/sync/materialization-session.ts',
    blocker: null,
    native: null
  };

  const violations = milestonePolicyViolations('m4-', [synthetic]);
  assert.ok(violations.some((violation) => /verified-release/.test(violation)));
  assert.ok(violations.some((violation) => /release environment/.test(violation)));

  const { commit, ...uncommitted } = synthetic;
  assert.ok(
    milestonePolicyViolations('m4-', [uncommitted]).some((violation) => /commit/.test(violation)),
    'a row without a commit must be rejected'
  );
});

// M5 reader and files work is verified on Linux only. Installed, device and
// release obligations stay recorded as blocked; no M5 record may claim a pass
// in the verified-release tier or the installed-native-smoke environment.
const M5_REQUIRED_BLOCKED = [
  'm5-installed-ios-runbook',
  'm5-installed-android-runbook',
  'm5-installed-flatpak-runbook',
  'm5-device-screen-reader',
  'm5-native-publication-isolation',
  'm5-device-measurements'
];
const M5_BLOCKED_TIERS = ['landed-component', 'product-wiring'];

function m5PolicyViolations(evidence) {
  const violations = [];
  for (const record of evidence) {
    if (typeof record.id !== 'string' || !record.id.startsWith('m5-')) {
      continue;
    }
    if (record.disposition === 'pass'
      && (record.tier === 'verified-release' || record.environment === 'installed-native-smoke')) {
      violations.push(`${record.id}: pass claimed in ${record.tier}/${record.environment}`);
    }
    if (record.provider !== 'n/a') {
      violations.push(`${record.id}: provider ${record.provider}`);
    }
    if (!M5_REQUIRED_BLOCKED.includes(record.id)
      && !['linux-library', 'browser-simulation'].includes(record.environment)) {
      violations.push(`${record.id}: m5- is reserved for the blocked rows and Linux/browser supporting rows, not ${record.environment}`);
    }
    if (M5_REQUIRED_BLOCKED.includes(record.id)) {
      if (record.disposition !== 'blocked') {
        violations.push(`${record.id}: disposition ${record.disposition}`);
      }
      if (!M5_BLOCKED_TIERS.includes(record.tier)) {
        violations.push(`${record.id}: tier ${record.tier}`);
      }
    }
  }
  return violations;
}

function m5Records() {
  const register = JSON.parse(readFileSync(path.join(ROOT, REGISTER), 'utf8'));
  return { register, m5: register.evidence.filter((record) => record.id.startsWith('m5-')) };
}

test('13: the register records every M5 installed or device obligation as blocked', () => {
  const { register, m5 } = m5Records();
  const ids = new Set(m5.map((record) => record.id));
  for (const id of M5_REQUIRED_BLOCKED) {
    assert.ok(ids.has(id), `missing blocked record ${id}`);
  }
  assert.deepEqual(m5PolicyViolations(m5), []);
  assert.ok(
    m5.some((record) => record.disposition !== 'blocked'),
    'Linux-lane supporting records must accompany the blocked obligations'
  );
  const linuxLane = m5.filter((record) => !M5_REQUIRED_BLOCKED.includes(record.id));
  for (const record of linuxLane) {
    assert.ok(['linux-library', 'browser-simulation'].includes(record.environment), record.id);
    assert.ok(M5_BLOCKED_TIERS.includes(record.tier), record.id);
  }

  const result = runChecker([writeRegister(register, 'm5-real')]);
  assert.equal(result.status, 0, JSON.stringify(result.json));
  const acceptance = ['AC-01', 'AC-02', 'AC-03', 'AC-04', 'AC-05', 'AC-06', 'AC-07', 'AC-08', 'AC-14'];
  for (const id of acceptance) {
    const obligation = register.obligations.find((item) => item.id === id);
    assert.equal(obligation.state, 'open', `${id} must stay open`);
    assert.deepEqual(obligation.closing, [], `${id} must carry no closing evidence`);
    assert.ok(obligation.supporting.some((ref) => ref.startsWith('m5-')), `${id} cites an M5 record`);
  }
});

test('14: an M5 pass in verified-release or installed-native-smoke is rejected', () => {
  const { register } = m5Records();
  const installedPass = {
    ...structuredClone(register.evidence.find((record) => record.id === 'm5-installed-android-runbook')),
    id: 'm5-synthetic-installed-pass',
    disposition: 'pass'
  };
  installedPass.environment = 'installed-native-smoke';
  assert.ok(m5PolicyViolations([installedPass]).length > 0, 'installed pass violates the M5 policy');

  const releasePass = { ...installedPass, id: 'm5-synthetic-release-pass', tier: 'verified-release', environment: 'release' };
  assert.ok(m5PolicyViolations([releasePass]).length > 0, 'release pass violates the M5 policy');

  const edited = structuredClone(register);
  const record = edited.evidence.find((item) => item.id === 'm5-installed-ios-runbook');
  record.disposition = 'pass';
  record.environment = 'installed-native-smoke';
  expectInvalid(edited, 'INVALID_TIER', 'm5-installed-ios-runbook', 'm5-installed-pass-edit');
});

// V preparation documentation row: allowed only under the non-m5 `v-prep-` prefix, as
// reviewed source-review evidence bound to a real commit and a repository-file
// digest (OQ-16). It never carries a provider, a blocker or a native object.
const V_PREP_TIERS = ['landed-component'];
const V_PREP_ENVIRONMENTS = ['source-review'];
const HEX64 = /^[0-9a-f]{64}$/;

function vPrepPolicyViolations(evidence) {
  const violations = [];
  for (const record of evidence) {
    if (typeof record.id !== 'string' || !record.id.startsWith('v-prep-')) {
      continue;
    }
    if (!V_PREP_TIERS.includes(record.tier)) {
      violations.push(record.id + ': tier ' + record.tier);
    }
    if (!V_PREP_ENVIRONMENTS.includes(record.environment)) {
      violations.push(record.id + ': environment ' + record.environment);
    }
    if (record.provider !== 'n/a') {
      violations.push(record.id + ': provider ' + record.provider);
    }
    if (!HEX40.test(record.commit)) {
      violations.push(record.id + ': commit ' + record.commit);
    }
    if (!HEX64.test(record.artifact?.sha256)) {
      violations.push(record.id + ': artifact digest');
    }
    if (record.disposition !== 'pass') {
      violations.push(record.id + ': disposition ' + record.disposition);
    }
    if (record.native !== null || record.blocker !== null) {
      violations.push(record.id + ': native or blocker object');
    }
  }
  return violations;
}

function vPrepRow(overrides = {}) {
  return {
    id: 'v-prep-synthetic-docs',
    artifact: { ref: 'docs/evidence/README.md', sha256: SHA },
    commit: M4_COMMIT,
    tier: 'landed-component',
    environment: 'source-review',
    runtime: { os: 'Linux', version: 'unknown: source review', arch: 'x86_64', deviceClass: 'container', webview: 'unknown: source review did not launch a WebView' },
    provider: 'n/a',
    disposition: 'pass',
    reachedPath: null,
    blocker: null,
    native: null,
    ...overrides
  };
}

test('15: a v-prep row passes only as landed-component/source-review with a real commit and digest', () => {
  assert.deepEqual(vPrepPolicyViolations([vPrepRow()]), []);
  const bad = [
    vPrepRow({ commit: 'abc123' }),
    vPrepRow({ commit: undefined }),
    vPrepRow({ artifact: { ref: 'docs/evidence/README.md', sha256: null } }),
    vPrepRow({ artifact: { ref: 'docs/evidence/README.md', sha256: 'deadbeef' } }),
    vPrepRow({ tier: 'verified-release', environment: 'release' }),
    vPrepRow({ tier: 'product-wiring' }),
    vPrepRow({ environment: 'installed-native-smoke' }),
    vPrepRow({ provider: 'dropbox' }),
    vPrepRow({ disposition: 'blocked' })
  ];
  for (const row of bad) {
    assert.ok(vPrepPolicyViolations([row]).length > 0, JSON.stringify(row));
  }
});

test('16: an m5- source-review pass is rejected and six m5 rows stay blocked', () => {
  const { register, m5 } = m5Records();
  const synthetic = {
    ...structuredClone(register.evidence.find((record) => record.id === 'm5-linux-native-local-import')),
    id: 'm5-synthetic-source-review',
    environment: 'source-review'
  };
  assert.ok(m5PolicyViolations([synthetic]).some((violation) => /reserved/.test(violation)));
  assert.deepEqual(m5PolicyViolations(m5), []);
  const blocked = m5.filter((record) => M5_REQUIRED_BLOCKED.includes(record.id));
  assert.equal(blocked.length, 6);
  assert.ok(blocked.every((record) => record.disposition === 'blocked'));
});

test('17: the register carries no fabricated v-prep, closing or secret evidence', () => {
  const register = JSON.parse(readFileSync(path.join(ROOT, REGISTER), 'utf8'));
  assert.deepEqual(vPrepPolicyViolations(register.evidence), []);
  assert.ok(register.evidence.filter((record) => record.id.startsWith('v-prep-')).length <= 1,
    'at most one reviewed v-prep row (OQ-16)');
  for (const gate of register.obligations.filter((item) => item.kind === 'gate')) {
    assert.deepEqual(gate.closing, [], gate.id + ' stays open');
  }
  assert.doesNotMatch(JSON.stringify(register),
    /(sk-|ghp_|gho_|xoxb-|AKIA)[A-Za-z0-9]{8,}|BEGIN [A-Z ]*PRIVATE KEY|MINIMA_DROPBOX_APP_KEY\s*[=:]\s*\S/);

  const edited = structuredClone(register);
  edited.evidence.push(vPrepRow({ id: 'v-prep-no-commit', commit: 'not-a-commit' }));
  expectInvalid(edited, 'INVALID_COMMIT', 'v-prep-no-commit', 'v-prep-no-commit');
});

test('18: the evidence README documents the M5 section, pending owner checks and clean-checkout artifacts', () => {
  const readme = readFileSync(path.join(ROOT, 'docs/evidence/README.md'), 'utf8');
  assert.match(readme, /^## M5 installed-runtime and device milestone rows$/m);
  for (const id of M5_REQUIRED_BLOCKED) {
    assert.ok(readme.includes('`' + id + '`'), 'README lists ' + id);
  }
  assert.match(readme, /Linux and browser supporting rows/);
  assert.match(readme, /neither[^.]*installed evidence/i);
  for (const owner of ['MINIMA_DROPBOX_APP_KEY', 'UT-1', 'screen-reader', 'device matrix', 'launcher icon', 'picker label', 'device measurements']) {
    assert.ok(readme.includes(owner), 'Pending checks mention ' + owner);
  }
  for (const artifact of ['docs/evidence/runbooks/m5-installed-runtime.md', 'docs/evidence/reports/m5-reader-files.md', 'tests/fixtures/native-smoke/minima-smoke.epub', '36e00433e53813441865618a52204d44a7576f74654a44e25ab5080dbd80fa46']) {
    assert.ok(readme.includes(artifact), 'clean-checkout list names ' + artifact);
  }
  assert.match(readme, /^## V preparation documentation row$/m);
  assert.match(readme, /OQ-16/);
  assert.match(readme, /no .v-prep-. row/i);
  assert.doesNotMatch(readme, /MINIMA_DROPBOX_APP_KEY\s*=\s*\S/);
});

// TASK-31: the seeded violations the validator and the policy must keep rejecting.
const SECRET_PATTERN = /(sk-|ghp_|gho_|xoxb-|AKIA)[A-Za-z0-9]{8,}|BEGIN [A-Z ]*PRIVATE KEY|MINIMA_DROPBOX_APP_KEY\s*[=:]\s*\S/;

test('19: the validator rejects a fabricated closure, a blocker-less m5 row and a secret-shaped value', () => {
  const { register } = m5Records();

  const closed = structuredClone(register);
  const acceptance = closed.obligations.find((item) => item.id === 'AC-01');
  acceptance.closing = [acceptance.supporting.find((ref) => ref.startsWith('m5-'))];
  expectInvalid(closed, 'INVALID_CLOSURE', 'AC-01', 'ac-closing-blocked-row');

  const unblocked = structuredClone(register);
  unblocked.evidence.find((item) => item.id === 'm5-installed-ios-runbook').blocker = null;
  expectInvalid(unblocked, 'INVALID_BLOCKER', 'm5-installed-ios-runbook', 'm5-no-blocker');

  const fabricated = structuredClone(register);
  fabricated.evidence.find((item) => item.id === 'm5-installed-ios-runbook').native = { steps: [] };
  expectInvalid(fabricated, 'MISSING_FIELD', 'm5-installed-ios-runbook', 'm5-fabricated-native');

  assert.match(JSON.stringify({ value: 'ghp_' + 'a'.repeat(20) }), SECRET_PATTERN, 'a token-shaped value is detected');
  assert.match(JSON.stringify({ value: 'MINIMA_DROPBOX_APP_KEY=abc' }), SECRET_PATTERN, 'an app key value is detected');
  assert.doesNotMatch(JSON.stringify(register), SECRET_PATTERN, 'the real register carries no secret');
});

test('20: every acceptance obligation named by the milestone S rules stays open with empty closing', () => {
  const { register } = m5Records();
  for (const id of ['AC-01', 'AC-02', 'AC-03', 'AC-04', 'AC-05', 'AC-06', 'AC-07', 'AC-08', 'AC-14']) {
    const obligation = register.obligations.find((item) => item.id === id);
    assert.deepEqual([obligation.state, obligation.closing], ['open', []], id);
    const reopened = structuredClone(register);
    reopened.obligations.find((item) => item.id === id).state = 'closed';
    assert.equal(runChecker([writeRegister(reopened, 'closed-' + id)]).status, 1, id + ' closed without evidence is rejected');
  }
});
