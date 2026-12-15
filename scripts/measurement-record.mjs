// SPDX-License-Identifier: MPL-2.0
/**
 * Validator for the `minima-measurement-v1` record (spec 5.1.9, FR-29).
 *
 * Records are proposals from desktop Playwright runs only. The environment
 * allowlist deliberately holds no installed, device or release label.
 */

const SCHEMA = 'minima-measurement-v1';
const ENVIRONMENTS = new Set(['linux-chromium-playwright', 'linux-webkit-playwright']);
const SHA256_HEX = /^[0-9a-f]{64}$/;
const ISO_8601 = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?(Z|[+-]\d{2}:\d{2})$/;
const TOP_LEVEL_NUMBERS = ['importMs', 'openMs', 'reflowMs'];
const PAGE_TURN_NUMBERS = ['samples', 'p50', 'p95'];

const isObject = (value) => typeof value === 'object' && value !== null && !Array.isArray(value);
const isFiniteNumber = (value) => typeof value === 'number' && Number.isFinite(value);

function checkFixture(fixture, errors) {
  if (!isObject(fixture)) {
    errors.push('fixture must be an object');
    return;
  }
  if (typeof fixture.sha256 !== 'string' || !SHA256_HEX.test(fixture.sha256)) {
    errors.push('fixture.sha256 must be 64 lowercase hex characters');
  }
  if (!isFiniteNumber(fixture.bytes)) errors.push('fixture.bytes must be a finite number');
}

function checkPageTurn(pageTurn, errors) {
  if (!isObject(pageTurn)) {
    errors.push('pageTurnMs must be an object');
    return;
  }
  for (const key of PAGE_TURN_NUMBERS) {
    if (!isFiniteNumber(pageTurn[key])) errors.push(`pageTurnMs.${key} must be a finite number`);
  }
}

/**
 * Validates an untrusted measurement record.
 *
 * @param {unknown} record
 * @returns {{ valid: boolean, errors: string[] }} never throws; `errors` lists every violation.
 */
export function validateMeasurement(record) {
  if (!isObject(record)) return { valid: false, errors: ['record must be an object'] };

  const errors = [];
  if (record.schema !== SCHEMA) errors.push(`schema must be ${SCHEMA}`);
  if (typeof record.environment !== 'string' || !ENVIRONMENTS.has(record.environment)) {
    errors.push('environment is not an allowed desktop Playwright environment');
  }
  if (record.proposed !== true) errors.push('proposed must be true');
  if (record.device !== false) errors.push('device must be false');
  checkFixture(record.fixture, errors);
  for (const key of TOP_LEVEL_NUMBERS) {
    if (!isFiniteNumber(record[key])) errors.push(`${key} must be a finite number`);
  }
  checkPageTurn(record.pageTurnMs, errors);
  // null means the engine exposes no memory API (WebKit); undefined is a missing field.
  if (record.peakMemoryBytes !== null && !isFiniteNumber(record.peakMemoryBytes)) {
    errors.push('peakMemoryBytes must be a finite number or null');
  }
  if (typeof record.measuredAt !== 'string' || !ISO_8601.test(record.measuredAt)
      || Number.isNaN(Date.parse(record.measuredAt))) {
    errors.push('measuredAt must be an ISO-8601 timestamp');
  }
  return { valid: errors.length === 0, errors };
}
