/* SPDX-License-Identifier: MPL-2.0 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { strFromU8, unzipSync } from 'fflate';
import { FIXTURE_SHA256, buildEpubBytes } from './generate-native-smoke-fixture.mjs';

const scriptPath = fileURLToPath(new URL('./generate-native-smoke-fixture.mjs', import.meta.url));
const repoRoot = fileURLToPath(new URL('..', import.meta.url));
const fixturePath = join(repoRoot, 'tests/fixtures/native-smoke/minima-smoke.epub');
const fixtureReadme = join(repoRoot, 'tests/fixtures/native-smoke/README.md');
const smokeDoc = join(repoRoot, 'docs/native-smoke.md');

const sha256 = bytes => createHash('sha256').update(bytes).digest('hex');
const text = (entries, name) => strFromU8(entries[name]);

/** Locate `mimetype` in the raw local header so stored/first/extra-field rules are checked on bytes. */
function readFirstLocalHeader(bytes) {
  const view = Buffer.from(bytes);
  assert.equal(view.readUInt32LE(0), 0x04034b50, 'first local file header signature');
  const nameLength = view.readUInt16LE(26);
  const extraLength = view.readUInt16LE(28);
  return {
    method: view.readUInt16LE(8),
    name: view.subarray(30, 30 + nameLength).toString('utf8'),
    extraLength,
    compressedSize: view.readUInt32LE(18),
    uncompressedSize: view.readUInt32LE(22),
  };
}

test('generator is deterministic and produces fixed bytes', () => {
  const first = buildEpubBytes();
  const second = buildEpubBytes();
  assert.deepEqual(Buffer.from(first), Buffer.from(second));
  assert.equal(sha256(first), sha256(second));
  assert.equal(sha256(first), FIXTURE_SHA256);
});

test('committed fixture matches the declared constant and generator output', () => {
  const committed = readFileSync(fixturePath);
  assert.equal(sha256(committed), FIXTURE_SHA256);
  assert.deepEqual(committed, Buffer.from(buildEpubBytes()));
});

test('CLI writes the same reproducible fixture', () => {
  const first = mkdtempSync(join(tmpdir(), 'minima-fixture-a-'));
  const second = mkdtempSync(join(tmpdir(), 'minima-fixture-b-'));
  try {
    execFileSync(process.execPath, [scriptPath, '--output', join(first, 'smoke.epub')]);
    execFileSync(process.execPath, [scriptPath, '--output', join(second, 'smoke.epub')]);
    const a = readFileSync(join(first, 'smoke.epub'));
    const b = readFileSync(join(second, 'smoke.epub'));
    assert.equal(sha256(a), FIXTURE_SHA256);
    assert.deepEqual(a, b);
  } finally {
    rmSync(first, { recursive: true, force: true });
    rmSync(second, { recursive: true, force: true });
  }
});

