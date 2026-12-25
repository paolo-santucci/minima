// SPDX-License-Identifier: MPL-2.0
import { describe, expect, it } from 'vitest';
import { parseVaultPath, sanitizeFileName } from './safe-path';

describe('vault paths', () => {
  it('splits relative folders and treats empty as the vault root', () => {
    expect(parseVaultPath('')).toEqual([]);
    expect(parseVaultPath('Books/Notes')).toEqual(['Books', 'Notes']);
  });
  it('rejects absolute, traversal, empty segments and forbidden characters', () => {
    for (const bad of ['/Books', 'a/../b', 'a//b', 'a/./b', 'a\\b', 'a/b:c', 'a/b?', 'a/b.', 'a/b ']) {
      expect(parseVaultPath(bad), bad).toBeNull();
    }
  });
});

describe('file names', () => {
  it('replaces forbidden characters, keeps single spaces and trims the ends', () => {
    expect(sanitizeFileName('A: b/c  d?')).toBe('A_ b_c d_');
    expect(sanitizeFileName('Name. ')).toBe('Name');
    expect(sanitizeFileName('...')).toBe('');
    expect(sanitizeFileName(' .hidden\x7f\x85name')).toBe('hidden__name');
  });
  it('cuts at 120 UTF-8 bytes without splitting a character', () => {
    const out = sanitizeFileName('è'.repeat(100));
    expect(new TextEncoder().encode(out).length).toBeLessThanOrEqual(120);
    expect(out).toBe('è'.repeat(60));
  });
});
