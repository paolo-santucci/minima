// SPDX-License-Identifier: MPL-2.0
import { describe, expect, it } from 'vitest';
import { isbn10To13, isbn13To10, isValidIsbn10, isValidIsbn13, normalizeIsbn, pickIsbns } from './isbn';

describe('isbn', () => {
  it('normalizes urn prefixes, hyphens and spaces', () => {
    expect(normalizeIsbn('urn:isbn:978-88-452-0000-x')).toBe('978884520000X');
  });
  it('validates check digits, including an X', () => {
    expect(isValidIsbn13('9780306406157')).toBe(true);
    expect(isValidIsbn13('9780306406158')).toBe(false);
    expect(isValidIsbn10('0306406152')).toBe(true);
    expect(isValidIsbn10('080442957X')).toBe(true);
    expect(isValidIsbn10('0306406153')).toBe(false);
  });
  it('converts between forms only where the rules allow', () => {
    expect(isbn10To13('0306406152')).toBe('9780306406157');
    expect(isbn13To10('9780306406157')).toBe('0306406152');
    expect(isbn13To10('9791032305690')).toBeNull();
  });
  it('picks the first valid of each form and derives the missing one', () => {
    expect(pickIsbns(['uuid:1234', 'urn:isbn:978-0-306-40615-7', '0306406152'])).toEqual({ isbn10: '0306406152', isbn13: '9780306406157' });
    expect(pickIsbns(['0-8044-2957-X'])).toEqual({ isbn10: '080442957X', isbn13: '9780804429573' });
    expect(pickIsbns(['9791032305690'])).toEqual({ isbn10: null, isbn13: '9791032305690' });
    expect(pickIsbns(['not an isbn', '123'])).toEqual({ isbn10: null, isbn13: null });
  });
});
