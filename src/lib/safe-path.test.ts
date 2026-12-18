// SPDX-License-Identifier: MPL-2.0
import { describe, expect, it } from 'vitest';
import { isDiscoverableEpubPath, isSafeRemotePath, parseVaultPath, sanitizeFileName } from './safe-path';

describe('remote paths', () => {
  it('accepts relative nested paths and rejects traversal, empties, backslashes and controls', () => {
    expect(isSafeRemotePath('Calibre/Eco/Il nome (12)/book.epub')).toBe(true);
    for (const bad of ['', '/abs/x.epub', 'a//b.epub', 'a/../b.epub', './a.epub', 'a\\b.epub', 'a/b\x00.epub', 'a/']) {
      expect(isSafeRemotePath(bad), bad).toBe(false);
    }
  });
  it('bounds the path at 1,024 UTF-8 bytes, counting bytes and not characters', () => {
    expect(isSafeRemotePath('a'.repeat(1024))).toBe(true);
    expect(isSafeRemotePath('a'.repeat(1025))).toBe(false);
    expect(isSafeRemotePath('è'.repeat(512))).toBe(true);
    expect(isSafeRemotePath('è'.repeat(513))).toBe(false);
  });
});

describe('discoverable EPUB paths', () => {
  it('takes .epub in any case and skips dot names and Minima own objects', () => {
    expect(isDiscoverableEpubPath('Author/Book.EPUB')).toBe(true);
    expect(isDiscoverableEpubPath('Author/book.mobi')).toBe(false);
    expect(isDiscoverableEpubPath('.hidden/book.epub')).toBe(false);
    expect(isDiscoverableEpubPath('Author/.book.epub')).toBe(false);
    expect(isDiscoverableEpubPath('minima-journal-v2.json')).toBe(false);
    expect(isDiscoverableEpubPath('minima-book-v1-' + 'a'.repeat(64) + '.epub')).toBe(false);
    expect(isDiscoverableEpubPath('minima-book-v1-mine.epub')).toBe(true);
  });
});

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
  it('replaces forbidden characters and whitespace like the existing note names', () => {
    expect(sanitizeFileName('A: b/c  d?')).toBe('A__b_c_d_');
    expect(sanitizeFileName('Name. ')).toBe('Name');
    expect(sanitizeFileName('...')).toBe('');
  });
  it('cuts at 120 UTF-8 bytes without splitting a character', () => {
    const out = sanitizeFileName('è'.repeat(100));
    expect(new TextEncoder().encode(out).length).toBeLessThanOrEqual(120);
    expect(out).toBe('è'.repeat(60));
  });
});
