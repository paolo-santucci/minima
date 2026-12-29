/* SPDX-License-Identifier: MPL-2.0 */
/**
 * Deterministic evidence-register validator for the M1 locked-baseline spec.
 *
 * Contract (docs/specs/archive/sp-20261212-locked-baseline-native-bring-up-spec.md §5.1):
 *   node scripts/check-evidence.mjs [register-path]
 *   stdout: { valid, counts, errors }
 *   exit 0 = valid content, 1 = invalid content, 2 = invocation/read/JSON failure.
 *
 * The required inventory is owned by this file, never by the register. The
 * validator only reads the register and repository-relative references; it never
 * writes files, fetches the network or executes registered strings.
 */
import { readFileSync, realpathSync, statSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

/** Fixed obligation inventory from spec §5.1. Do not derive these from the register. */
export const INVENTORY = Object.freeze({
  families: Object.freeze([
    'PRD', 'UX', 'PLAT', 'LIB', 'READ', 'TIME', 'ANN', 'OBS', 'SYN',
    'DBX', 'DAV', 'DAT', 'ARC', 'IOS', 'AND', 'SEC', 'NFR', 'ERR'
  ]),
  linux: Object.freeze(['LINUX-14.3']),
  acceptance: Object.freeze(
    Array.from({ length: 16 }, (_, index) => `AC-${String(index + 1).padStart(2, '0')}`)
  ),
  gates: Object.freeze(Array.from({ length: 7 }, (_, index) => `G${index + 1}`)),
  exclusions: Object.freeze(['DRM', 'UX-016', 'LIB-007', 'ANN-006', 'OBS-009', 'DAT-005', 'TIME-004', 'SYN-028'])
});

const KIND_BY_ID = new Map([
  ...INVENTORY.families.map((id) => [id, 'family']),
  ...INVENTORY.linux.map((id) => [id, 'linux']),
  ...INVENTORY.acceptance.map((id) => [id, 'acceptance']),
  ...INVENTORY.gates.map((id) => [id, 'gate']),
  ...INVENTORY.exclusions.map((id) => [id, 'exclusion'])
]);

const ALL_IDS = Object.freeze([...KIND_BY_ID.keys()]);

const TIERS = ['landed-component', 'product-wiring', 'verified-release'];
const ENVIRONMENTS = [
  'source-review', 'browser-simulation', 'linux-library',
  'local-native-startup', 'installed-native-smoke', 'release'
];
const DISPOSITIONS = ['pass', 'fail', 'blocked', 'not-run', 'pending'];
const TARGETS = ['android', 'ios', 'flatpak'];
const PROVIDERS = ['n/a', 'dropbox', 'webdav'];
const NATIVE_STEPS = [
  'build', 'install', 'launch', 'import', 'open', 'navigate', 'reopen', 'sqlite'
];
// The application id was renamed on 2026-12-24, and on Linux again on
// 2026-12-29. Rows recorded under an old id are bound to historical commits and
// artifact digests and stay valid; new rows use the first id of their target.
const STORE_APP_IDS = ['io.github.paolosantucci.minima', 'com.paolosantucci.minima'];
const APP_IDS = {
  android: STORE_APP_IDS,
  ios: STORE_APP_IDS,
  flatpak: ['io.github.paolo_santucci.minima', ...STORE_APP_IDS],
};
const HEX40 = /^[0-9a-f]{40}$/i;
const HEX64 = /^[0-9a-f]{64}$/i;
const SHA256_REF = /^sha256:[0-9a-f]{64}$/i;
const GITHUB_RUN_PATH = /^\/[^/]+\/[^/]+\/actions\/(?:runs\/[1-9][0-9]*(?:\/attempts\/[1-9][0-9]*)?(?:\/artifacts\/[1-9][0-9]*)?|artifacts\/[1-9][0-9]*)\/?$/;
const GITHUB_HOST = 'github.com';
const UNKNOWN_PREFIX = /^unknown\b/i;
const UNKNOWN_REASON = /^unknown:\s+\S/i;

function isObject(value) {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isNonEmptyString(value) {
  return typeof value === 'string' && value.trim() !== '';
}

function failureCounts(evidenceCount = 0) {
  return {
    families: INVENTORY.families.length,
    linux: INVENTORY.linux.length,
    acceptance: INVENTORY.acceptance.length,
    gates: INVENTORY.gates.length,
    exclusions: INVENTORY.exclusions.length,
    evidence: evidenceCount
  };
}

function makeError(code, id, message) {
  return { code, id: id ?? null, message };
}

function repoRealRoot() {
  return realpathSync(REPO_ROOT);
}

function isInsideRepo(candidate) {
  const root = repoRealRoot();
  return candidate === root || candidate.startsWith(root + path.sep);
}

/**
 * Validate a repository-relative path or immutable HTTPS artifact URL. Local
 * references must resolve to a regular file inside the repository and must not
 * escape it through `..`, an absolute path or a symlink. Remote references are
 * shape-checked but never fetched; authenticity is deliberately not inferred.
 * An HTTPS reference must carry a stable identity: an exact numeric GitHub
 * Actions run/artifact ID, a 40-hex commit/blob segment, or a 64-hex content
 * digest (including `sha256:<digest>`). Malformed URLs, credentials, blank
 * hosts, root/branch/release pages and `latest` segments (encoded too) fail.
 */
function decodePathSegment(segment) {
  let value = segment;
  for (let round = 0; round < 3; round += 1) {
    if (!/%[0-9a-f]{2}/i.test(value)) {
      break;
    }
    let next;
    try {
      next = decodeURIComponent(value);
    } catch {
      break;
    }
    if (next === value) {
      break;
    }
    value = next;
  }
  return value;
}

function isStableIdentitySegment(segment) {
  return HEX40.test(segment) || HEX64.test(segment) || SHA256_REF.test(segment);
}

function validateHttpsReference(value, id, field, errors) {
  const authority = value.slice(value.indexOf('://') + 3).split(/[/?#]/, 1)[0];
  if (!authority) {
    errors.push(makeError('INVALID_REFERENCE', id, `${field} must have a non-empty HTTPS host`));
    return;
  }
  let url;
  try {
    url = new URL(value);
  } catch {
    errors.push(makeError('INVALID_REFERENCE', id, `${field} must be an absolute HTTPS URL`));
    return;
  }
  if (url.protocol !== 'https:' || !url.hostname) {
    errors.push(makeError('INVALID_REFERENCE', id, `${field} must have a non-empty HTTPS host`));
    return;
  }
  if (url.username || url.password) {
    errors.push(makeError('INVALID_REFERENCE', id, `${field} must not embed credentials`));
    return;
  }
  const segments = [];
  for (const raw of url.pathname.split('/')) {
    segments.push(decodePathSegment(raw));
  }
  const mutableViews = segments.flatMap((segment) => segment.toLowerCase().split('/'));
  if (mutableViews.includes('latest')) {
    errors.push(makeError('INVALID_REFERENCE', id, `${field} must not be a mutable "latest" URL`));
    return;
  }
  const stableGitHubIdentity = url.hostname.toLowerCase() === GITHUB_HOST
    && GITHUB_RUN_PATH.test(url.pathname);
  const stableContentIdentity = segments.some(isStableIdentitySegment);
  if (!stableGitHubIdentity && !stableContentIdentity) {
    errors.push(makeError(
      'INVALID_REFERENCE',
      id,
      `${field} must identify an immutable run, commit, digest or artifact`
    ));
  }
}

function validateLocalReference(value, id, field, errors, { source, missingCode }) {
  const withoutFragment = value.split('#')[0];
  const candidate = source ? withoutFragment.trim().split(/\s+/)[0] : withoutFragment.trim();
  if (!candidate || path.isAbsolute(candidate) || /^[A-Za-z]:[\\/]/.test(candidate)
    || candidate.split(/[\\/]+/).includes('..')) {
    errors.push(makeError('INVALID_REFERENCE', id, `${field} escapes the repository`));
    return;
  }
  const resolved = path.resolve(REPO_ROOT, candidate);
  if (!resolved.startsWith(REPO_ROOT + path.sep) && resolved !== REPO_ROOT) {
    errors.push(makeError('INVALID_REFERENCE', id, `${field} escapes the repository`));
    return;
  }
  let stats;
  try {
    stats = statSync(resolved);
  } catch {
    errors.push(makeError(missingCode, id, `${field} does not resolve to a repository file`));
    return;
  }
  if (!stats.isFile()) {
    errors.push(makeError('INVALID_REFERENCE', id, `${field} must resolve to a regular file`));
    return;
  }
  let real;
  try {
    real = realpathSync(resolved);
  } catch {
    errors.push(makeError('INVALID_REFERENCE', id, `${field} could not be resolved inside the repository`));
    return;
  }
  if (!isInsideRepo(real)) {
    errors.push(makeError('INVALID_REFERENCE', id, `${field} resolves outside the repository`));
  }
}

function validateReference(value, id, field, errors, { source = false, missingCode = 'DANGLING_ARTIFACT' } = {}) {
  if (!isNonEmptyString(value)) {
    errors.push(makeError('MISSING_FIELD', id, `${field} must be a non-empty string`));
    return;
  }
  if (/^https:\/\//i.test(value)) {
    validateHttpsReference(value, id, field, errors);
    return;
  }
  if (/^[a-z][a-z0-9+.-]*:/i.test(value)) {
    errors.push(makeError('INVALID_REFERENCE', id, `${field} must be repository-relative or immutable HTTPS`));
    return;
  }
  validateLocalReference(value, id, field, errors, { source, missingCode });
}

function validateSha256(value, id, field, errors) {
  if (typeof value !== 'string' || !HEX64.test(value)) {
    errors.push(makeError('INVALID_SHA256', id, `${field} must be a 64-hex SHA-256`));
  }
}

function validateArtifact(artifact, id, field, errors, { requireDigest = false } = {}) {
  if (!isObject(artifact)) {
    errors.push(makeError('MISSING_FIELD', id, `${field} must be an artifact object`));
    return;
  }
  validateReference(artifact.ref, id, `${field}.ref`, errors);
  if (artifact.sha256 === undefined) {
    errors.push(makeError('MISSING_FIELD', id, `${field}.sha256 must be present (string or null)`));
  } else if (artifact.sha256 === null) {
    if (requireDigest) {
      errors.push(makeError('INVALID_SHA256', id, `${field}.sha256 is required for a built artifact`));
    }
  } else {
    validateSha256(artifact.sha256, id, `${field}.sha256`, errors);
  }
}

function requireEnum(value, allowed, id, field, errors) {
  if (value === undefined || value === null || value === '') {
    errors.push(makeError('MISSING_FIELD', id, `${field} is required`));
    return false;
  }
  if (!allowed.includes(value)) {
    errors.push(makeError('INVALID_ENUM', id, `${field} must be one of ${allowed.join(', ')}`));
    return false;
  }
  return true;
}

function validateRuntime(runtime, id, errors, requireActual) {
  if (!isObject(runtime)) {
    errors.push(makeError('MISSING_FIELD', id, 'runtime is required'));
    return;
  }
  for (const key of ['os', 'version', 'arch', 'deviceClass', 'webview']) {
    const value = runtime[key];
    if (!isNonEmptyString(value)) {
      errors.push(makeError('MISSING_FIELD', id, `runtime.${key} is required`));
      continue;
    }
    if (UNKNOWN_PREFIX.test(value.trim())) {
      if (!UNKNOWN_REASON.test(value.trim())) {
        errors.push(makeError('INVALID_RUNTIME', id, `runtime.${key} must be "unknown: <reason>"`));
      } else if (requireActual) {
        errors.push(makeError('INVALID_PASS', id, `runtime.${key} must be observed, not unknown`));
      }
    }
  }
}

function arrayOfStrings(value) {
  return Array.isArray(value) && value.every((item) => typeof item === 'string' && item.trim() !== '');
}

function validateBlocker(blocker, id, errors) {
  if (!isObject(blocker)) {
    errors.push(makeError('INVALID_BLOCKER', id, 'blocker is required for a blocked record'));
    return;
  }
  if (!arrayOfStrings(blocker.missingTools) || blocker.missingTools.length === 0) {
    errors.push(makeError('INVALID_BLOCKER', id, 'blocker.missingTools must name at least one tool'));
  }
  if (!isNonEmptyString(blocker.prerequisite)) {
    errors.push(makeError('INVALID_BLOCKER', id, 'blocker.prerequisite is required'));
  }
  if (!arrayOfStrings(blocker.affectedIds) || blocker.affectedIds.length === 0) {
    errors.push(makeError('INVALID_BLOCKER', id, 'blocker.affectedIds must name at least one ID'));
  }
}

function allNativeStepsPass(native) {
  return Boolean(native && isObject(native.steps)
    && NATIVE_STEPS.every((step) => native.steps[step] === 'pass'));
}

function validateNative(native, id, errors) {
  if (!isObject(native)) {
    errors.push(makeError('MISSING_FIELD', id, 'native must be an object'));
    return;
  }
  if (!requireEnum(native.target, TARGETS, id, 'native.target', errors)) {
    // keep validating the remaining fields for actionable diagnostics
  }
  const [appId, ...legacyAppIds] = APP_IDS[native.target] ?? STORE_APP_IDS;
  if (native.appId !== appId && !legacyAppIds.includes(native.appId)) {
    errors.push(makeError('INVALID_NATIVE', id, `native.appId must be ${appId} (or the legacy ${legacyAppIds.join(' or ')} on rows recorded before the rename)`));
  }
  if (native.package !== null) {
    validateArtifact(native.package, id, 'native.package', errors, { requireDigest: true });
  }
  validateSha256(native.fixtureSha256, id, 'native.fixtureSha256', errors);
  if (!isObject(native.steps)) {
    errors.push(makeError('MISSING_FIELD', id, 'native.steps is required'));
    return;
  }
  for (const step of NATIVE_STEPS) {
    requireEnum(native.steps[step], DISPOSITIONS, id, `native.steps.${step}`, errors);
  }
  for (const key of Object.keys(native.steps)) {
    if (!NATIVE_STEPS.includes(key)) {
      errors.push(makeError('INVALID_NATIVE', id, 'native.steps contains an undeclared step'));
    }
  }
  const packageHasDigest = isObject(native.package) && typeof native.package.sha256 === 'string';
  if (native.steps.build === 'pass' && !packageHasDigest) {
    errors.push(makeError('INVALID_NATIVE', id, 'native.package with sha256 is required when build passes'));
  }
}

function validateObligation(item, id, evidenceById, errors) {
  const expectedKind = KIND_BY_ID.get(id);
  if (!requireEnum(item.kind, ['family', 'linux', 'acceptance', 'gate', 'exclusion'], id, 'kind', errors)) {
    // continue
  } else if (item.kind !== expectedKind) {
    errors.push(makeError('INVALID_OBLIGATION_KIND', id, `kind must be ${expectedKind}`));
  }
  validateReference(item.source, id, 'source', errors, { source: true, missingCode: 'INVALID_REFERENCE' });
  requireEnum(item.scope, ['in-scope', 'out-of-scope'], id, 'scope', errors);
  requireEnum(item.state, ['open', 'closed', 'excluded'], id, 'state', errors);
  if (!Array.isArray(item.supporting) || !item.supporting.every((ref) => typeof ref === 'string')) {
    errors.push(makeError('MISSING_FIELD', id, 'supporting must be an array of evidence IDs'));
  }
  if (!Array.isArray(item.closing) || !item.closing.every((ref) => typeof ref === 'string')) {
    errors.push(makeError('MISSING_FIELD', id, 'closing must be an array of evidence IDs'));
  }

  const supporting = Array.isArray(item.supporting) ? item.supporting : [];
  const closing = Array.isArray(item.closing) ? item.closing : [];
  for (const ref of supporting) {
    if (!evidenceById.has(ref)) {
      errors.push(makeError('DANGLING_REFERENCE', id, 'supporting reference is not a known evidence ID'));
    }
  }
  for (const ref of closing) {
    if (!evidenceById.has(ref)) {
      errors.push(makeError('DANGLING_REFERENCE', id, 'closing reference is not a known evidence ID'));
    }
  }

  if (expectedKind === 'exclusion') {
    if (item.scope !== 'out-of-scope' || item.state !== 'excluded') {
      errors.push(makeError('INVALID_EXCLUSION', id, 'exclusion must be out-of-scope and excluded'));
    }
    if (closing.length > 0) {
      errors.push(makeError('INVALID_EXCLUSION', id, 'exclusion must not carry closing evidence'));
    }
    return;
  }

  if (item.scope === 'out-of-scope') {
    errors.push(makeError('INVALID_SCOPE', id, 'only exclusion obligations may be out-of-scope'));
  }
  if (item.state === 'excluded') {
    errors.push(makeError('INVALID_EXCLUSION', id, 'only exclusion obligations may be excluded'));
  }

  if (expectedKind === 'gate') {
    if (item.state !== 'open' || closing.length > 0) {
      errors.push(makeError('FORBIDDEN_CLOSURE', id, 'M1 release gates must stay open with no closing evidence'));
    }
    return;
  }

  if (closing.length > 0) {
    if (item.state !== 'closed') {
      errors.push(makeError('INVALID_CLOSURE', id, 'closing evidence requires state closed'));
    }
    for (const ref of closing) {
      const evidence = evidenceById.get(ref);
      if (evidence && (evidence.disposition !== 'pass' || evidence.tier !== 'verified-release')) {
        errors.push(makeError('INVALID_CLOSURE', id, 'closing evidence is not a verified-release pass'));
      }
    }
  } else if (item.state === 'closed') {
    errors.push(makeError('INVALID_CLOSURE', id, 'state closed requires closing evidence'));
  }
}

function validateEvidence(record, id, errors) {
  validateArtifact(record.artifact, id, 'artifact', errors);
  if (typeof record.commit !== 'string' || !HEX40.test(record.commit)) {
    errors.push(makeError('INVALID_COMMIT', id, 'commit must be a full 40-hex tested SHA'));
  }
  requireEnum(record.tier, TIERS, id, 'tier', errors);
  requireEnum(record.environment, ENVIRONMENTS, id, 'environment', errors);
  requireEnum(record.disposition, DISPOSITIONS, id, 'disposition', errors);
  requireEnum(record.provider, PROVIDERS, id, 'provider', errors);

  const installedPass = record.disposition === 'pass' && record.environment === 'installed-native-smoke';
  validateRuntime(record.runtime, id, errors, installedPass);

  if (!Object.hasOwn(record, 'reachedPath')) {
    errors.push(makeError('MISSING_FIELD', id, 'reachedPath must be present (string or null)'));
  } else {
    if (record.reachedPath !== null && typeof record.reachedPath !== 'string') {
      errors.push(makeError('MISSING_FIELD', id, 'reachedPath must be a string or null'));
    }
    if (record.tier === 'product-wiring' && !isNonEmptyString(record.reachedPath)) {
      errors.push(makeError('MISSING_FIELD', id, 'reachedPath is required for product-wiring evidence'));
    }
  }

  if (record.tier === 'verified-release') {
    if (record.environment !== 'release') {
      errors.push(makeError('INVALID_TIER', id, 'verified-release requires environment release'));
    }
    if (record.disposition !== 'pass') {
      errors.push(makeError('INVALID_TIER', id, 'verified-release requires a passing disposition'));
    }
  } else if (record.environment === 'release') {
    errors.push(makeError('INVALID_TIER', id, 'environment release requires tier verified-release'));
  }

  const hasBlocker = Object.hasOwn(record, 'blocker');
  if (!hasBlocker) {
    errors.push(makeError('MISSING_FIELD', id, 'blocker must be present (object or null)'));
  } else if (record.blocker !== null) {
    validateBlocker(record.blocker, id, errors);
  }

  const hasNative = Object.hasOwn(record, 'native');
  if (!hasNative) {
    errors.push(makeError('MISSING_FIELD', id, 'native must be present (object or null)'));
  } else if (record.native !== null) {
    validateNative(record.native, id, errors);
  } else if (record.environment === 'installed-native-smoke') {
    errors.push(makeError('MISSING_FIELD', id, 'native is required for installed-native-smoke'));
  }

  if (record.disposition === 'blocked') {
    if (!hasBlocker || record.blocker === null) {
      errors.push(makeError('INVALID_BLOCKER', id, 'blocked evidence requires a blocker'));
    }
    if (allNativeStepsPass(record.native)) {
      errors.push(makeError('INVALID_BLOCKER', id, 'blocked evidence must not report every native step as pass'));
    }
  }

  if (installedPass) {
    if (record.tier !== 'product-wiring') {
      errors.push(makeError('INVALID_TIER', id, 'installed pass requires product-wiring tier'));
    }
    if (record.blocker !== null) {
      errors.push(makeError('INVALID_PASS', id, 'installed pass requires blocker null'));
    }
    if (!isObject(record.native) || !isObject(record.native.package)
      || typeof record.native.package.sha256 !== 'string') {
      errors.push(makeError('INVALID_PASS', id, 'installed pass requires a package digest'));
    } else if (!allNativeStepsPass(record.native)) {
      errors.push(makeError('INVALID_PASS', id, 'installed pass requires all eight native steps to pass'));
    }
  }
}

/**
 * Validate a parsed register object.
 * @param {unknown} register Parsed JSON register.
 * @returns {{valid: boolean, counts: object, errors: Array<{code:string,id:string|null,message:string}>}}
 */
export function validateRegister(register) {
  const errors = [];
  const evidence = Array.isArray(register?.evidence) ? register.evidence : [];
  const counts = failureCounts(evidence.length);

  if (!isObject(register)) {
    errors.push(makeError('INVALID_REGISTER', null, 'register must be a JSON object'));
    return { valid: false, counts, errors };
  }
  if (register.schemaVersion !== 1) {
    errors.push(makeError('UNSUPPORTED_VERSION', null, 'schemaVersion must be 1'));
  }
  if (!Array.isArray(register.obligations)) {
    errors.push(makeError('MISSING_FIELD', null, 'obligations must be an array'));
  }
  if (!Array.isArray(register.evidence)) {
    errors.push(makeError('MISSING_FIELD', null, 'evidence must be an array'));
  }

  const obligations = Array.isArray(register.obligations) ? register.obligations : [];
  const obligationById = new Map();
  for (const [index, item] of obligations.entries()) {
    if (!isObject(item) || !isNonEmptyString(item.id)) {
      errors.push(makeError('MISSING_FIELD', null, `obligations[${index}].id is required`));
      continue;
    }
    if (obligationById.has(item.id)) {
      errors.push(makeError('DUPLICATE_OBLIGATION', item.id, 'obligation ID appears more than once'));
      continue;
    }
    obligationById.set(item.id, item);
  }

  const evidenceById = new Map();
  for (const [index, item] of evidence.entries()) {
    if (!isObject(item) || !isNonEmptyString(item.id)) {
      errors.push(makeError('MISSING_FIELD', null, `evidence[${index}].id is required`));
      continue;
    }
    if (evidenceById.has(item.id)) {
      errors.push(makeError('DUPLICATE_EVIDENCE', item.id, 'evidence ID appears more than once'));
      continue;
    }
    evidenceById.set(item.id, item);
  }

  for (const id of ALL_IDS) {
    if (!obligationById.has(id)) {
      errors.push(makeError('MISSING_OBLIGATION', id, 'required inventory obligation is absent'));
    }
  }
  for (const id of obligationById.keys()) {
    if (!KIND_BY_ID.has(id)) {
      errors.push(makeError('UNKNOWN_OBLIGATION', id, 'obligation is not part of the fixed inventory'));
    }
  }

  for (const [id, item] of obligationById) {
    if (KIND_BY_ID.has(id)) {
      validateObligation(item, id, evidenceById, errors);
    }
  }
  for (const [id, record] of evidenceById) {
    validateEvidence(record, id, errors);
  }

  return { valid: errors.length === 0, counts, errors };
}

function invocationFailure(code, message) {
  return { valid: false, counts: failureCounts(0), errors: [makeError(code, null, message)] };
}

/**
 * Run the CLI contract.
 * @param {string[]} argv Arguments after the script name.
 * @returns {{exitCode: number, result: object}}
 */
export function runCli(argv) {
  if (argv.length > 1 || (argv.length === 1 && argv[0].startsWith('-'))) {
    return { exitCode: 2, result: invocationFailure('BAD_ARGUMENT', 'expected zero or one register path') };
  }
  const registerPath = argv.length === 1
    ? path.resolve(process.cwd(), argv[0])
    : path.join(REPO_ROOT, 'docs/evidence/register.json');

  let text;
  try {
    text = readFileSync(registerPath, 'utf8');
  } catch {
    return { exitCode: 2, result: invocationFailure('READ_ERROR', 'register file could not be read') };
  }

  let data;
  try {
    data = JSON.parse(text);
  } catch {
    return { exitCode: 2, result: invocationFailure('JSON_PARSE', 'register is not valid JSON') };
  }

  const result = validateRegister(data);
  return { exitCode: result.valid ? 0 : 1, result };
}

const invokedDirectly = process.argv[1]
  && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));

if (invokedDirectly) {
  try {
    const { exitCode, result } = runCli(process.argv.slice(2));
    process.stdout.write(`${JSON.stringify(result)}\n`);
    process.exitCode = exitCode;
  } catch {
    process.stdout.write(`${JSON.stringify(invocationFailure('INTERNAL_ERROR', 'unexpected validator failure'))}\n`);
    process.exitCode = 2;
  }
}
