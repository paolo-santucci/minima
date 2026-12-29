/* SPDX-License-Identifier: MPL-2.0 */
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  chmodSync,
  copyFileSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join, matchesGlob } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const REPO = fileURLToPath(new URL('../..', import.meta.url));
const SCRIPT = fileURLToPath(new URL('./flatpak.sh', import.meta.url));
const REAL_MANIFEST = fileURLToPath(
  new URL('../../packaging/flatpak/io.github.paolo_santucci.minima.yml', import.meta.url),
);
const README = fileURLToPath(
  new URL('../../packaging/flatpak/README.md', import.meta.url),
);
const WORKFLOW = fileURLToPath(
  new URL('../../.github/workflows/flatpak.yml', import.meta.url),
);
const APP_ID = 'io.github.paolo_santucci.minima';
const BUNDLE = `${APP_ID}.flatpak`;
const MANIFEST_REL = 'packaging/flatpak/io.github.paolo_santucci.minima.yml';
const FAKE_COMMIT = 'c'.repeat(64);
const REQUIRED_REFS = [
  'org.gnome.Platform//51',
  'org.gnome.Sdk//51',
  'org.freedesktop.Sdk.Extension.rust-stable//26.08',
  'org.freedesktop.Sdk.Extension.node22//26.08',
];

const FAKE_FLATPAK = `#!/usr/bin/env bash
printf 'flatpak %s\\n' "$*" >> "$FAKE_LOG"
ref=""
for arg in "$@"; do ref=$arg; done
case "\${1:-}" in
  --version) printf 'Flatpak 1.16.1\\n' ;;
  --default-arch) printf 'x86_64\\n' ;;
  info)
    if [[ " $* " == *" --show-commit "* ]]; then
      if [[ -n "\${FAKE_MISSING_REF:-}" && "$ref" == "$FAKE_MISSING_REF" ]]; then exit 1; fi
      case "$ref" in
        org.gnome.Platform//51|org.gnome.Sdk//51|org.freedesktop.Sdk.Extension.rust-stable//26.08|org.freedesktop.Sdk.Extension.node22//26.08)
          printf '%s\\n' "$FAKE_COMMIT" ;;
        *) exit 1 ;;
      esac
    fi
    ;;
  run)
    if [[ " $* " == *" --modversion "* ]]; then
      if [[ "\${FAKE_NO_WEBKIT:-}" == 1 ]]; then exit 1; fi
      printf '2.50.4\\n'
    else
      if [[ -n "\${FAKE_RUN_EXIT:-}" ]]; then exit "$FAKE_RUN_EXIT"; fi
      if [[ "\${FAKE_NO_NEW_INSTANCE:-}" != 1 ]]; then
        printf '%s %s\\n' "new-$$" "${APP_ID}" >> "$FAKE_INSTANCES"
      fi
      printf 'HOME=%s\\nXDG_DATA_HOME=%s\\n' "$HOME" "\${XDG_DATA_HOME:-}" > "$FAKE_PROFILE_ENV"
      sleep 3
    fi
    ;;
  ps)
    if [[ -n "\${FAKE_EXISTING:-}" ]]; then printf '%s %s\\n' "$FAKE_EXISTING" "${APP_ID}"; fi
    if [[ -f "$FAKE_INSTANCES" ]]; then cat "$FAKE_INSTANCES"; fi
    ;;
  build-bundle)
    out=""
    for arg in "$@"; do case "$arg" in *.flatpak) out=$arg ;; esac; done
    if [[ -n "$out" ]]; then printf 'fake-bundle\\n' > "$out"; fi
    ;;
  install)
    if [[ "\${FAKE_INSTALL_FAIL:-}" == 1 ]]; then exit 1; fi
    ;;
  *) ;;
esac
exit 0
`;

const FAKE_BUILDER = `#!/usr/bin/env bash
printf 'flatpak-builder %s\\n' "$*" >> "$FAKE_LOG"
case "\${1:-}" in
  --version) printf 'flatpak-builder 1.4.4\\n' ;;
  *)
    manifest=""
    for arg in "$@"; do case "$arg" in *.yml) manifest=$arg ;; esac; done
    if [[ -n "\${MINIMA_FOLIATE_SOURCE:-}" ]]; then
      stage=\${manifest%/*}
      staged="$stage/inputs/foliate.tar.gz"
      if [[ -L "$staged" || ! -f "$staged" ]] || \\
        ! cmp -s -- "$staged" "$MINIMA_FOLIATE_SOURCE"; then
        printf 'foliate-stage-mismatch\\n' >> "$FAKE_LOG"
        exit 9
      fi
    fi
    if [[ "\${FAKE_BUILD_FAIL:-}" == 1 ]]; then exit 1; fi
    ;;
esac
exit 0
`;

const FAKE_CP = `#!/usr/bin/env bash
for arg in "$@"; do
  case "$arg" in
    */inputs/foliate.tar.gz)
      if [[ "\${FAKE_CP_FAIL_FOLIATE:-}" == 1 ]]; then exit 1; fi
      ;;
  esac
done
exec /bin/cp "$@"
`;

function sha256(value) {
  return createHash('sha256').update(value).digest('hex');
}

function git(cwd, args) {
  const result = spawnSync('git', [
    '-c', 'user.name=Minima Test',
    '-c', 'user.email=test@example.invalid',
    '-c', 'commit.gpgsign=false',
    ...args,
  ], { cwd, encoding: 'utf8' });
  assert.equal(result.status, 0, result.stderr);
  return result.stdout.trim();
}

function newRepo(root, { manifest = true } = {}) {
  const repo = join(root, 'repo');
  mkdirSync(join(repo, 'src-tauri'), { recursive: true });
  writeFileSync(join(repo, 'package.json'), '{"name":"minima-fixture","version":"0.0.0"}\n');
  writeFileSync(join(repo, 'package-lock.json'), '{"lockfileVersion":3}\n');
  writeFileSync(join(repo, 'src-tauri', 'Cargo.lock'), '# fixture lock\n');
  if (manifest) {
    mkdirSync(join(repo, 'packaging', 'flatpak'), { recursive: true });
    copyFileSync(REAL_MANIFEST, join(repo, MANIFEST_REL));
  }
  git(repo, ['init', '-q']);
  git(repo, ['add', '-A']);
  git(repo, ['commit', '-q', '-m', 'fixture']);
  return { repo, commit: git(repo, ['rev-parse', 'HEAD']) };
}

