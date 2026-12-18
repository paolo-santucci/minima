// SPDX-License-Identifier: MPL-2.0
/**
 * Path rules for untrusted names: remote discovery paths (spec LIB-008) and
 * vault-relative export destinations (OBS-009), plus the file-name
 * sanitizer shared by export templates (OBS-001).
 */

const encoder = new TextEncoder();
export const MAX_REMOTE_PATH_BYTES = 1024;
export const MAX_FILE_NAME_BYTES = 120;

const CONTROL = /[\x00-\x1f\x7f]/;

/**
 * Whether a provider path may be kept: relative to the sync root, no empty,
 * "." or ".." segment, no backslash or control character, at most 1,024 UTF-8
 * bytes. The path only addresses a file inside the authorized folder; it is
 * never a local path.
 */
export function isSafeRemotePath(path: string): boolean {
  if (path === '' || path.startsWith('/') || path.includes('\\') || CONTROL.test(path)) return false;
  if (encoder.encode(path).length > MAX_REMOTE_PATH_BYTES) return false;
  return path.split('/').every((segment) => segment !== '' && segment !== '.' && segment !== '..');
}

const OWN_OBJECT = /^minima-(?:journal-v\d+\.json|book-v1-[0-9a-f]{64}\.epub)$/;

/**
 * Whether discovery should consider a path: a safe path to a regular file
 * ending in ".epub" (any case), with no dot-prefixed segment and not one of
 * Minima's own journal or content-addressed objects.
 */
export function isDiscoverableEpubPath(path: string): boolean {
  if (!isSafeRemotePath(path)) return false;
  const segments = path.split('/');
  if (segments.some((segment) => segment.startsWith('.'))) return false;
  const name = segments[segments.length - 1];
  return /\.epub$/i.test(name) && !OWN_OBJECT.test(name);
}

/**
 * Splits a vault-relative destination into segments, or returns null when it
 * is unsafe. The empty string is the vault root and yields no segments.
 * Segments reject characters Windows and Obsidian forbid and trailing dots or
 * spaces, so one rule set is safe on every platform.
 */
export function parseVaultPath(path: string): string[] | null {
  if (path === '') return [];
  if (path.startsWith('/') || path.includes('\\') || CONTROL.test(path)) return null;
  const segments = path.split('/');
  const bad = (s: string) => s === '' || s === '.' || s === '..' || /[<>:"|?*]/.test(s) || /[. ]$/.test(s);
  return segments.some(bad) ? null : segments;
}

/** Cuts text to at most maxBytes of UTF-8 without splitting a code point. */
export function truncateUtf8(text: string, maxBytes: number): string {
  let bytes = 0;
  let out = '';
  for (const char of text) {
    bytes += encoder.encode(char).length;
    if (bytes > maxBytes) break;
    out += char;
  }
  return out;
}

/**
 * Makes rendered text a safe file name stem (OBS-001): forbidden characters
 * become "_", runs of whitespace become one space, trailing dots and spaces go, and the result is at
 * most 120 UTF-8 bytes. May return an empty string; the caller supplies the
 * fallback name.
 */
export function sanitizeFileName(name: string): string {
  const cleaned = name.replace(/[.\s]+$/g, '').replace(/[<>:"/\\|?*\x00-\x1f]/g, '_').replace(/\s+/g, ' ').trimStart();
  return truncateUtf8(cleaned, MAX_FILE_NAME_BYTES).replace(/[. ]+$/g, '');
}
