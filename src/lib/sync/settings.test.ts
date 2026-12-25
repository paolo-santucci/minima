/* SPDX-License-Identifier: MPL-2.0 */
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

import { DISCLOSURE_CATEGORIES, DISCLOSURE_VERSION, SYNC_ERROR_CODES } from './provider-session';
import type { WebdavCredential } from './provider-session';
import {
  buildDropboxAppKey,
  buildSetup,
  CATEGORY_LABELS,
  consented,
  DROPBOX_ROOT,
  messageFor,
  validateWebdavCredential,
  validateWebdavDestination,
  type SetupForm,
} from './settings';

const DAV = 'https://dav.example.test/books';

/**
 * Parity table shared with `sync_http::validate_destination`
 * (`src-tauri/src/sync_http.rs`): each row is the native expectation, so the
 * panel can never send a folder the native approval path would canonicalise or
 * reject differently. `null` means `invalid-destination`.
 */
const PARITY: ReadonlyArray<readonly [string, string | null]> = [
  [DAV, DAV],
  [`${DAV}/`, DAV],
  ['HTTPS://DAV.Example.Test:443//books/', DAV],
  ['https://dav.example.test:8443/books', 'https://dav.example.test:8443/books'],
  ['https://dav.example.test', 'https://dav.example.test'],
  ['https://dav.example.test/', 'https://dav.example.test'],
  ['http://dav.example.test/books', null],
  ['https://user:pw@dav.example.test/books', null],
  ['https://user@dav.example.test/books', null],
  ['https://dav.example.test/books?a=1', null],
  ['https://dav.example.test/books?', null],
  ['https://dav.example.test/books#frag', null],
  ['https://dav.example.test/books#', null],
  ['https://dav.example.test/a b', null],
  ['https://dav.example.test/a\tb', null],
  ['https://dav.example.test/a\\b', null],
  ['https://dav.example.test/../x', null],
  ['https://dav.example.test/a/./b', null],
  ['https://dav.example.test/a//b', null],
  ['dav.example.test/books', null],
  ['https:///books', null],
  ['', null],
];

describe('validateWebdavDestination', () => {
  it('accepts and canonicalises exactly what the native policy produces', () => {
    for (const [raw, expected] of PARITY) {
      const result = validateWebdavDestination(raw);
      if (expected === null) {
        expect(result.ok, raw).toBe(false);
        if (result.ok) throw new Error('expected rejection');
        expect(result.error.code, raw).toBe('invalid-destination');
      } else {
        expect(result, raw).toEqual({ ok: true, value: expected });
      }
    }
  });

  it('rejects with one sanitized message that never echoes the entered value', () => {
    const expected = messageFor('invalid-destination');
    for (const [raw, expectedValue] of PARITY) {
      if (expectedValue !== null || raw === '') continue;
      const result = validateWebdavDestination(raw);
      if (result.ok) throw new Error('expected rejection');
      expect(result.error.message, raw).toBe(expected);
      expect(result.error.message, raw).not.toContain(raw);
    }
  });

  it('enforces the 4096-character ceiling on Unicode code points', () => {
    const prefix = 'https://dav.example.test/';
    const boundary = prefix + 'a'.repeat(4096 - [...prefix].length);
    expect([...boundary].length).toBe(4096);
    expect(validateWebdavDestination(boundary)).toEqual({ ok: true, value: boundary });
    expect(validateWebdavDestination(`${boundary}a`).ok).toBe(false);
  });

  it('rejects control characters in the raw value instead of stripping them', () => {
    expect(validateWebdavDestination('https://dav.example.test/books\u0000').ok).toBe(false);
    expect(validateWebdavDestination('https://dav.example.test/books\u0085').ok).toBe(false);
  });
});

