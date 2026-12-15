/* SPDX-License-Identifier: MPL-2.0 */
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  existsSync,
  linkSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  symlinkSync,
  truncateSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import test from 'node:test';

import {
  FOLIATE_MAX_SOURCE_BYTES,
  FOLIATE_REVISION,
  FOLIATE_SHA256,
  FoliatePreparationError,
  prepareFoliate,
} from './prepare-foliate.mjs';

const TEST_REVISION = 'f'.repeat(40);
const REPO_ROOT = fileURLToPath(new URL('../', import.meta.url));
const SCRIPT_PATH = fileURLToPath(new URL('./prepare-foliate.mjs', import.meta.url));
const PINNED_TARGET = join(REPO_ROOT, 'vendor', 'foliate-js');

const FIXTURE_FILES = {
  'epub.js': "export const epub = 'fixture';\n",
  'epubcfi.js': "export const cfi = 'fixture';\n",
  'view.js': "export const view = 'fixture';\n",
  LICENSE: 'MIT License\n\nCopyright (c) Foliate fixture\n',
  'vendor/zip.js': '// upstream zip placeholder\n',
  'vendor/fflate.js': '// upstream fflate placeholder\n',
  'pdf.js': '// upstream pdf placeholder\n',
};

const ZIP_SUBSTITUTION = "export * from '@zip.js/zip.js';\n";
const FFLATE_SUBSTITUTION = "export * from 'fflate';\n";

