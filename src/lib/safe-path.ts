// SPDX-License-Identifier: MPL-2.0
/**
 * Path rules for untrusted names: vault-relative export destinations (OBS-009)
 * and the file-name sanitizer shared by export templates (OBS-001).
 */

const encoder = new TextEncoder();
/** The most UTF-8 bytes a configured folder path may hold. */
export const MAX_FOLDER_PATH_BYTES = 1024;
const MAX_FILE_NAME_BYTES = 120;

const CONTROL = /[\x00-\x1f\x7f]/;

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
function truncateUtf8(text: string, maxBytes: number): string {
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
 * become "_", runs of whitespace become one space, leading and trailing dots and spaces go (a leading
 * dot would hide the file), and the result is at most 120 UTF-8 bytes. May return an empty string; the caller supplies the
 * fallback name.
 */
export function sanitizeFileName(name: string): string {
  const cleaned = name.replace(/^[.\s]+|[.\s]+$/g, '').replace(/[<>:"/\\|?*\x00-\x1f\x7f-\x9f]/g, '_').replace(/\s+/g, ' ');
  return truncateUtf8(cleaned, MAX_FILE_NAME_BYTES).replace(/[. ]+$/g, '');
}