describe('validateWebdavCredential', () => {
  const cases: ReadonlyArray<readonly [string, WebdavCredential, boolean]> = [
    ['basic with a blank username', { mode: 'basic', username: '', password: 'x' }, false],
    ['basic with a whitespace username', { mode: 'basic', username: ' u', password: 'x' }, false],
    [
      'basic with an oversized password',
      { mode: 'basic', username: 'u', password: 'x'.repeat(8193) },
      false,
    ],
    [
      'basic with a control character in the password',
      { mode: 'basic', username: 'u', password: 'x\n' },
      false,
    ],
    ['basic with surrounding password whitespace', { mode: 'basic', username: 'u', password: ' x ' }, false],
    [
      'basic at the password boundary',
      { mode: 'basic', username: 'u', password: 'x'.repeat(8192) },
      true,
    ],
    ['basic internal spaces are allowed', { mode: 'basic', username: 'u', password: 'a b' }, true],
    ['bearer with an empty token', { mode: 'bearer', token: '' }, false],
    ['bearer with a newline', { mode: 'bearer', token: 'abc\ndef' }, false],
    ['bearer with surrounding spaces', { mode: 'bearer', token: ' abc' }, false],
    ['bearer with a trailing space', { mode: 'bearer', token: 'abc ' }, false],
    ['bearer over the boundary', { mode: 'bearer', token: 'x'.repeat(8193) }, false],
    ['bearer at the boundary', { mode: 'bearer', token: 'x'.repeat(8192) }, true],
  ];

  it('accepts the documented Basic and Bearer forms only', () => {
    for (const [label, credential, accepted] of cases) {
      const result = validateWebdavCredential(credential);
      expect(result.ok, label).toBe(accepted);
      if (result.ok) expect(result.value, label).toEqual(credential);
    }
  });

  it('rejects with one sanitized message that never echoes the entered value', () => {
    const expected = messageFor('invalid-credential');
    const sentinels: ReadonlyArray<WebdavCredential> = [
      { mode: 'basic', username: '', password: 'SENTINEL-PASSWORD' },
      { mode: 'basic', username: 'SENTINEL-USER', password: 'SENTINEL-PASSWORD\n' },
      { mode: 'bearer', token: 'SENTINEL-BEARER ' },
    ];
    for (const credential of sentinels) {
      const result = validateWebdavCredential(credential);
      if (result.ok) throw new Error('expected rejection');
      expect(result.error.code).toBe('invalid-credential');
      expect(result.error.message).toBe(expected);
      expect(result.error.message).not.toContain('SENTINEL');
    }
  });
});

describe('messageFor', () => {
  const messages = SYNC_ERROR_CODES.map(code => messageFor(code));

  it('maps every shared code to one distinct actionable sentence', () => {
    expect(messages).toHaveLength(28);
    expect(new Set(messages).size).toBe(SYNC_ERROR_CODES.length);
    for (const message of messages) {
      expect(message.trim().length).toBeGreaterThan(0);
    }
  });

  it('maps an unknown code to a generic fallback distinct from every known code', () => {
    const fallback = messageFor('made-up');
    expect(fallback.length).toBeGreaterThan(0);
    expect(messages).not.toContain(fallback);
    expect(fallback).toBe(messageFor(''));
  });

  it('keeps every message free of placeholders, URLs, stack text and raw HTML', () => {
    const forbidden = ['{', '}', 'http://', 'https://x.y/z', 'at ', '<', '>'];
    for (const [index, message] of messages.entries()) {
      for (const token of forbidden) {
        expect(message, `${SYNC_ERROR_CODES[index]} contains ${token}`).not.toContain(token);
      }
    }
    for (const token of forbidden) expect(messageFor('made-up')).not.toContain(token);
  });
});

describe('purity', () => {
  it('imports only the shared types and the copy, with no runtime Svelte, Tauri, SQLite or provider module', () => {
    const source = readFileSync(new URL('./settings.ts', import.meta.url), 'utf8');
    const importStatements = source.match(/^import .*;$/gm) ?? [];
    expect(importStatements.map(statement => statement.startsWith('import type '))).toEqual([false, true]);
    const specifiers = [...source.matchAll(/from '([^']+)'/g)].map(match => match[1]);
    expect(specifiers).toEqual(['./sync-strings', './provider-session']);
    const prohibited = /svelte|@tauri-apps|sqlite|dropbox|webdav|native-http|publication-providers/i;
    for (const specifier of specifiers) expect(specifier).not.toMatch(prohibited);
  });

  it('gets its copy from a catalog that reads nothing at runtime but the interface language', () => {
    const source = readFileSync(new URL('./sync-strings.ts', import.meta.url), 'utf8');
    const runtime = [...source.matchAll(/^import (?!type\b).*from '([^']+)';$/gm)].map(match => match[1]);
    expect(runtime).toEqual(['../ui-language']);
  });
});

const FORM: SetupForm = {
  provider: 'webdav',
  appKey: '',
  folder: DAV,
  authMode: 'basic',
  username: 'reader',
  password: 'typed-secret-password',
  token: 'typed-secret-token',
};