function createTempDir(t, prefix = 'minima-foliate-test-') {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function writeFixtureTree(work, rootName, options = {}) {
  const { omit = [], extras = {}, license = FIXTURE_FILES.LICENSE } = options;
  const files = { ...FIXTURE_FILES, ...extras };
  if (license !== undefined) files.LICENSE = license;
  for (const [relative, content] of Object.entries(files)) {
    if (omit.includes(relative)) continue;
    const destination = join(work, rootName, relative);
    mkdirSync(dirname(destination), { recursive: true });
    writeFileSync(destination, content);
  }
}

function sha256(path) {
  return createHash('sha256').update(readFileSync(path)).digest('hex');
}

function makeArchive(t, options = {}) {
  const {
    revision = TEST_REVISION,
    omit = [],
    extras = {},
    license,
    transform = null,
    extraTopLevel = null,
    symlink = null,
    hardlink = null,
    format = null,
  } = options;
  const work = createTempDir(t);
  const rootName = `foliate-js-${revision}`;
  const archive = join(work, 'foliate-source.tar.gz');
  writeFixtureTree(work, rootName, { omit, extras, license });
  if (symlink) symlinkSync(symlink.target, join(work, rootName, symlink.name));
  if (hardlink) linkSync(join(work, rootName, hardlink.target), join(work, rootName, hardlink.name));
  if (extraTopLevel) writeFileSync(join(work, extraTopLevel), 'extra\n');

  const args = [];
  if (format) args.push(`--format=${format}`);
  args.push('-czf', archive, '-C', work);
  if (transform) {
    for (const expression of Array.isArray(transform) ? transform : [transform]) {
      args.push(`--transform=${expression}`);
    }
  }
  args.push(rootName);
  if (extraTopLevel) args.push(extraTopLevel);
  execFileSync('tar', args, { stdio: ['ignore', 'ignore', 'ignore'] });

  return { archive, digest: sha256(archive), revision, rootName };
}

function prepareOptions(fixture, vendorDir) {
  return {
    source: fixture.archive,
    vendorDir,
    revision: fixture.revision,
    expectedSha256: fixture.digest,
  };
}

function snapshot(directory) {
  if (!existsSync(directory)) return null;
  const contents = {};
  const walk = (relative) => {
    const absolute = relative === '' ? directory : join(directory, relative);
    for (const entry of readdirSync(absolute, { withFileTypes: true }).sort((a, b) =>
      a.name.localeCompare(b.name),
    )) {
      const next = relative === '' ? entry.name : `${relative}/${entry.name}`;
      if (entry.isDirectory()) walk(next);
      else contents[next] = readFileSync(join(directory, next)).toString('base64');
    }
  };
  walk('');
  return contents;
}

function assertCategorizedError(action, code) {
  assert.throws(action, (error) => {
    assert.ok(error instanceof FoliatePreparationError, `expected FoliatePreparationError, got ${error}`);
    assert.equal(error.code, code);
    return true;
  });
}

function vendorEntryNames(vendorDir) {
  if (!existsSync(vendorDir)) return [];
  return readdirSync(vendorDir).sort();
}

function createPriorTarget(vendorDir, marker = 'prior-target') {
  const target = join(vendorDir, 'foliate-js');
  mkdirSync(join(target, 'vendor'), { recursive: true });
  writeFileSync(join(target, 'epub.js'), `${marker}\n`);
  writeFileSync(join(target, 'LICENSE'), `${marker} license\n`);
  writeFileSync(join(target, 'vendor', 'zip.js'), `${marker} zip\n`);
  writeFileSync(join(target, '.minima-revision'), FOLIATE_REVISION);
  return target;
}

function assertNoInvocationArtifacts(vendorDir) {
  for (const name of vendorEntryNames(vendorDir)) {
    assert.ok(
      !name.startsWith('.foliate-staging-') && !name.startsWith('.foliate-backup-'),
      `leftover invocation artifact: ${name}`,
    );
  }
  assert.ok(!existsSync(join(vendorDir, '.foliate-prepare.lock')), 'lock was not released');
}

test('prepares a valid archive with pinned metadata, substitutions and license', async (t) => {
  const vendorDir = createTempDir(t);
  const fixture = makeArchive(t);

  const target = prepareFoliate(prepareOptions(fixture, vendorDir));

  assert.equal(target, join(vendorDir, 'foliate-js'));
  assert.equal(readFileSync(join(target, '.minima-revision'), 'utf8'), TEST_REVISION);
  assert.equal(readFileSync(join(target, 'epub.js'), 'utf8'), FIXTURE_FILES['epub.js']);
  assert.equal(readFileSync(join(target, 'view.js'), 'utf8'), FIXTURE_FILES['view.js']);
  assert.equal(readFileSync(join(target, 'LICENSE'), 'utf8'), FIXTURE_FILES.LICENSE);
  assert.equal(readFileSync(join(target, 'vendor', 'zip.js'), 'utf8'), ZIP_SUBSTITUTION);
  assert.equal(readFileSync(join(target, 'vendor', 'fflate.js'), 'utf8'), FFLATE_SUBSTITUTION);

  const pdf = readFileSync(join(target, 'pdf.js'), 'utf8');
  assert.notEqual(pdf, FIXTURE_FILES['pdf.js']);
  const { makePDF } = await import(pathToFileURL(join(target, 'pdf.js')).href);
  await assert.rejects(() => makePDF(), /PDF is outside the Minima EPUB PoC/);

  assertNoInvocationArtifacts(vendorDir);
});

test('accepts archives with GNU PAX metadata records', (t) => {
  const vendorDir = createTempDir(t);
  const fixture = makeArchive(t, { format: 'pax' });

  const target = prepareFoliate(prepareOptions(fixture, vendorDir));

  assert.equal(readFileSync(join(target, 'epub.js'), 'utf8'), FIXTURE_FILES['epub.js']);
  assert.equal(readFileSync(join(target, 'LICENSE'), 'utf8'), FIXTURE_FILES.LICENSE);
  assert.equal(readFileSync(join(target, '.minima-revision'), 'utf8'), TEST_REVISION);
  assertNoInvocationArtifacts(vendorDir);
});

test('exports the reconfirmed pinned revision and digest constants', () => {
  assert.equal(FOLIATE_REVISION, '78914aef4466eb960965702401634c2cb348e9b1');
  assert.equal(FOLIATE_SHA256, '4878cd5f04073af5046ea543da73a963a7f9e1a4b30ddc63ac86cea5adf02f38');
});

test('repeated preparation is deterministic', (t) => {
  const vendorDir = createTempDir(t);
  const fixture = makeArchive(t);

  prepareFoliate(prepareOptions(fixture, vendorDir));
  const first = snapshot(join(vendorDir, 'foliate-js'));
  prepareFoliate(prepareOptions(fixture, vendorDir));
  const second = snapshot(join(vendorDir, 'foliate-js'));

  assert.deepEqual(second, first);
  assertNoInvocationArtifacts(vendorDir);
});

test('missing source fails without touching a prior target or trusting its stamp', (t) => {
  const vendorDir = createTempDir(t);
  const target = createPriorTarget(vendorDir);
  const before = snapshot(target);

  assertCategorizedError(
    () =>
      prepareFoliate({
        source: undefined,
        vendorDir,
        revision: TEST_REVISION,
        expectedSha256: '0'.repeat(64),
      }),
    'MISSING_SOURCE',
  );
  assert.deepEqual(snapshot(target), before);

  assertCategorizedError(
    () =>
      prepareFoliate({
        source: join(vendorDir, 'absent.tar.gz'),
        vendorDir,
        revision: TEST_REVISION,
        expectedSha256: '0'.repeat(64),
      }),
    'MISSING_SOURCE',
  );
  assert.deepEqual(snapshot(target), before);
  assert.deepEqual(vendorEntryNames(vendorDir), ['foliate-js']);
});

test('wrong digest, wrong root revision and corrupt gzip preserve the prior target', (t) => {
  const cases = [
    {
      name: 'wrong digest',
      code: 'CHECKSUM_MISMATCH',
      setup: () => {
        const fixture = makeArchive(t);
        return { ...fixture, digest: '0'.repeat(64) };
      },
    },
    {
      name: 'wrong root revision',
      code: 'REVISION_MISMATCH',
      setup: () => {
        const fixture = makeArchive(t);
        return { ...fixture, revision: '0'.repeat(40) };
      },
    },
    {
      name: 'corrupt gzip',
      code: 'INVALID_ARCHIVE',
      setup: () => {
        const work = createTempDir(t);
        const archive = join(work, 'corrupt.tar.gz');
        writeFileSync(archive, 'this is not a gzip stream\n');
        return { archive, digest: sha256(archive), revision: TEST_REVISION };
      },
    },
  ];

  for (const testCase of cases) {
    const vendorDir = createTempDir(t);
    const target = createPriorTarget(vendorDir);
    const before = snapshot(target);
    const fixture = testCase.setup();

    assertCategorizedError(() => prepareFoliate(prepareOptions(fixture, vendorDir)), testCase.code);
    assert.deepEqual(snapshot(target), before, `${testCase.name}: prior target changed`);
    assertNoInvocationArtifacts(vendorDir);
  }
});

test('rejects traversal, absolute, symlink and hardlink entries before extraction', (t) => {
  const cases = [
    {
      name: 'traversal',
      code: 'UNSAFE_ARCHIVE',
      options: (rootName) => ({
        extras: { 'evil.txt': 'evil\n' },
        transform: `s|^${rootName}/evil.txt|../evil|`,
      }),
    },
    {
      name: 'absolute',
      code: 'UNSAFE_ARCHIVE',
      options: (rootName) => ({
        extras: { 'evil.txt': 'evil\n' },
        transform: `s|^${rootName}/evil.txt|/absolute-evil|`,
      }),
    },
    {
      name: 'symlink',
      code: 'UNSAFE_ARCHIVE',
      options: () => ({ symlink: { name: 'link.js', target: '/etc/passwd' } }),
    },
    {
      name: 'hardlink',
      code: 'UNSAFE_ARCHIVE',
      options: () => ({ hardlink: { name: 'hard.js', target: 'epub.js' } }),
    },
    {
      name: 'extra top-level entry',
      code: 'UNSAFE_ARCHIVE',
      options: () => ({ extraTopLevel: 'unexpected.txt' }),
    },
  ];

  for (const testCase of cases) {
    const vendorDir = createTempDir(t);
    const target = createPriorTarget(vendorDir);
    const before = snapshot(target);
    const rootName = `foliate-js-${TEST_REVISION}`;
    const fixture = makeArchive(t, testCase.options(rootName));

    assertCategorizedError(() => prepareFoliate(prepareOptions(fixture, vendorDir)), testCase.code);
    assert.deepEqual(snapshot(target), before, `${testCase.name}: prior target changed`);
    assertNoInvocationArtifacts(vendorDir);
  }
});

test('rejects archives missing a license or engine entry without publishing', (t) => {
  for (const [name, options] of [
    ['license', { omit: ['LICENSE'] }],
    ['empty license', { license: '' }],
    ['epub entry', { omit: ['epub.js'] }],
    ['view entry', { omit: ['view.js'] }],
  ]) {
    const vendorDir = createTempDir(t);
    const target = createPriorTarget(vendorDir);
    const before = snapshot(target);
    const fixture = makeArchive(t, options);

    assertCategorizedError(() => prepareFoliate(prepareOptions(fixture, vendorDir)), 'MISSING_ENTRY');
    assert.deepEqual(snapshot(target), before, `${name}: prior target changed`);
    assertNoInvocationArtifacts(vendorDir);
  }
});

test('filesystem failure during staging publishes nothing and preserves the prior target', (t) => {
  const vendorDir = createTempDir(t);
  const target = createPriorTarget(vendorDir);
  const before = snapshot(target);
  const rootName = `foliate-js-${TEST_REVISION}`;
  const fixture = makeArchive(t, {
    omit: ['vendor/zip.js', 'vendor/fflate.js'],
    extras: { 'a.txt': 'a\n', 'b.txt': 'b\n' },
    transform: [
      `s|^${rootName}/a.txt|${rootName}/vendor|`,
      `s|^${rootName}/b.txt|${rootName}/vendor/child.js|`,
    ],
  });

  assertCategorizedError(() => prepareFoliate(prepareOptions(fixture, vendorDir)), 'FILESYSTEM');
  assert.deepEqual(snapshot(target), before);
  assertNoInvocationArtifacts(vendorDir);
});

test('an exclusive lock blocks a contending preparer and is released afterwards', (t) => {
  const vendorDir = createTempDir(t);
  const target = createPriorTarget(vendorDir);
  const fixture = makeArchive(t);
  const lock = join(vendorDir, '.foliate-prepare.lock');
  writeFileSync(lock, 'other-owner\n');
  const before = snapshot(target);

  assertCategorizedError(() => prepareFoliate(prepareOptions(fixture, vendorDir)), 'LOCKED');
  assert.deepEqual(snapshot(target), before);
  assert.ok(existsSync(lock), 'a held lock must not be stolen or removed');

  rmSync(lock);
  prepareFoliate(prepareOptions(fixture, vendorDir));
  assertNoInvocationArtifacts(vendorDir);
  assert.ok(existsSync(join(vendorDir, 'foliate-js', 'epub.js')));
});

test('successful republication replaces the prior target and removes invocation artifacts', (t) => {
  const vendorDir = createTempDir(t);
  const fixture = makeArchive(t);
  const staleTarget = createPriorTarget(vendorDir, 'stale-target');
  writeFileSync(join(staleTarget, 'stale.txt'), 'stale\n');

  prepareFoliate(prepareOptions(fixture, vendorDir));

  const target = join(vendorDir, 'foliate-js');
  assert.equal(readFileSync(join(target, 'epub.js'), 'utf8'), FIXTURE_FILES['epub.js']);
  assert.ok(!existsSync(join(target, 'stale.txt')), 'stale target content survived');
  assertNoInvocationArtifacts(vendorDir);
});

test('rejects a non-regular or empty source before reading it', (t) => {
  const vendorDir = createTempDir(t);
  const target = createPriorTarget(vendorDir);
  const before = snapshot(target);
  const fixture = makeArchive(t);
  const link = join(createTempDir(t), 'linked-archive.tar.gz');
  symlinkSync(fixture.archive, link);
  const empty = join(createTempDir(t), 'empty.tar.gz');
  writeFileSync(empty, '');

  for (const source of [createTempDir(t), link, empty]) {
    assertCategorizedError(
      () => prepareFoliate({ source, vendorDir, revision: TEST_REVISION, expectedSha256: fixture.digest }),
      'MISSING_SOURCE',
    );
    assert.deepEqual(snapshot(target), before);
    assertNoInvocationArtifacts(vendorDir);
  }
});

test('rejects an oversized compressed source before reading it', (t) => {
  const vendorDir = createTempDir(t);
  const target = createPriorTarget(vendorDir);
  const before = snapshot(target);
  const oversized = join(createTempDir(t), 'oversized.tar.gz');
  writeFileSync(oversized, '');
  truncateSync(oversized, FOLIATE_MAX_SOURCE_BYTES + 1);

  assertCategorizedError(
    () =>
      prepareFoliate({
        source: oversized,
        vendorDir,
        revision: TEST_REVISION,
        expectedSha256: '0'.repeat(64),
      }),
    'SOURCE_TOO_LARGE',
  );
  assert.deepEqual(snapshot(target), before);
  assertNoInvocationArtifacts(vendorDir);
});

test('categorizes an unusable vendor directory without creating a lock', (t) => {
  const fixture = makeArchive(t);
  const parent = createTempDir(t);
  const vendorFile = join(parent, 'vendor');
  writeFileSync(vendorFile, 'not a directory\n');

  assertCategorizedError(
    () => prepareFoliate(prepareOptions(fixture, vendorFile)),
    'FILESYSTEM',
  );
  assert.deepEqual(readdirSync(parent), ['vendor']);
});

test('diagnostics stay path-free and document lock remediation', (t) => {
  const script = readFileSync(SCRIPT_PATH, 'utf8');
  for (const token of [
    'constants.O_NOFOLLOW',
    'constants.O_NONBLOCK',
    'confirm no preparer is running',
    'basename(publication.retainedBackup)',
  ]) {
    assert.ok(script.includes(token), `prepare-foliate.mjs is missing ${token}`);
  }
  assert.ok(!script.includes('prepared Foliate at ${target}'));

  const work = createTempDir(t);
  const archive = join(work, 'wrong.tar.gz');
  writeFileSync(archive, 'not the pinned archive\n');
  const result = spawnSync(process.execPath, [SCRIPT_PATH], {
    encoding: 'utf8',
    env: { ...process.env, MINIMA_FOLIATE_SOURCE: archive },
    timeout: 15_000,
  });

  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /CHECKSUM_MISMATCH/);
  assert.ok(!result.stderr.includes(work), 'diagnostics must not include the absolute source directory');
  assert.ok(!result.stderr.includes(archive), 'diagnostics must not include the absolute source path');
});