function newHarness(t, { manifest = true } = {}) {
  const root = mkdtempSync(join(tmpdir(), 'minima-flatpak-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));

  const home = join(root, 'home');
  mkdirSync(home);
  const { repo, commit } = newRepo(root, { manifest });

  const bin = join(root, 'bin');
  mkdirSync(bin);
  const flatpak = join(bin, 'flatpak');
  const builder = join(bin, 'flatpak-builder');
  const cp = join(bin, 'cp');
  writeFileSync(flatpak, FAKE_FLATPAK);
  writeFileSync(builder, FAKE_BUILDER);
  writeFileSync(cp, FAKE_CP);
  chmodSync(flatpak, 0o755);
  chmodSync(builder, 0o755);
  chmodSync(cp, 0o755);

  const archive = join(root, 'foliate.tar.gz');
  writeFileSync(archive, 'fake foliate archive');

  const npmCache = join(root, 'npm-cache');
  mkdirSync(join(npmCache, '_cacache', 'content-v2', 'sha512', 'aa'), { recursive: true });
  writeFileSync(join(npmCache, '_cacache', 'content-v2', 'sha512', 'aa', 'packed'), 'cached package');
  mkdirSync(join(npmCache, '_logs'));
  writeFileSync(join(npmCache, '_logs', 'secret.log'), 'SECRET NPM LOG');
  writeFileSync(join(npmCache, 'config.npmrc'), '//registry.example/:_authToken=secret');

  const cargoHome = join(root, 'cargo-home');
  mkdirSync(join(cargoHome, 'registry', 'cache', 'index'), { recursive: true });
  writeFileSync(join(cargoHome, 'registry', 'cache', 'index', 'tauri-2.0.0.crate'), 'crate');
  mkdirSync(join(cargoHome, 'registry', 'index', 'index'), { recursive: true });
  writeFileSync(join(cargoHome, 'registry', 'index', 'index', 'config.json'), '{}');
  mkdirSync(join(cargoHome, 'git', 'db', 'repo'), { recursive: true });
  writeFileSync(join(cargoHome, 'git', 'db', 'repo', 'HEAD'), 'ref: refs/heads/main\n');
  writeFileSync(join(cargoHome, 'credentials.toml'), '[registry]\ntoken = "secret"\n');
  writeFileSync(join(cargoHome, 'config.toml'), '[source.crates-io]\nreplace-with = "secret"\n');

  const log = join(root, 'calls.log');
  writeFileSync(log, '');
  const instances = join(root, 'instances');
  writeFileSync(instances, '');

  const env = {
    ...process.env,
    PATH: `${bin}:${process.env.PATH}`,
    HOME: home,
    FAKE_LOG: log,
    FAKE_INSTANCES: instances,
    FAKE_PROFILE_ENV: join(root, 'profile-env'),
    FAKE_COMMIT,
    MINIMA_FLATPAK_REPO: repo,
    MINIMA_NATIVE_COMMIT: commit,
    MINIMA_FLATPAK_BIN: flatpak,
    MINIMA_FLATPAK_BUILDER_BIN: builder,
    MINIMA_FOLIATE_SOURCE: archive,
    MINIMA_NPM_CACHE: npmCache,
    MINIMA_CARGO_CACHE: cargoHome,
    MINIMA_FLATPAK_PROFILE: join(root, 'profile'),
    MINIMA_FLATPAK_LAUNCH_TIMEOUT: '2',
  };

  return {
    root, home, repo, commit, log, instances, npmCache, cargoHome,
    env, out: join(root, 'out'),
  };
}

function run(harness, action, out, extra = {}) {
  return spawnSync(
    'bash',
    ['--noprofile', '--norc', SCRIPT, action, out],
    { encoding: 'utf8', env: { ...harness.env, ...extra } },
  );
}

function readProvenance(out) {
  return JSON.parse(readFileSync(join(out, 'provenance.json'), 'utf8'));
}

function calls(harness) {
  return readFileSync(harness.log, 'utf8');
}

function gitRaw(cwd, args) {
  const result = spawnSync('git', args, { cwd, encoding: 'utf8' });
  assert.equal(result.status, 0, result.stderr);
  return result.stdout;
}

function committedManifest(harness) {
  return gitRaw(harness.repo, ['show', `${harness.commit}:${MANIFEST_REL}`]);
}

function stageDir(out) {
  const name = readdirSync(out).find((entry) => entry.startsWith('flatpak-stage.'));
  assert.ok(name, 'staged directory exists');
  return join(out, name);
}

function bundlePath(out) {
  return join(out, BUNDLE);
}

function validate(path) {
  return spawnSync(
    'bash',
    ['--noprofile', '--norc', '-c', 'source "$1"; flatpak_validate_manifest "$2"', 'validator', SCRIPT, path],
    { encoding: 'utf8' },
  );
}

function mutatedManifest(from, to) {
  const text = readFileSync(REAL_MANIFEST, 'utf8');
  assert.ok(text.includes(from), `fixture text not found: ${from}`);
  const path = join(mkdtempSync(join(tmpdir(), 'minima-manifest-')), 'manifest.yml');
  writeFileSync(path, text.replace(from, to));
  return path;
}

// The granted finish-args in manifest order. Sandbox policy is an exact set:
// an extra grant changes the sandbox just as much as a missing one.
function finishArgs(text) {
  const block = text.match(/^finish-args:\n((?:  - \S.*(?:\n|$))+)/m);
  assert.ok(block, 'finish-args block exists');
  return block[1]
    .trimEnd()
    .split('\n')
    .map((line) => line.replace(/^  - /, ''));
}

test('manifest pins the provisional GNOME 51 target and narrow sandbox', () => {
  const text = readFileSync(REAL_MANIFEST, 'utf8');

  assert.match(text, /^id: io\.github\.paolo_santucci\.minima$/m);
  assert.match(text, /^runtime: org\.gnome\.Platform$/m);
  assert.match(text, /^runtime-version: '51'$/m);
  assert.match(text, /^sdk: org\.gnome\.Sdk$/m);
  assert.match(text, /^command: minima$/m);
  for (const ref of REQUIRED_REFS) {
    assert.ok(text.includes(ref), `missing ${ref}`);
  }
  assert.match(
    text,
    /^sdk-extensions:\n  - org\.freedesktop\.Sdk\.Extension\.rust-stable\n  - org\.freedesktop\.Sdk\.Extension\.node22$/m,
  );
  for (const grant of ['--share=ipc', '--socket=wayland', '--socket=fallback-x11', '--device=dri']) {
    assert.ok(text.includes(grant), `missing ${grant}`);
  }
  assert.deepEqual(finishArgs(text), [
    '--share=ipc',
    '--socket=wayland',
    '--socket=fallback-x11',
    '--device=dri',
    '--share=network',
    '--socket=session-bus',
    '--talk-name=org.freedesktop.secrets',
  ]);
  for (const forbidden of [
    '--filesystem=',
    '--socket=system-bus',
    '--device=all',
    '--device=input',
    '--talk-name=org.freedesktop.portal.Desktop',
    '--own-name=',
    '--allow=',
    '--persist=',
    '--usb',
  ]) {
    assert.ok(!text.includes(forbidden), `forbidden ${forbidden}`);
  }
  const talkNames = (text.match(/^\s*-\s*--talk-name=(\S+)$/gm) ?? [])
    .map((line) => line.split('=')[1]);
  assert.deepEqual(talkNames, ['org.freedesktop.secrets']);
  assert.doesNotMatch(text, /latest/i);
  assert.match(text, /'Exec=minima %u'/);
  assert.match(text, /'MimeType=x-scheme-handler\/minima;'/, 'a link in a note opens minima');
});

test('manifest supplies only staged offline sources and locked builds', () => {
  const text = readFileSync(REAL_MANIFEST, 'utf8');

  for (const required of [
    'path: app',
    'path: inputs/foliate.tar.gz',
    'path: inputs/npm-cache',
    'path: inputs/cargo-home',
    'npm ci --offline',
    'MINIMA_FOLIATE_SOURCE=',
    '--no-bundle -- --locked',
    'CARGO_NET_OFFLINE',
    'append-path: /usr/lib/sdk/rust-stable/bin:/usr/lib/sdk/node22/bin',
  ]) {
    assert.ok(text.includes(required), `missing ${required}`);
  }
  assert.doesNotMatch(text, /^\s*url:/m);
  assert.doesNotMatch(text, /npm\s+install/);
  assert.match(text, /^ {4}secret-env:\n {6}- VITE_MINIMA_DROPBOX_APP_KEY$/m);

  const script = readFileSync(SCRIPT, 'utf8');
  for (const pinned of [
    'org.freedesktop.Sdk.Extension.rust-stable//26.08',
    'org.freedesktop.Sdk.Extension.node22//26.08',
    '--disable-download',
    '--sandbox',
  ]) {
    assert.ok(script.includes(pinned), `adapter missing ${pinned}`);
  }
});

test('README documents commit-bound inputs, caches, outputs and isolation', () => {
  const text = readFileSync(README, 'utf8');

  for (const required of [
    'MINIMA_NATIVE_COMMIT',
    'MINIMA_FLATPAK_REPO',
    'MINIMA_FOLIATE_SOURCE',
    'MINIMA_NPM_CACHE',
    'MINIMA_CARGO_CACHE',
    'MINIMA_FLATPAK_BUNDLE',
    'MINIMA_FLATPAK_PROFILE',
    'VITE_MINIMA_DROPBOX_APP_KEY',
    'MINIMA_DROPBOX_APP_KEY',
    'org.gnome.Platform//51',
    'org.gnome.Sdk//51',
    'org.freedesktop.Sdk.Extension.rust-stable//26.08',
    'org.freedesktop.Sdk.Extension.node22//26.08',
    'webkit2gtk-4.1',
    'document portal',
    'Fedora x86_64',
    'flatpak-builder',
    'TASK-19',
    '--share=ipc',
    '_cacache',
    'credentials.toml',
    'fresh',
    'new instance',
  ]) {
    assert.ok(text.includes(required), `missing ${required}`);
  }
  assert.match(text, /personal/i);
});

function readmeSection(text, heading) {
  const match = new RegExp(`^## ${heading}[^\\n]*\\n`, 'm').exec(text);
  assert.ok(match, `README has a ${heading} section`);
  const rest = text.slice(match.index + match[0].length);
  const end = rest.search(/^## /m);
  return end === -1 ? rest : rest.slice(0, end);
}

function assertReadmeHostChecks(text) {
  const hostChecks = readmeSection(text, 'Host checks');
  assert.match(hostChecks, /launcher icon/i, 'host checks name the launcher icon');
  assert.match(hostChecks, /document[- ]portal/i, 'host checks name the document portal');
  assert.match(hostChecks, /picker label/i, 'host checks name the picker label');
  assert.match(hostChecks, /app-key field/i, 'host checks name the app-key field');
  assert.match(hostChecks, /hidden/i, 'host checks record the hidden field state');
  assert.match(hostChecks, /shown/i, 'host checks record the shown field state');
  assert.match(hostChecks, /manual entry/i, 'host checks describe the no-key field state');
  assert.match(hostChecks, /built|embedded/i, 'host checks tie hiding to the built key');
  assert.match(hostChecks, /VITE_MINIMA_DROPBOX_APP_KEY/, 'host checks name the build-time variable');
  assert.match(hostChecks, /MINIMA_DROPBOX_APP_KEY/, 'host checks name the repository secret');
  assert.match(hostChecks, /no host/i, 'host checks claim no pass');

  const prerequisites = readmeSection(text, 'Owner-blocked prerequisites');
  assert.match(prerequisites, /owner-blocked prerequisites?/i);
  assert.match(prerequisites, /\bhosts?\b/i, 'prerequisites name hosts');
  assert.match(prerequisites, /\baccounts?\b/i, 'prerequisites name accounts');
  assert.match(prerequisites, /MINIMA_DROPBOX_APP_KEY/, 'prerequisites name the app-key secret');
  assert.match(prerequisites, /\bsecret\b/i, 'prerequisites identify the secret');
  assert.match(prerequisites, /desktop[- ]entry/i, 'prerequisites name the desktop entry');
  assert.match(prerequisites, /`Name`|Name=/, 'prerequisites name the desktop-entry Name');
  assert.match(prerequisites, /lowercase/i, 'prerequisites mention lowercase casing');
  assert.match(prerequisites, /pending owner decision/i, 'prerequisites record a pending owner decision');
  assert.match(prerequisites, /not failures?/i, 'prerequisites are not failures');

  assert.match(text, /no secret value or key material/i);
  assert.doesNotMatch(
    text,
    /\b(?:MINIMA_DROPBOX_APP_KEY|VITE_MINIMA_DROPBOX_APP_KEY)\s*[:=]\s*["']?[A-Za-z0-9_-]{8,}/,
  );
  assert.doesNotMatch(
    text,
    /\b(?:secret|token|password|app[_-]?key|api[_-]?key)\s*[:=]\s*["']?[A-Za-z0-9_./+-]{8,}/i,
  );
  for (const pattern of [
    /\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{20,}\b/,
    /\bgithub_pat_[A-Za-z0-9_]{20,}\b/,
    /\bsk-[A-Za-z0-9]{16,}\b/,
    /-----BEGIN [A-Z ]*PRIVATE KEY-----/,
  ]) {
    assert.doesNotMatch(text, pattern, `README contains a secret value matching ${pattern}`);
  }

  const subject = /\b(?:host checks?|launcher icon|picker label|app-key field|installed (?:smoke|run|build|application)|live provider)\b/i;
  const claim = /\b(?:passed|passes|verified|validated|confirmed)\b/i;
  const negation = /\b(?:no|not|never|unverified|pending|blocked|open|without)\b/i;
  for (const sentence of text.split(/(?<=[.!?])\s+/)) {
    if (!subject.test(sentence) || !claim.test(sentence)) continue;
    assert.match(sentence, negation, `README claims an unverified check: ${sentence.trim()}`);
  }
}

test('README documents host checks and owner-blocked prerequisites without claiming a pass', () => {
  assertReadmeHostChecks(readFileSync(README, 'utf8'));
});

test('the README host-checks assertion rejects a seeded README without the section', () => {
  const text = readFileSync(README, 'utf8');
  const match = /^## Host checks[^\n]*\n/m.exec(text);
  const seeded = (() => {
    if (match === null) return text;
    const rest = text.slice(match.index + match[0].length);
    const end = rest.search(/^## /m);
    return text.slice(0, match.index) + (end === -1 ? '' : rest.slice(end));
  })();
  assert.throws(
    () => assertReadmeHostChecks(seeded),
    /README has a Host checks section/,
  );
});

// The documented sandbox must match the manifest exactly. The seven granted
// arguments are listed, the desktop sync rationale is stated, and every denied
// family stays described as denied: a sentence that names a forbidden grant
// without a negating word would document a permission the manifest refuses.
const GRANTED_SANDBOX_ARGS = [
  '--share=ipc',
  '--socket=wayland',
  '--socket=fallback-x11',
  '--device=dri',
  '--share=network',
  '--socket=session-bus',
  '--talk-name=org.freedesktop.secrets',
];

const DENIED_SANDBOX_PATTERNS = [
  /--filesystem=/,
  /--socket=system-bus/,
  /--device=(?:all|input|kvm|usb)/,
  /--usb\b/,
  /--own-name/,
  /--allow=/,
  /--persist=/,
  /--talk-name=(?!org\.freedesktop\.secrets)/,
];

const NEGATION = /\b(?:no|not|never|nor|without|denied|denies|refus\w*|reject\w*|disallow\w*)\b/i;

test('README sandbox section matches the amended seven-grant finish-args', () => {
  const text = readFileSync(README, 'utf8');
  const start = text.indexOf('\n## Sandbox\n');
  assert.ok(start >= 0, 'README has a Sandbox section');
  const rest = text.slice(start + 1);
  const end = rest.indexOf('\n## ', 1);
  const section = end === -1 ? rest : rest.slice(0, end);

  assert.doesNotMatch(text, /no network/i);
  assert.doesNotMatch(section, /only display and GPU access/i);

  for (const grant of GRANTED_SANDBOX_ARGS) {
    assert.ok(section.includes(grant), `Sandbox section missing granted ${grant}`);
  }
  // Listed in manifest order, so the documentation reads as the same set.
  const positions = GRANTED_SANDBOX_ARGS.map((grant) => section.indexOf(grant));
  assert.deepEqual(
    positions,
    [...positions].sort((a, b) => a - b),
    'grants listed out of manifest order',
  );

  for (const rationale of [
    '127.0.0.1:53682',
    'loopback',
    'Secret Service',
    'manual sync',
  ]) {
    assert.ok(section.includes(rationale), `Sandbox section missing rationale: ${rationale}`);
  }

  const sentences = section.replace(/\s+/g, ' ').split(/(?<=[.!?])\s+/);
  for (const pattern of DENIED_SANDBOX_PATTERNS) {
    const occurrences = new RegExp(pattern.source, 'gi');
    for (const sentence of sentences) {
      for (const match of sentence.matchAll(occurrences)) {
        assert.match(
          sentence.slice(0, match.index),
          NEGATION,
          `Sandbox sentence names ${pattern} as permitted: ${sentence}`,
        );
      }
    }
  }
});

test('manifest validator rejects over-broad grants and unpinned sources', () => {
  const valid = validate(REAL_MANIFEST);
  assert.equal(valid.status, 0, valid.stderr + valid.stdout);

  const anchor = '  - --talk-name=org.freedesktop.secrets';
  for (const grant of [
    '--socket=system-bus',
    '--socket=pulseaudio',
    '--filesystem=host',
    '--device=all',
    '--device=input',
    '--device=kvm',
    '--usb',
    '--own-name=org.example.Other',
    '--allow=devel',
    '--persist=home',
    '--talk-name=org.freedesktop.portal.Desktop',
  ]) {
    const manifest = mutatedManifest(anchor, `${anchor}\n  - ${grant}`);
    const result = validate(manifest);
    assert.equal(result.status, 1, `${grant} must be rejected`);
    assert.match(result.stdout, /forbidden finish-arg/);
    assert.ok(result.stdout.includes(grant), `${grant} named in: ${result.stdout}`);
  }

  const unpinned = mutatedManifest(
    '  - org.freedesktop.Sdk.Extension.node22',
    '  - org.freedesktop.Sdk.Extension.node22//latest',
  );
  const unpinnedResult = validate(unpinned);
  assert.equal(unpinnedResult.status, 1);
  assert.match(unpinnedResult.stdout, /unqualified|pinned|extension/i);

  const online = mutatedManifest(
    '      - type: file\n        path: inputs/foliate.tar.gz',
    '      - type: archive\n        path: https://example.invalid/foliate.tar.gz',
  );
  assert.equal(validate(online).status, 1);

  const missing = validate(join(mkdtempSync(join(tmpdir(), 'minima-manifest-')), 'absent.yml'));
  assert.equal(missing.status, 2);

  const extraSecret = mutatedManifest(
    '    secret-env:\n      - VITE_MINIMA_DROPBOX_APP_KEY',
    '    secret-env:\n      - OTHER_SECRET',
  );
  const secretResult = validate(extraSecret);
  assert.equal(secretResult.status, 1);
  assert.match(secretResult.stdout, /secret-env must contain only VITE_MINIMA_DROPBOX_APP_KEY/);
});

test('the Flatpak workflow builds a pull request only when it changes a build input that exists', () => {
  const workflow = readFileSync(WORKFLOW, 'utf8');
  assert.match(workflow, /^ {2}push:\n {4}branches: \[main\]\n {2}pull_request:$/m, 'main always gets a bundle');
  const filter = /^ {4}paths:\n((?: {6}- '.+'\n)+)/m.exec(workflow);
  assert.ok(filter, 'pull requests are filtered by path');
  const paths = [...filter[1].matchAll(/'(.+)'/g)].map((match) => match[1]);
  for (const input of [MANIFEST_REL, 'scripts/native/flatpak.sh', 'package-lock.json', 'src-tauri/Cargo.lock']) {
    assert.ok(paths.some((pattern) => matchesGlob(input, pattern)), `${input} starts a build`);
  }
  for (const pattern of paths.filter((entry) => !entry.includes('*'))) {
    assert.ok(existsSync(new URL(`../../${pattern}`, import.meta.url)), `${pattern} exists`);
  }
});

test('the Flatpak workflow supplies only the repository secret to the bundle build', () => {
  const workflow = readFileSync(WORKFLOW, 'utf8');
  const assignment = /^\s*VITE_MINIMA_DROPBOX_APP_KEY:\s*(.+)$/m.exec(workflow);
  assert.ok(assignment, 'the build step reads the app key from the repository secret');
  assert.equal(assignment[1].trim(), '${{ secrets.MINIMA_DROPBOX_APP_KEY }}');
});

// One positive test per new grant: the grant is accepted when present and its
// removal is named exactly, so the desktop sync flow cannot lose the network,
// session bus or Secret Service access silently.
for (const grant of [
  '--share=network',
  '--socket=session-bus',
  '--talk-name=org.freedesktop.secrets',
]) {
  test(`manifest validator requires the ${grant} grant`, () => {
    const accepted = validate(REAL_MANIFEST);
    assert.equal(accepted.status, 0, accepted.stderr + accepted.stdout);

    const removed = mutatedManifest(`\n  - ${grant}`, '');
    const result = validate(removed);
    assert.equal(result.status, 1);
    assert.ok(
      result.stdout.includes(`missing finish-arg: ${grant}`),
      `named missing grant: ${result.stdout}`,
    );
  });
}

test('preflight validates the commit manifest and records pending evidence', (t) => {
  const harness = newHarness(t);
  const result = run(harness, 'preflight', harness.out);

  assert.equal(result.status, 0, result.stderr);
  const provenance = readProvenance(harness.out);
  assert.equal(provenance.target, 'flatpak');
  assert.equal(provenance.commit, harness.commit);
  assert.equal(provenance.result.disposition, 'pending');
  assert.equal(provenance.result.blocker, null);
  assert.equal(provenance.runtime.arch, 'x86_64');
  assert.equal(provenance.tools['org.gnome.Platform//51'], FAKE_COMMIT);
  assert.equal(provenance.tools['org.gnome.Sdk//51'], FAKE_COMMIT);
  assert.equal(provenance.tools['webkit2gtk-4.1'], '2.50.4');
  assert.ok(provenance.commands.some((command) => command.includes('--show-commit org.gnome.Platform//51')));
  assert.ok(provenance.generation.inputs.some((input) => input.ref === MANIFEST_REL));
  const lockInput = provenance.generation.inputs.find(
    (input) => input.ref === 'src-tauri/Cargo.lock',
  );
  assert.ok(lockInput, 'commit-bound Cargo lock input is recorded');
  assert.equal(
    lockInput.sha256,
    sha256(gitRaw(harness.repo, ['show', `${harness.commit}:src-tauri/Cargo.lock`])),
  );
  assert.ok(provenance.lockProof, 'Cargo lock proof is recorded');
  assert.equal(provenance.lockProof.ref, 'src-tauri/Cargo.lock');

  const materialized = readFileSync(join(harness.out, 'manifest.yml'), 'utf8');
  assert.equal(materialized, committedManifest(harness));
  assert.equal(existsSync(join(harness.out, 'flatpak-preflight.log')), false);

  const log = calls(harness);
  for (const ref of REQUIRED_REFS) {
    assert.ok(log.includes(`info --show-commit ${ref}`), `checked ${ref}`);
  }
  assert.ok(log.includes('--modversion webkit2gtk-4.1'));
});

test('MINIMA_NATIVE_COMMIT is canonical and has no HEAD or argument fallback', (t) => {
  const harness = newHarness(t);
  const out = join(harness.root, 'no-commit');
  const result = run(harness, 'preflight', out, { MINIMA_NATIVE_COMMIT: '' });

  assert.equal(result.status, 2);
  assert.match(result.stderr, /MINIMA_NATIVE_COMMIT/);
  assert.equal(existsSync(out), false);

  const extra = spawnSync(
    'bash',
    ['--noprofile', '--norc', SCRIPT, 'preflight', join(harness.root, 'arg-commit'), FAKE_COMMIT],
    { encoding: 'utf8', env: { ...harness.env, MINIMA_NATIVE_COMMIT: '' } },
  );
  assert.equal(extra.status, 2);
  assert.equal(existsSync(join(harness.root, 'arg-commit')), false);
});

test('refuses pre-existing output content instead of deleting or overwriting it', (t) => {
  const harness = newHarness(t);
  const out = join(harness.root, 'occupied');
  mkdirSync(join(out, 'build-root'), { recursive: true });
  writeFileSync(join(out, 'build-root', 'keep.txt'), 'user data');
  writeFileSync(join(out, 'sentinel.txt'), 'user sentinel');

  const result = run(harness, 'build', out);
  assert.equal(result.status, 2);
  assert.match(result.stderr, /must be empty/);
  assert.equal(readFileSync(join(out, 'sentinel.txt'), 'utf8'), 'user sentinel');
  assert.equal(readFileSync(join(out, 'build-root', 'keep.txt'), 'utf8'), 'user data');
  assert.deepEqual(readdirSync(out).sort(), ['build-root', 'sentinel.txt']);
  assert.equal(existsSync(join(out, 'provenance.json')), false);
  assert.equal(existsSync(join(out, 'manifest.yml')), false);
  assert.equal(calls(harness), '');

  const realOut = join(harness.root, 'real-out');
  mkdirSync(realOut);
  const linkOut = join(harness.root, 'out-link');
  symlinkSync(realOut, linkOut);
  const linked = run(harness, 'preflight', linkOut);
  assert.equal(linked.status, 2);
  assert.match(linked.stderr, /symlink/);
  assert.deepEqual(readdirSync(realOut), []);
});

test('manifest content comes from the tested commit, not the mutable worktree', (t) => {
  const harness = newHarness(t);
  const worktreeManifest = join(harness.repo, MANIFEST_REL);
  const committed = committedManifest(harness);
  writeFileSync(
    worktreeManifest,
    readFileSync(worktreeManifest, 'utf8').replace('  - --device=dri', '  - --device=dri\n  - --filesystem=host'),
  );

  const out = join(harness.root, 'generate-out');
  const result = run(harness, 'generate', out);
  assert.equal(result.status, 0, result.stderr);
  const materialized = readFileSync(join(out, 'manifest.yml'), 'utf8');
  assert.equal(materialized, committed);
  assert.doesNotMatch(materialized, /--filesystem=host/);
  const provenance = readProvenance(out);
  const manifestInput = provenance.generation.inputs.find(
    (input) => input.ref === MANIFEST_REL,
  );
  assert.equal(manifestInput.sha256, sha256(committed));

  const missing = newHarness(t, { manifest: false });
  const missingOut = join(missing.root, 'preflight');
  const missingResult = run(missing, 'preflight', missingOut);
  assert.equal(missingResult.status, 2);
  assert.match(readProvenance(missingOut).result.blocker.prerequisite, /manifest/);
});

test('preflight blocks with the exact missing toolchain and no pass', (t) => {
  const harness = newHarness(t);
  const missing = join(harness.root, 'missing-flatpak');
  const missingBuilder = join(harness.root, 'missing-builder');
  const result = run(harness, 'preflight', harness.out, {
    MINIMA_FLATPAK_BIN: missing,
    MINIMA_FLATPAK_BUILDER_BIN: missingBuilder,
  });

  assert.equal(result.status, 2, result.stderr);
  const provenance = readProvenance(harness.out);
  assert.equal(provenance.result.disposition, 'blocked');
  assert.ok(provenance.result.blocker.missingTools.includes(missing));
  assert.ok(provenance.result.blocker.missingTools.includes(missingBuilder));
  assert.ok(provenance.result.blocker.prerequisite.includes('flatpak'));
  assert.ok(provenance.result.blocker.affectedIds.includes('G1'));
  assert.equal(provenance.result.native, null);
});

test('preflight blocks a missing named runtime or extension', (t) => {
  const harness = newHarness(t);
  const result = run(harness, 'preflight', harness.out, {
    FAKE_MISSING_REF: 'org.gnome.Sdk//51',
  });

  assert.equal(result.status, 2, result.stderr);
  const provenance = readProvenance(harness.out);
  assert.equal(provenance.result.disposition, 'blocked');
  assert.ok(provenance.result.blocker.missingTools.includes('org.gnome.Sdk//51'));
  assert.match(provenance.result.blocker.prerequisite, /org\.gnome\.Sdk\/\/51/);
});

test('preflight blocks when WebKitGTK 4.1 is absent from the SDK', (t) => {
  const harness = newHarness(t);
  const result = run(harness, 'preflight', harness.out, { FAKE_NO_WEBKIT: '1' });

  assert.equal(result.status, 2, result.stderr);
  const provenance = readProvenance(harness.out);
  assert.equal(provenance.result.disposition, 'blocked');
  assert.ok(
    provenance.result.blocker.missingTools.includes('webkit2gtk-4.1 in org.gnome.Sdk//51'),
  );
});

test('preflight rejects unsafe cache entries before staging', (t) => {
  const harness = newHarness(t);
  symlinkSync(join(harness.root, 'outside'), join(harness.npmCache, '_cacache', 'leak'));
  const result = run(harness, 'build', harness.out);

  assert.equal(result.status, 2, result.stderr);
  const provenance = readProvenance(harness.out);
  assert.equal(provenance.result.disposition, 'blocked');
  assert.ok(
    provenance.result.blocker.missingTools.includes(
      'MINIMA_NPM_CACHE/_cacache (no symlinks or special files)',
    ),
  );
  assert.equal(readdirSync(harness.out).some((entry) => entry.startsWith('flatpak-stage.')), false);
});

test('preflight blocks missing trusted cache subtrees', (t) => {
  const harness = newHarness(t);
  rmSync(join(harness.npmCache, '_cacache'), { recursive: true });
  const result = run(harness, 'preflight', harness.out);

  assert.equal(result.status, 2, result.stderr);
  const provenance = readProvenance(harness.out);
  assert.equal(provenance.result.disposition, 'blocked');
  assert.ok(provenance.result.blocker.missingTools.includes('MINIMA_NPM_CACHE/_cacache'));
});

test('build stages only trusted cache subtrees from the tested commit', (t) => {
  const harness = newHarness(t);
  const result = run(harness, 'build', harness.out);

  assert.equal(result.status, 0, result.stderr);
  const provenance = readProvenance(harness.out);
  assert.equal(provenance.result.disposition, 'pending');
  assert.equal(provenance.result.native.appId, APP_ID);
  assert.equal(provenance.result.native.steps.build, 'pass');
  assert.match(provenance.result.native.package.sha256, /^[0-9a-f]{64}$/);

  const stage = stageDir(harness.out);
  assert.equal(readFileSync(join(stage, 'manifest.yml'), 'utf8'), committedManifest(harness));
  assert.ok(existsSync(join(stage, 'app', 'package.json')));
  assert.ok(existsSync(join(stage, 'inputs', 'npm-cache', '_cacache', 'content-v2')));
  assert.equal(existsSync(join(stage, 'inputs', 'npm-cache', '_logs')), false);
  assert.equal(existsSync(join(stage, 'inputs', 'npm-cache', 'config.npmrc')), false);
  assert.ok(existsSync(join(stage, 'inputs', 'cargo-home', 'registry', 'cache')));
  assert.ok(existsSync(join(stage, 'inputs', 'cargo-home', 'git', 'db')));
  assert.equal(existsSync(join(stage, 'inputs', 'cargo-home', 'credentials.toml')), false);
  assert.equal(existsSync(join(stage, 'inputs', 'cargo-home', 'config.toml')), false);

  const stagedFoliate = join(stage, 'inputs', 'foliate.tar.gz');
  assert.ok(existsSync(stagedFoliate), 'staged Foliate archive exists');
  assert.equal(lstatSync(stagedFoliate).isSymbolicLink(), false);
  assert.equal(readFileSync(stagedFoliate).equals(readFileSync(harness.env.MINIMA_FOLIATE_SOURCE)), true);
  assert.equal(statSync(stagedFoliate).mode & 0o777, 0o444);

  assert.ok(existsSync(bundlePath(harness.out)));
  const log = calls(harness);
  assert.ok(log.includes('flatpak-builder --force-clean --sandbox --disable-download'));
  assert.ok(log.includes('build-bundle --arch=x86_64'));
  assert.ok(log.includes(APP_ID));
});

test('build aborts before the builder when the Foliate copy fails', (t) => {
  const harness = newHarness(t);
  const result = run(harness, 'build', harness.out, { FAKE_CP_FAIL_FOLIATE: '1' });

  assert.equal(result.status, 1, result.stderr);
  const provenance = readProvenance(harness.out);
  assert.equal(provenance.result.disposition, 'fail');
  assert.equal(existsSync(bundlePath(harness.out)), false);
  assert.ok(!calls(harness).includes('flatpak-builder --force-clean'));
});

test('rejects a symlinked Foliate source without invoking the builder', (t) => {
  const harness = newHarness(t);
  const link = join(harness.root, 'foliate-link.tar.gz');
  symlinkSync(join(harness.root, 'foliate.tar.gz'), link);
  const result = run(harness, 'build', harness.out, { MINIMA_FOLIATE_SOURCE: link });

  assert.equal(result.status, 2, result.stderr);
  const provenance = readProvenance(harness.out);
  assert.equal(provenance.result.disposition, 'blocked');
  assert.ok(provenance.result.blocker.missingTools.includes('MINIMA_FOLIATE_SOURCE'));
  assert.ok(!calls(harness).includes('flatpak-builder --force-clean'));
});

test(
  'rejects an unreadable Foliate source before staging',
  { skip: typeof process.getuid === 'function' && process.getuid() === 0 },
  (t) => {
    const harness = newHarness(t);
    chmodSync(join(harness.root, 'foliate.tar.gz'), 0o000);
    const result = run(harness, 'build', harness.out);

    assert.equal(result.status, 2, result.stderr);
    const provenance = readProvenance(harness.out);
    assert.equal(provenance.result.disposition, 'blocked');
    assert.ok(provenance.result.blocker.missingTools.includes('MINIMA_FOLIATE_SOURCE'));
    assert.ok(!calls(harness).includes('flatpak-builder --force-clean'));
  },
);

test('build stops on the first builder failure without exporting a bundle', (t) => {
  const harness = newHarness(t);
  const result = run(harness, 'build', harness.out, { FAKE_BUILD_FAIL: '1' });

  assert.equal(result.status, 1, result.stderr);
  const provenance = readProvenance(harness.out);
  assert.equal(provenance.result.disposition, 'fail');
  assert.equal(provenance.result.native, null);
  assert.equal(existsSync(bundlePath(harness.out)), false);
  assert.ok(!calls(harness).includes('build-bundle'));
});

test('install uses the explicit bundle in a disposable profile', (t) => {
  const harness = newHarness(t);
  const buildOut = join(harness.root, 'build');
  assert.equal(run(harness, 'build', buildOut).status, 0);
  const profile = harness.env.MINIMA_FLATPAK_PROFILE;
  mkdirSync(profile, { recursive: true });
  writeFileSync(join(profile, 'keep.txt'), 'existing profile data');
  const installOut = join(harness.root, 'install');
  const result = run(harness, 'install', installOut, {
    MINIMA_FLATPAK_BUNDLE: bundlePath(buildOut),
  });

  assert.equal(result.status, 0, result.stderr);
  const provenance = readProvenance(installOut);
  assert.equal(provenance.result.disposition, 'pending');
  assert.equal(provenance.result.native.steps.install, 'pass');
  assert.match(provenance.result.native.package.sha256, /^[0-9a-f]{64}$/);
  assert.ok(calls(harness).includes('--user install --noninteractive --no-deps'));
  assert.equal(readFileSync(join(profile, 'keep.txt'), 'utf8'), 'existing profile data');
});

test('install stops with a blocker when the bundle is absent', (t) => {
  const harness = newHarness(t);
  const result = run(harness, 'install', harness.out, { MINIMA_FLATPAK_BUNDLE: '' });

  assert.equal(result.status, 2, result.stderr);
  const provenance = readProvenance(harness.out);
  assert.equal(provenance.result.disposition, 'blocked');
  assert.match(provenance.result.blocker.prerequisite, /bundle/);
  assert.equal(calls(harness).includes('--user install'), false);
});

test('install refuses a profile inside the real HOME without creating it', (t) => {
  const harness = newHarness(t);
  const buildOut = join(harness.root, 'build');
  assert.equal(run(harness, 'build', buildOut).status, 0);
  const profile = join(harness.home, 'profile');
  const result = run(harness, 'install', join(harness.root, 'install-home'), {
    MINIMA_FLATPAK_BUNDLE: bundlePath(buildOut),
    MINIMA_FLATPAK_PROFILE: profile,
  });

  assert.equal(result.status, 2, result.stderr);
  const provenance = readProvenance(join(harness.root, 'install-home'));
  assert.equal(provenance.result.disposition, 'blocked');
  assert.ok(provenance.result.blocker.prerequisite.includes('MINIMA_FLATPAK_PROFILE'));
  assert.equal(existsSync(profile), false);
  assert.equal(calls(harness).includes('--user install'), false);
});

test('install refuses a profile symlink that resolves to the real HOME', (t) => {
  const harness = newHarness(t);
  const buildOut = join(harness.root, 'build');
  assert.equal(run(harness, 'build', buildOut).status, 0);
  const link = join(harness.root, 'profile-link');
  symlinkSync(harness.home, link);
  const result = run(harness, 'install', join(harness.root, 'install-link'), {
    MINIMA_FLATPAK_BUNDLE: bundlePath(buildOut),
    MINIMA_FLATPAK_PROFILE: link,
  });

  assert.equal(result.status, 2, result.stderr);
  assert.match(
    readProvenance(join(harness.root, 'install-link')).result.blocker.prerequisite,
    /MINIMA_FLATPAK_PROFILE/,
  );
});

test('install refuses a symlinked XDG directory that escapes the profile', (t) => {
  const harness = newHarness(t);
  const buildOut = join(harness.root, 'build');
  assert.equal(run(harness, 'build', buildOut).status, 0);
  const profile = join(harness.root, 'profile-xdg');
  mkdirSync(join(harness.home, '.local'), { recursive: true });
  mkdirSync(join(profile, '.local'), { recursive: true });
  symlinkSync(join(harness.home, '.local'), join(profile, '.local', 'share'));
  const result = run(harness, 'install', join(harness.root, 'install-xdg'), {
    MINIMA_FLATPAK_BUNDLE: bundlePath(buildOut),
    MINIMA_FLATPAK_PROFILE: profile,
  });

  assert.equal(result.status, 2, result.stderr);
  assert.match(
    readProvenance(join(harness.root, 'install-xdg')).result.blocker.prerequisite,
    /XDG/,
  );
  assert.equal(calls(harness).includes('--user install'), false);
});

test('launch requires and observes a newly spawned instance', (t) => {
  const harness = newHarness(t);
  const buildOut = join(harness.root, 'build');
  const installOut = join(harness.root, 'install');
  assert.equal(run(harness, 'build', buildOut).status, 0);
  assert.equal(
    run(harness, 'install', installOut, { MINIMA_FLATPAK_BUNDLE: bundlePath(buildOut) }).status,
    0,
  );

  const launchOut = join(harness.root, 'launch');
  const result = run(harness, 'launch', launchOut, {
    MINIMA_FLATPAK_BUNDLE: bundlePath(buildOut),
  });

  assert.equal(result.status, 0, result.stderr);
  const provenance = readProvenance(launchOut);
  assert.equal(provenance.result.disposition, 'pending');
  assert.equal(provenance.result.native.steps.launch, 'pass');
  assert.equal(provenance.result.native.steps.build, 'not-run');
  assert.ok(calls(harness).includes(`run ${APP_ID}`));

  const profile = harness.env.MINIMA_FLATPAK_PROFILE;
  const profileEnv = readFileSync(harness.env.FAKE_PROFILE_ENV, 'utf8');
  assert.match(profileEnv, new RegExp(`^HOME=${profile}$`, 'm'));
  assert.match(profileEnv, new RegExp(`^XDG_DATA_HOME=${profile}/\\.local/share$`, 'm'));
});

test('launch does not pass from an already running instance', (t) => {
  const harness = newHarness(t);
  const buildOut = join(harness.root, 'build');
  const installOut = join(harness.root, 'install');
  assert.equal(run(harness, 'build', buildOut).status, 0);
  assert.equal(
    run(harness, 'install', installOut, { MINIMA_FLATPAK_BUNDLE: bundlePath(buildOut) }).status,
    0,
  );

  const launchOut = join(harness.root, 'launch-existing');
  const result = run(harness, 'launch', launchOut, {
    MINIMA_FLATPAK_BUNDLE: bundlePath(buildOut),
    FAKE_EXISTING: 'existing-1',
    FAKE_NO_NEW_INSTANCE: '1',
  });

  assert.equal(result.status, 0, result.stderr);
  const provenance = readProvenance(launchOut);
  assert.equal(provenance.result.disposition, 'pending');
  assert.equal(provenance.result.native.steps.launch, 'pending');
  assert.notEqual(provenance.result.native.steps.launch, 'pass');
});

test('launch reports execution failure when flatpak run exits without a new instance', (t) => {
  const harness = newHarness(t);
  const buildOut = join(harness.root, 'build');
  const installOut = join(harness.root, 'install');
  assert.equal(run(harness, 'build', buildOut).status, 0);
  assert.equal(
    run(harness, 'install', installOut, { MINIMA_FLATPAK_BUNDLE: bundlePath(buildOut) }).status,
    0,
  );

  const launchOut = join(harness.root, 'launch-fail');
  const result = run(harness, 'launch', launchOut, {
    MINIMA_FLATPAK_BUNDLE: bundlePath(buildOut),
    FAKE_RUN_EXIT: '3',
  });

  assert.equal(result.status, 1, result.stderr);
  const provenance = readProvenance(launchOut);
  assert.equal(provenance.result.disposition, 'fail');
  assert.equal(provenance.result.native.steps.launch, 'not-run');
});

test('the manifest installs a real icon at the size its hicolor path declares', () => {
  const manifest = readFileSync(REAL_MANIFEST, 'utf8');
  const png = readFileSync(join(REPO, 'src-tauri/icons/icon.png'));
  // IHDR: width and height are the big-endian words at bytes 16 and 20.
  assert.deepEqual([png.readUInt32BE(16), png.readUInt32BE(20)], [512, 512]);
  assert.match(manifest, new RegExp(`src-tauri/icons/icon\\.png /app/share/icons/hicolor/512x512/apps/${APP_ID}\\.png`));
  // flatpak refuses to export icons over 512 px, and the washi SVG declares 1254.
  assert.doesNotMatch(manifest, /hicolor\/scalable/);
});

test('the README host-checks assertion rejects a seeded pass claim and a seeded secret value', () => {
  const text = readFileSync(README, 'utf8');
  assert.throws(
    () => assertReadmeHostChecks(text + '\nThe launcher icon check passed on Fedora.\n'),
    /README claims an unverified check/,
  );
  assert.throws(
    () => assertReadmeHostChecks(text + '\nVITE_MINIMA_DROPBOX_APP_KEY=abcdefgh12345678\n'),
    /expected to not match/,
  );
  assert.throws(
    () => assertReadmeHostChecks(text + '\nghp_' + 'a'.repeat(24) + '\n'),
    /secret value matching/,
  );
  assert.doesNotThrow(() => assertReadmeHostChecks(text));
});

// The README's commands are what a person with an older bundle runs, so the
// block itself is run here, against a made-up home.
const OLD_APP_ID = 'io.github.paolosantucci.minima';

function moveDataCommands() {
  const block = readFileSync(README, 'utf8').match(/### Keep the library of an older bundle[\s\S]*?```sh\n([\s\S]*?)```/);
  assert.ok(block, 'the README has the commands');
  return block[1];
}

function homeWithOldLibrary(t) {
  const home = mkdtempSync(join(tmpdir(), 'minima-home-'));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const data = join(home, '.var/app', OLD_APP_ID, 'data', OLD_APP_ID);
  mkdirSync(join(data, 'localstorage'), { recursive: true });
  writeFileSync(join(data, 'minima.sqlite3'), 'books');
  writeFileSync(join(data, 'localstorage/settings'), 'settings');
  return { home, old: data, moved: join(home, '.var/app', APP_ID, 'data', OLD_APP_ID) };
}

const runCommands = (home) =>
  spawnSync('bash', ['-c', moveDataCommands()], { encoding: 'utf8', env: { PATH: process.env.PATH, HOME: home } });

test('the README commands copy the library of an older bundle and keep the original', (t) => {
  const { home, old, moved } = homeWithOldLibrary(t);
  const result = runCommands(home);
  assert.equal(result.status, 0, result.stderr);
  for (const root of [old, moved]) {
    assert.equal(readFileSync(join(root, 'minima.sqlite3'), 'utf8'), 'books');
    assert.equal(readFileSync(join(root, 'localstorage/settings'), 'utf8'), 'settings');
  }
});

test('the README commands never touch a library the new bundle already has', (t) => {
  const { home, moved } = homeWithOldLibrary(t);
  mkdirSync(moved, { recursive: true });
  writeFileSync(join(moved, 'minima.sqlite3'), 'newer books');
  assert.notEqual(runCommands(home).status, 0);
  assert.equal(readFileSync(join(moved, 'minima.sqlite3'), 'utf8'), 'newer books');
  assert.deepEqual(readdirSync(join(home, '.var/app', APP_ID)), ['data']);
});
