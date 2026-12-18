// SPDX-License-Identifier: MPL-2.0
/**
 * ISBN recognition for catalog metadata (spec LIB-003): validation, the
 * 978-prefix conversion between the two forms, and picking the first valid
 * ISBN-10 and ISBN-13 from an EPUB's identifiers.
 */

/** Strips "urn:isbn:", hyphens and spaces and upper-cases a final x. */
export function normalizeIsbn(raw: string): string {
  return raw.replace(/^urn:isbn:/i, '').replace(/[-\s]/g, '').toUpperCase();
}

function check10(first9: string): string {
  let sum = 0;
  for (let i = 0; i < 9; i++) sum += (10 - i) * Number(first9[i]);
  const check = (11 - (sum % 11)) % 11;
  return check === 10 ? 'X' : String(check);
}

function check13(first12: string): string {
  let sum = 0;
  for (let i = 0; i < 12; i++) sum += (i % 2 === 0 ? 1 : 3) * Number(first12[i]);
  return String((10 - (sum % 10)) % 10);
}

export function isValidIsbn10(value: string): boolean {
  return /^\d{9}[\dX]$/.test(value) && check10(value.slice(0, 9)) === value[9];
}

export function isValidIsbn13(value: string): boolean {
  return /^\d{13}$/.test(value) && check13(value.slice(0, 12)) === value[12];
}

/** Every ISBN-10 has a 978 ISBN-13. */
export function isbn10To13(isbn10: string): string {
  const first12 = '978' + isbn10.slice(0, 9);
  return first12 + check13(first12);
}

/** A 979 ISBN-13 has no ISBN-10; the result is null for it. */
export function isbn13To10(isbn13: string): string | null {
  if (!isbn13.startsWith('978')) return null;
  const first9 = isbn13.slice(3, 12);
  return first9 + check10(first9);
}

/**
 * Picks the first identifier that validates as an ISBN-13 and the first that
 * validates as an ISBN-10, then derives a missing form when the rules allow.
 */
export function pickIsbns(identifiers: string[]): { isbn10: string | null; isbn13: string | null } {
  const normalized = identifiers.map(normalizeIsbn);
  let isbn10 = normalized.find(isValidIsbn10) ?? null;
  let isbn13 = normalized.find(isValidIsbn13) ?? null;
  if (isbn13 && !isbn10) isbn10 = isbn13To10(isbn13);
  if (isbn10 && !isbn13) isbn13 = isbn10To13(isbn10);
  return { isbn10, isbn13 };
}
