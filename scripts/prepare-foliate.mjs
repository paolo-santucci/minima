/* SPDX-License-Identifier: MPL-2.0 */
import { createHash, randomUUID } from 'node:crypto';
import {
  closeSync,
  constants,
  existsSync,
  fstatSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readSync,
  renameSync,
  rmSync,
  statSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { basename, dirname, join, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { gunzipSync } from 'node:zlib';

/** Pinned upstream revision prepared into `vendor/foliate-js`. */
export const FOLIATE_REVISION = '78914aef4466eb960965702401634c2cb348e9b1';

/**
 * SHA-256 of the codeload commit archive for {@link FOLIATE_REVISION},
 * independently reconfirmed from the supplied archive before adoption.
 */
export const FOLIATE_SHA256 = '4878cd5f04073af5046ea543da73a963a7f9e1a4b30ddc63ac86cea5adf02f38';

const ROOT_PREFIX = 'foliate-js-';
const LOCK_FILE = '.foliate-prepare.lock';
const STAGING_PREFIX = '.foliate-staging-';
const BACKUP_PREFIX = '.foliate-backup-';
/** Upper bound on the supplied compressed archive; the pinned archive is ~3.8 MB. */
export const FOLIATE_MAX_SOURCE_BYTES = 16 * 1024 * 1024;
const MAX_EXTRACTED_BYTES = 256 * 1024 * 1024;

/**
 * O_NOFOLLOW closes the lstat/open symlink race; O_NONBLOCK keeps a path
 * replaced by a FIFO or device from hanging the open before fstat can reject
 * it. Platforms without either flag still validate with lstat/fstat first.
 */
const SOURCE_OPEN_FLAGS =
  constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0);

const REQUIRED_FILES = ['LICENSE', 'epub.js', 'epubcfi.js', 'view.js'];

const ZIP_SUBSTITUTION = "export * from '@zip.js/zip.js';\n";
const FFLATE_SUBSTITUTION = "export * from 'fflate';\n";
const PDF_STUB =
  "export async function makePDF() { throw new Error('PDF is outside the Minima EPUB PoC'); }\n";

const DEFAULT_VENDOR_DIR = fileURLToPath(new URL('../vendor/', import.meta.url));

/** A categorized preparation failure. `code` is stable for tests and callers. */
export class FoliatePreparationError extends Error {
  constructor(code, message) {
    super(message);
    this.name = 'FoliatePreparationError';
    this.code = code;
  }
}

function failure(code, message) {
  return new FoliatePreparationError(code, message);
}

/**
 * Prepare `vendor/foliate-js` from an explicitly supplied, checksum-verified
 * tar.gz archive.
 *
 * The archive is hashed and validated before extraction; no network access and
 * no reliance on a previous `.minima-revision` stamp is possible. Staging is
 * complete before publication. Failures before publication leave the previous
 * target in place; the two-rename publication and recovery gaps are documented
 * on {@link publish}.
 *
 * @param {{
 *   source?: string,
 *   vendorDir?: string,
 *   revision?: string,
 *   expectedSha256?: string,
 * }} [options]
 * @returns {string} Absolute path of the published target.
 * @throws {FoliatePreparationError} Categorized failure.
 */
export function prepareFoliate({
  source,
  vendorDir = DEFAULT_VENDOR_DIR,
  revision = FOLIATE_REVISION,
  expectedSha256 = FOLIATE_SHA256,
} = {}) {
  const archiveBytes = readSource(source);
  assertChecksum(archiveBytes, expectedSha256);

  const rootName = `${ROOT_PREFIX}${revision}`;
  const { files, directories } = validateArchive(readTarEntries(archiveBytes), rootName);

  try {
    mkdirSync(vendorDir, { recursive: true });
  } catch {
    throw failure('FILESYSTEM', 'Could not create the Foliate vendor directory');
  }

  const lock = acquireLock(vendorDir);
  try {
    let staging;
    try {
      staging = mkdtempSync(join(vendorDir, STAGING_PREFIX));
    } catch {
      throw failure('FILESYSTEM', 'Could not create the Foliate staging directory');
    }
    try {
      extractArchive(staging, files, directories);
      verifyStagedEntries(staging);
      applySubstitutions(staging, revision);

      const target = join(vendorDir, 'foliate-js');
      const publication = publish(staging, target, vendorDir);
      if (publication.retainedBackup !== null) {
        process.stderr.write(
          `prepare-foliate: WARNING: publication succeeded but the previous target ` +
            `was retained as ${basename(publication.retainedBackup)}; remove it after ` +
            `confirming the prepared target\n`,
        );
      }
      return target;
    } finally {
      removeStaging(staging);
    }
  } finally {
    releaseLock(lock);
  }
}

function readSource(source) {
  if (typeof source !== 'string' || source.trim() === '') {
    throw failure('MISSING_SOURCE', 'MINIMA_FOLIATE_SOURCE must point to a local tar.gz archive');
  }

  let descriptor;
  try {
    if (!lstatSync(source).isFile()) {
      throw failure('MISSING_SOURCE', 'MINIMA_FOLIATE_SOURCE must name a regular local archive');
    }
    descriptor = openSync(source, SOURCE_OPEN_FLAGS);
    const info = fstatSync(descriptor);
    if (!info.isFile()) {
      throw failure('MISSING_SOURCE', 'MINIMA_FOLIATE_SOURCE must name a regular local archive');
    }
    if (info.size === 0) {
      throw failure('MISSING_SOURCE', 'MINIMA_FOLIATE_SOURCE names an empty archive');
    }
    if (info.size > FOLIATE_MAX_SOURCE_BYTES) {
      throw failure('SOURCE_TOO_LARGE', 'MINIMA_FOLIATE_SOURCE exceeds the supported archive size');
    }
    return readBounded(descriptor, info.size);
  } catch (error) {
    if (error instanceof FoliatePreparationError) throw error;
    throw failure('MISSING_SOURCE', 'MINIMA_FOLIATE_SOURCE does not name a readable regular archive');
  } finally {
    if (descriptor !== undefined) {
      try {
        closeSync(descriptor);
      } catch {
        // The source was only read; close failure does not change the outcome.
      }
    }
  }
}

/**
 * Read exactly `size` bytes plus a one-byte growth probe. The stat size is a
 * hard allocation bound, so a growing or special file cannot force an
 * unbounded read.
 */
function readBounded(descriptor, size) {
  const bytes = Buffer.allocUnsafe(size);
  let offset = 0;
  while (offset < bytes.length) {
    const read = readSync(descriptor, bytes, offset, bytes.length - offset, offset);
    if (read === 0) {
      throw failure('MISSING_SOURCE', 'MINIMA_FOLIATE_SOURCE changed while being read');
    }
    offset += read;
  }
  const overflow = Buffer.allocUnsafe(1);
  if (readSync(descriptor, overflow, 0, 1, bytes.length) > 0) {
    throw failure('SOURCE_TOO_LARGE', 'MINIMA_FOLIATE_SOURCE exceeds the supported archive size');
  }
  return bytes;
}

function assertChecksum(archiveBytes, expectedSha256) {
  if (!/^[0-9a-f]{64}$/.test(expectedSha256)) {
    throw failure('CHECKSUM_MISMATCH', 'The expected Foliate archive digest is malformed');
  }
  const digest = createHash('sha256').update(archiveBytes).digest('hex');
  if (digest !== expectedSha256) {
    throw failure('CHECKSUM_MISMATCH', 'The supplied Foliate archive does not match the pinned digest');
  }
}

/**
 * Parse a gzipped tar into header-derived entries. Regular files and
 * directories are accepted later; links and special entries are rejected.
 * GNU PAX metadata records are skipped because they carry no file content.
 */
function readTarEntries(archiveBytes) {
  let tar;
  try {
    tar = gunzipSync(archiveBytes, { maxOutputLength: MAX_EXTRACTED_BYTES });
  } catch {
    throw failure('INVALID_ARCHIVE', 'The supplied Foliate source is not a valid gzip archive');
  }

  const entries = [];
  let offset = 0;
  let terminated = false;
  try {
    while (offset + 512 <= tar.length) {
      const header = tar.subarray(offset, offset + 512);
      if (header.every((byte) => byte === 0)) {
        terminated = true;
        break;
      }
      verifyHeaderChecksum(header);
      const size = parseOctal(header, 124, 12);
      const dataStart = offset + 512;
      const dataEnd = dataStart + size;
      if (dataEnd > tar.length) throw failure('INVALID_ARCHIVE', 'Truncated Foliate archive entry');
      const type = header[156] === 0 ? '0' : String.fromCharCode(header[156]);
      offset = dataStart + Math.ceil(size / 512) * 512;
      // GNU tar emits global/extended PAX metadata records (the pinned GitHub
      // archive contains `pax_global_header`). They carry no extractable file;
      // ignoring them also keeps path selection on the validated header name.
      if (type === 'g' || type === 'x') continue;
      entries.push({
        name: readHeaderText(header, 0, 100),
        prefix: readHeaderText(header, 345, 155),
        type,
        data: tar.subarray(dataStart, dataEnd),
      });
    }
  } catch (error) {
    if (error instanceof FoliatePreparationError) throw error;
    throw failure('INVALID_ARCHIVE', 'The supplied Foliate archive has an invalid tar structure');
  }
  if (!terminated || entries.length === 0) {
    throw failure('INVALID_ARCHIVE', 'The supplied Foliate archive has no complete tar stream');
  }
  return entries;
}

function parseOctal(header, offset, length) {
  if ((header[offset] & 0x80) !== 0) {
    throw failure('INVALID_ARCHIVE', 'Base-256 tar fields are not supported');
  }
  const text = header
    .subarray(offset, offset + length)
    .toString('latin1')
    .replace(/\0.*$/, '')
    .trim();
  if (text === '') return 0;
  if (!/^[0-7]+$/.test(text)) {
    throw failure('INVALID_ARCHIVE', 'The supplied Foliate archive has an invalid tar field');
  }
  return Number.parseInt(text, 8);
}

function readHeaderText(header, offset, length) {
  const raw = header.subarray(offset, offset + length);
  const end = raw.indexOf(0);
  return raw.subarray(0, end === -1 ? length : end).toString('utf8');
}

function verifyHeaderChecksum(header) {
  const stored = parseOctal(header, 148, 8);
  let computed = 0;
  for (let index = 0; index < header.length; index += 1) {
    computed += index >= 148 && index < 156 ? 0x20 : header[index];
  }
  if (stored !== computed) {
    throw failure('INVALID_ARCHIVE', 'The supplied Foliate archive has an invalid tar header');
  }
}

function validateArchive(entries, rootName) {
  const rootPrefix = `${rootName}/`;
  const files = new Map();
  const directories = new Set();
  const seen = new Set();
  let underRoot = 0;

  for (const entry of entries) {
    if (entry.prefix !== '') {
      entry.name = `${entry.prefix}/${entry.name}`;
    }
    validateEntryName(entry.name);
    if (entry.type !== '0' && entry.type !== '5') {
      throw failure('UNSAFE_ARCHIVE', 'The Foliate archive contains a link or special entry');
    }
    if (entry.name === rootName) {
      if (entry.type !== '5') throw failure('UNSAFE_ARCHIVE', 'The Foliate archive root is not a directory');
      underRoot += 1;
      continue;
    }
    if (!entry.name.startsWith(rootPrefix)) continue;
    underRoot += 1;

    const relative = entry.name.slice(rootPrefix.length);
    if (relative === '') {
      if (entry.type !== '5') throw failure('UNSAFE_ARCHIVE', 'The Foliate archive root is not a directory');
      continue;
    }
    const segments = relative.split('/');
    if (entry.type === '5' && segments.at(-1) === '') segments.pop();
    if (segments.length === 0 || segments.some((segment) => segment === '' || segment === '.' || segment === '..')) {
      throw failure('UNSAFE_ARCHIVE', 'The Foliate archive contains an unsafe path');
    }
    const normalized = segments.join('/');
    if (seen.has(normalized)) {
      throw failure('UNSAFE_ARCHIVE', 'The Foliate archive contains a duplicate entry');
    }
    seen.add(normalized);
    if (entry.type === '5') directories.add(normalized);
    else files.set(normalized, entry.data);
  }

  if (underRoot === 0) {
    throw failure('REVISION_MISMATCH', `The Foliate archive does not contain ${rootName}/`);
  }
  if (underRoot !== entries.length) {
    throw failure('UNSAFE_ARCHIVE', 'The Foliate archive has more than one top-level entry');
  }
  for (const required of REQUIRED_FILES) {
    const data = files.get(required);
    if (!data || data.length === 0) {
      throw failure('MISSING_ENTRY', `The Foliate archive is missing ${required}`);
    }
  }
  return { files, directories };
}

function validateEntryName(name) {
  if (
    name === '' ||
    name.startsWith('/') ||
    name.startsWith('\\') ||
    name.includes('\\') ||
    name.includes('\0') ||
    /^[a-zA-Z]:\//.test(name)
  ) {
    throw failure('UNSAFE_ARCHIVE', 'The Foliate archive contains an absolute path');
  }
  const segments = name.split('/');
  for (let index = 0; index < segments.length; index += 1) {
    if (segments[index] === '' && index !== segments.length - 1) {
      throw failure('UNSAFE_ARCHIVE', 'The Foliate archive contains an unsafe path');
    }
    if (segments[index] === '.' || segments[index] === '..') {
      throw failure('UNSAFE_ARCHIVE', 'The Foliate archive contains a traversal path');
    }
  }
}

function extractArchive(staging, files, directories) {
  const base = resolve(staging);
  try {
    for (const directory of directories) {
      mkdirSync(resolveInside(base, directory), { recursive: true });
    }
    for (const [relative, data] of files) {
      const destination = resolveInside(base, relative);
      mkdirSync(dirname(destination), { recursive: true });
      writeFileSync(destination, data);
    }
  } catch (error) {
    if (error instanceof FoliatePreparationError) throw error;
    throw failure('FILESYSTEM', 'Could not extract the Foliate archive into staging');
  }
}

function resolveInside(base, relative) {
  const destination = resolve(base, relative);
  if (destination !== base && !destination.startsWith(`${base}${sep}`)) {
    throw failure('UNSAFE_ARCHIVE', 'The Foliate archive escapes the staging directory');
  }
  return destination;
}

function verifyStagedEntries(staging) {
  for (const required of REQUIRED_FILES) {
    const location = join(staging, required);
    try {
      if (!statSync(location).isFile() || statSync(location).size === 0) {
        throw failure('MISSING_ENTRY', `The Foliate archive is missing ${required}`);
      }
    } catch (error) {
      if (error instanceof FoliatePreparationError) throw error;
      throw failure('MISSING_ENTRY', `The Foliate archive is missing ${required}`);
    }
  }
}

function applySubstitutions(staging, revision) {
  try {
    mkdirSync(join(staging, 'vendor'), { recursive: true });
    writeFileSync(join(staging, 'vendor', 'zip.js'), ZIP_SUBSTITUTION);
    writeFileSync(join(staging, 'vendor', 'fflate.js'), FFLATE_SUBSTITUTION);
    writeFileSync(join(staging, 'pdf.js'), PDF_STUB);
    writeFileSync(join(staging, '.minima-revision'), revision);
  } catch {
    throw failure('FILESYSTEM', 'Could not apply the Foliate substitutions');
  }
}

/**
 * Publish staging as the target.
 *
 * Replacing an existing target uses two renames: target -> backup, then
 * staging -> target. This is not a cross-process atomic replacement and an
 * interruption between the two renames can leave the previous target under a
 * `.foliate-backup-*` name and no live target. The backup is preserved on any
 * failure for explicit recovery; only the exact backup created here is ever
 * removed. If removing that backup fails after a successful second rename, the
 * publication still succeeds and the retained backup path is returned.
 *
 * @returns {{ retainedBackup: string | null }}
 */
function publish(staging, target, vendorDir) {
  const backup = join(vendorDir, `${BACKUP_PREFIX}${randomUUID()}`);
  const hadTarget = existsSync(target);
  if (hadTarget) {
    try {
      renameSync(target, backup);
    } catch {
      throw failure('FILESYSTEM', 'Could not move the previous Foliate target aside');
    }
  }
  try {
    renameSync(staging, target);
  } catch {
    if (hadTarget) {
      try {
        renameSync(backup, target);
      } catch {
        // Keep the backup for manual recovery rather than deleting evidence.
      }
    }
    throw failure('FILESYSTEM', 'Could not publish the prepared Foliate target');
  }
  if (!hadTarget) return { retainedBackup: null };
  try {
    rmSync(backup, { recursive: true, force: true });
    return { retainedBackup: null };
  } catch {
    return { retainedBackup: backup };
  }
}

function acquireLock(vendorDir) {
  const lockPath = join(vendorDir, LOCK_FILE);
  let descriptor;
  try {
    descriptor = openSync(lockPath, 'wx', 0o600);
    writeFileSync(descriptor, `${process.pid}\n`);
  } catch (error) {
    if (descriptor !== undefined) {
      try {
        closeSync(descriptor);
      } catch {
        // Best-effort cleanup of a lock created by this invocation.
      }
      try {
        unlinkSync(lockPath);
      } catch {
        // Best-effort cleanup of a lock created by this invocation.
      }
    }
    if (error && error.code === 'EEXIST') {
      throw failure('LOCKED', `Another Foliate preparation owns ${LOCK_FILE}`);
    }
    throw failure('FILESYSTEM', 'Could not create the Foliate preparation lock');
  }
  return { descriptor, lockPath };
}

/**
 * Paired release for {@link acquireLock}. Never throws, so it cannot prevent
 * the caller's own cleanup or mask the primary outcome.
 */
function releaseLock(lock) {
  try {
    closeSync(lock.descriptor);
  } catch {
    // The lock file is still removed below.
  }
  try {
    unlinkSync(lock.lockPath);
  } catch (error) {
    if (error && error.code === 'ENOENT') return;
    process.stderr.write(
      `prepare-foliate: WARNING: could not remove the preparation lock ${LOCK_FILE}; ` +
        `confirm no preparer is running and remove it manually\n`,
    );
  }
}

/** Best-effort staging cleanup; never prevents the lock release. */
function removeStaging(staging) {
  try {
    rmSync(staging, { recursive: true, force: true });
  } catch {
    // Leave the invocation-owned staging directory for diagnosis; the lock is
    // still released by the caller's outer finally.
  }
}

function runCli() {
  try {
    prepareFoliate({ source: process.env.MINIMA_FOLIATE_SOURCE });
    process.stdout.write('prepared Foliate target\n');
  } catch (error) {
    const code = error instanceof FoliatePreparationError ? error.code : 'FILESYSTEM';
    const message = error instanceof Error ? error.message : 'unknown preparation failure';
    process.stderr.write(`prepare-foliate: ${code}: ${message}\n`);
    process.exitCode = 1;
  }
}

if (process.argv[1] && resolve(process.argv[1]) === resolve(fileURLToPath(import.meta.url))) {
  runCli();
}