describe('buildDropboxAppKey', () => {
  it('trims a configured string and ignores absent or non-string values', () => {
    expect(buildDropboxAppKey('  configured-key  ')).toBe('configured-key');
    for (const value of [undefined, null, '', '   ', 42, {}]) {
      expect(buildDropboxAppKey(value)).toBe('');
    }
  });
});

describe('buildSetup', () => {
  it('refuses Dropbox with an empty or blank app key', () => {
    for (const appKey of ['', '   ']) {
      const result = buildSetup({ ...FORM, provider: 'dropbox', appKey });
      expect(result).toEqual({
        ok: false,
        error: { code: 'invalid-app-key', message: messageFor('invalid-app-key') },
      });
    }
  });

  it('accepts Dropbox with a trimmed app key at the account root', () => {
    expect(buildSetup({ ...FORM, provider: 'dropbox', appKey: ' key ' })).toEqual({
      ok: true,
      value: { kind: 'dropbox', destination: DROPBOX_ROOT, appKey: 'key' },
    });
    expect(DROPBOX_ROOT).toBe('/');
  });

  it('refuses a WebDAV folder that is http, has a query or carries user info', () => {
    for (const folder of [
      'http://dav.example.test/books',
      'https://dav.example.test/books?a=1',
      'https://user:pw@dav.example.test/books',
    ]) {
      const result = buildSetup({ ...FORM, folder });
      expect(result.ok).toBe(false);
      if (!result.ok) expect(result.error.code).toBe('invalid-destination');
    }
  });

  it('refuses basic auth without user name or password and bearer without token', () => {
    const cases: SetupForm[] = [
      { ...FORM, username: '' },
      { ...FORM, password: ' padded ' },
      { ...FORM, authMode: 'bearer', token: '' },
    ];
    for (const form of cases) {
      const result = buildSetup(form);
      expect(result.ok).toBe(false);
      if (!result.ok) expect(result.error.code).toBe('invalid-credential');
    }
  });

  it('builds a valid WebDAV setup for basic and bearer modes', () => {
    expect(buildSetup(FORM)).toEqual({
      ok: true,
      value: {
        kind: 'webdav',
        destination: DAV,
        credential: { mode: 'basic', username: 'reader', password: 'typed-secret-password' },
      },
    });
    expect(buildSetup({ ...FORM, authMode: 'bearer' })).toEqual({
      ok: true,
      value: {
        kind: 'webdav',
        destination: DAV,
        credential: { mode: 'bearer', token: 'typed-secret-token' },
      },
    });
  });

  it('never puts a typed password or token in an error', () => {
    const failures = [
      buildSetup({ ...FORM, folder: 'http://dav.example.test' }),
      buildSetup({ ...FORM, username: '' }),
      buildSetup({ ...FORM, authMode: 'bearer', token: ' typed-secret-token ' }),
    ];
    for (const failure of failures) {
      expect(failure.ok).toBe(false);
      const text = JSON.stringify(failure);
      expect(text).not.toContain('typed-secret-password');
      expect(text).not.toContain('typed-secret-token');
    }
  });
});

describe('consented', () => {
  const dropbox = { kind: 'dropbox', destination: '/', appKey: 'key' } as const;
  const webdav = {
    kind: 'webdav',
    destination: DAV,
    credential: { mode: 'bearer', token: 't' },
  } as const;

  it('adds disclosure version 4 and the five categories in order', () => {
    for (const setup of [dropbox, webdav]) {
      expect(consented(setup).consent).toEqual({
        destination: setup.destination,
        disclosureVersion: DISCLOSURE_VERSION,
        categories: DISCLOSURE_CATEGORIES,
      });
    }
    expect(DISCLOSURE_VERSION).toBe(4);
    expect(consented(dropbox).consent?.categories).toEqual([
      'library-metadata',
      'highlights-and-notes',
      'per-device-progress',
      'referenced-epub-files',
      'book-covers',
    ]);
  });

  it('keeps the setup fields and is idempotent', () => {
    expect(consented(webdav)).toMatchObject(webdav);
    expect(consented(consented(dropbox))).toEqual(consented(dropbox));
    expect(consented(consented(webdav))).toEqual(consented(webdav));
  });
});

describe('CATEGORY_LABELS', () => {
  it('has exactly the five disclosure categories', () => {
    expect(Object.keys(CATEGORY_LABELS)).toEqual([...DISCLOSURE_CATEGORIES]);
  });
});
