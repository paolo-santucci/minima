// SPDX-License-Identifier: MPL-2.0
import assert from 'node:assert/strict';
import test from 'node:test';
import { validateMeasurement } from './measurement-record.mjs';

const wellFormed = () => ({
  schema: 'minima-measurement-v1',
  environment: 'linux-chromium-playwright',
  proposed: true,
  device: false,
  fixture: { sha256: 'a'.repeat(64), bytes: 1024 },
  importMs: 12.5,
  openMs: 30,
  reflowMs: 8,
  pageTurnMs: { samples: 20, p50: 4, p95: 9 },
  peakMemoryBytes: 1048576,
  measuredAt: '2026-12-15T10:00:00.000Z',
});

const rejects = (mutate) => {
  const record = wellFormed();
  mutate(record);
  assert.equal(validateMeasurement(record).valid, false);
};

test('accepts a well-formed record', () => {
  assert.deepEqual(validateMeasurement(wellFormed()), { valid: true, errors: [] });
});

test('accepts the webkit environment and null peak memory', () => {
  const record = wellFormed();
  record.environment = 'linux-webkit-playwright';
  record.peakMemoryBytes = null;
  assert.equal(validateMeasurement(record).valid, true);
});

test('rejects device:true and proposed:false', () => {
  rejects((r) => { r.device = true; });
  rejects((r) => { r.proposed = false; });
});

for (const environment of ['installed-android', 'device-pixel', 'release-linux', 'linux-playwright', 42]) {
  test(`rejects environment ${String(environment)}`, () => {
    rejects((r) => { r.environment = environment; });
  });
}

test('rejects non-finite numbers', () => {
  rejects((r) => { r.importMs = NaN; });
  rejects((r) => { r.openMs = Infinity; });
  rejects((r) => { r.pageTurnMs.p95 = -Infinity; });
  rejects((r) => { r.peakMemoryBytes = NaN; });
});

test('rejects missing fields', () => {
  for (const key of Object.keys(wellFormed())) {
    rejects((r) => { delete r[key]; });
  }
  rejects((r) => { delete r.fixture.bytes; });
  rejects((r) => { delete r.pageTurnMs.samples; });
});

test('rejects unknown schema, bad fixture hash and bad timestamp', () => {
  rejects((r) => { r.schema = 'v2'; });
  rejects((r) => { r.fixture.sha256 = 'xyz'; });
  rejects((r) => { r.measuredAt = 'yesterday'; });
});

test('rejects non-object input', () => {
  for (const input of [null, undefined, 'x', 3, []]) {
    assert.equal(validateMeasurement(input).valid, false);
  }
});