test('CLI output is identical across host timezones', () => {
  const zones = ['UTC', 'Pacific/Kiritimati', 'Pacific/Midway', 'America/New_York'];
  const dir = mkdtempSync(join(tmpdir(), 'minima-fixture-tz-'));
  try {
    const outputs = zones.map(zone => {
      const output = join(dir, `${zone.replaceAll('/', '_')}.epub`);
      execFileSync(process.execPath, [scriptPath, '--output', output], {
        env: { ...process.env, TZ: zone },
      });
      return readFileSync(output);
    });
    for (const [index, bytes] of outputs.entries()) {
      assert.equal(sha256(bytes), FIXTURE_SHA256, `digest is stable in ${zones[index]}`);
    }
    for (const bytes of outputs.slice(1)) assert.deepEqual(bytes, outputs[0], 'every timezone yields the same bytes');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('fixture is a minimal EPUB with a stored first mimetype and no remote or active content', () => {
  const bytes = readFileSync(fixturePath);
  const header = readFirstLocalHeader(bytes);
  assert.equal(header.name, 'mimetype');
  assert.equal(header.method, 0, 'mimetype must be stored (no compression)');
  assert.equal(header.extraLength, 0, 'mimetype must not carry an extra field');
  assert.equal(header.compressedSize, 20);
  assert.equal(header.uncompressedSize, 20);

  const entries = unzipSync(new Uint8Array(bytes));
  assert.equal(text(entries, 'mimetype'), 'application/epub+zip');
  assert.ok(entries['META-INF/container.xml'], 'container.xml present');
  assert.ok(!entries['META-INF/encryption.xml'], 'no DRM encryption metadata');
  assert.ok(!entries['META-INF/rights.xml'], 'no DRM rights metadata');

  const container = text(entries, 'META-INF/container.xml');
  const opfPath = container.match(/full-path="([^"]+)"/)?.[1];
  assert.ok(opfPath, 'container declares a rootfile');
  assert.ok(entries[opfPath], 'rootfile exists in the archive');

  const opf = text(entries, opfPath);
  assert.equal(opf.match(/<dc:title>([^<]+)<\/dc:title>/)?.[1], 'Minima Native Smoke');
  assert.match(opf, /<package[^>]+version="3\.0"/);
  const spine = opf.match(/<spine\b[\s\S]*?<\/spine>/)?.[0] ?? '';
  assert.ok((spine.match(/<itemref\b/g) ?? []).length >= 2, 'at least two spine items');
  assert.match(opf, /properties="nav"/);

  for (const [name, data] of Object.entries(entries)) {
    if (name === 'mimetype' || !name.endsWith('.xml') && !name.endsWith('.opf') && !name.endsWith('.xhtml')) continue;
    const content = strFromU8(data);
    assert.doesNotMatch(content, /<script\b/i, `${name} carries no script`);
    assert.doesNotMatch(content, /<iframe\b/i, `${name} carries no iframe`);
    assert.doesNotMatch(content, /javascript:/i, `${name} carries no javascript URL`);
    for (const [, target] of content.matchAll(/(?:href|src)="([^"]+)"/g)) {
      assert.doesNotMatch(target, /^(?:[a-z][a-z0-9+.-]*:|\/\/)/i, `${name} references no remote resource: ${target}`);
      assert.doesNotMatch(target, /\.\./, `${name} references no parent traversal: ${target}`);
    }
  }
});

test('fixture README documents the deterministic recipe and digest', () => {
  const readme = readFileSync(fixtureReadme, 'utf8');
  assert.match(readme, /Minima Native Smoke/);
  assert.ok(readme.includes(FIXTURE_SHA256), 'README carries the fixture SHA-256');
  assert.match(readme, /tests\/fixtures\/native-smoke\/minima-smoke\.epub/);
  assert.match(readme, /scripts\/generate-native-smoke-fixture\.mjs/);
  assert.match(readme, /docs\/native-smoke\.md/);
  assert.match(readme, /synthetic/i);
  assert.match(readme, /DRM/);
  assert.match(readme, /copyright/i);
});

test('shared protocol covers import, navigate, terminate, reopen and read-only SQLite on three lanes', () => {
  const doc = readFileSync(smokeDoc, 'utf8');
  const required = [
    'Minima Native Smoke',
    'tests/fixtures/native-smoke/minima-smoke.epub',
    FIXTURE_SHA256,
    'io.github.paolosantucci.minima',
    'minima.sqlite3',
    'books',
    'reading_states',
    'SHA-256',
    'import',
    'open',
    'navigate',
    'terminate',
    'reopen',
    'picker',
    'disposable',
    'read-only',
    'mode=ro',
    'run-as',
    'simctl',
    '.var/app',
    'pass',
    'fail',
    'blocked',
    'not-run',
    'pending',
    'MC-03',
    'G1',
    'G7',
    'browser',
    'mock',
  ];
  for (const token of required) assert.ok(doc.includes(token), `docs/native-smoke.md contains ${token}`);
  assert.match(doc, /Android[\s\S]*iOS[\s\S]*Flatpak/);
  assert.match(doc, /store[d]? (?:first|before|as the first)/i, 'mimetype storage noted');
  assert.match(doc, /not\s+(?:a\s+)?smoke|is not\s+smoke/i, 'local startup/table creation is not smoke');
  assert.match(doc, /UI never displays the exact CFI/i, 'CFI is read from a snapshot, not the UI');
  assert.match(doc, /SNAPSHOT_A[\s\S]*SNAPSHOT_B/, 'two snapshots are captured in order');
  assert.match(doc, /CFI_A[\s\S]*CFI_B/, 'snapshot CFIs are compared');
  assert.match(doc, /shasum -a 256/, 'macOS SHA-256 fallback documented');
  assert.match(doc, /-wal[\s\S]*-shm/, 'WAL siblings are copied with the database');
  assert.match(doc, /"[^"]*\$SERIAL[^"]*"/, 'Android serial is quoted');
  assert.match(doc, /"\$UDID"/, 'iOS UDID is quoted');
  assert.match(doc, /"\$DEST\//, 'snapshot destination is quoted');
  assert.doesNotMatch(doc, /<path-from-find>/, 'no unresolved find placeholders remain');
});