test('the CLI fails closed without a source and never falls back to network', (t) => {
  const script = readFileSync(SCRIPT_PATH, 'utf8');
  for (const forbidden of [
    'https://',
    'http://',
    'node:http',
    'node:https',
    'node:net',
    'node:dgram',
    'node:tls',
    'child_process',
    'execFile',
    'execSync',
    'spawnSync',
    'curl',
    'wget',
    'git fetch',
  ]) {
    assert.ok(!script.includes(forbidden), `prepare-foliate.mjs must not contain ${forbidden}`);
  }

  const before = snapshot(PINNED_TARGET);
  const environment = { ...process.env };
  delete environment.MINIMA_FOLIATE_SOURCE;
  const result = spawnSync(process.execPath, [SCRIPT_PATH], {
    encoding: 'utf8',
    env: environment,
    timeout: 15_000,
  });

  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /MISSING_SOURCE/);
  assert.doesNotMatch(result.stderr, /at .*prepare-foliate\.mjs/, 'CLI should not print a stack trace');
  assert.deepEqual(snapshot(PINNED_TARGET), before);

  const work = createTempDir(t);
  const archive = join(work, 'wrong.tar.gz');
  writeFileSync(archive, 'not the pinned archive\n');
  const rejected = spawnSync(process.execPath, [SCRIPT_PATH], {
    encoding: 'utf8',
    env: { ...process.env, MINIMA_FOLIATE_SOURCE: archive },
    timeout: 15_000,
  });
  assert.notEqual(rejected.status, 0);
  assert.match(rejected.stderr, /CHECKSUM_MISMATCH/);
  assert.deepEqual(snapshot(PINNED_TARGET), before);
});
