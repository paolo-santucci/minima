/* SPDX-License-Identifier: MPL-2.0 */
import { describe, expect, it } from 'vitest';

import { SETTINGS_CATALOG } from '../strings';
import type { ProviderRecord, SyncSettingsSnapshot } from './provider-session';
import {
  setupState,
  webdavDestinationLabel,
  whenSynchronized,
} from './sync-section';

const en = SETTINGS_CATALOG.en;
const it_ = SETTINGS_CATALOG.it;
const DAV = 'https://dav.example.test/books';

function record(overrides: Partial<ProviderRecord> = {}): ProviderRecord {
  return {
    kind: 'dropbox',
    destination: '/',
    verification: 'verified',
    active: true,
    appKey: 'app-key',
    webdavAuthMode: null,
    credentialPresent: true,
    ...overrides,
  };
}

function snapshot(
  provider: ProviderRecord | null,
  options: { secureStorage?: 'available' | 'unavailable'; consent?: boolean | string } = {},
): SyncSettingsSnapshot {
  const consentDestination =
    typeof options.consent === 'string' ? options.consent : provider?.destination ?? '/';
  return {
    secureStorage: options.secureStorage ?? 'available',
    provider,
    ...(options.consent === false
      ? {}
      : {
          consent: {
            destination: consentDestination,
            disclosureVersion: 4,
            categories: [
              'library-metadata',
              'highlights-and-notes',
              'per-device-progress',
              'referenced-epub-files',
              'book-covers',
            ],
          },
        }),
  } as SyncSettingsSnapshot;
}

const webdav = (overrides: Partial<ProviderRecord> = {}) =>
  record({ kind: 'webdav', destination: DAV, appKey: null, webdavAuthMode: 'basic', ...overrides });

describe('setupState', () => {
  it.each<[string, SyncSettingsSnapshot, string]>([
    ['no provider', snapshot(null), 'none'],
    ['a failed verification, which wins over inactive', snapshot(record({ verification: 'failed', active: false })), 'failed'],
    ['a disconnected row', snapshot(record({ verification: 'unverified', active: false })), 'inactive'],
    ['an active row that was never verified', snapshot(record({ verification: 'unverified' })), 'inactive'],
    ['no credential', snapshot(record({ credentialPresent: false })), 'needs-authorization'],
    ['no consent', snapshot(record(), { consent: false }), 'needs-approval'],
    ['a consent for another destination', snapshot(webdav(), { consent: 'https://other.example.test/x' }), 'needs-approval'],
    ['a verified Dropbox connection', snapshot(record()), 'connected'],
    ['a verified WebDAV connection', snapshot(webdav()), 'connected'],
    ['unavailable secure storage, which wins over a failed row', snapshot(record({ verification: 'failed' }), { secureStorage: 'unavailable' }), 'secure-storage-unavailable'],
    ['unavailable secure storage without a provider', snapshot(null, { secureStorage: 'unavailable' }), 'secure-storage-unavailable'],
  ])('%s', (_label, candidate, expected) => expect(setupState(candidate)).toBe(expected));

  it('is connected only when all four conditions hold, over a generated grid', () => {
    for (const secureStorage of ['available', 'unavailable'] as const)
      for (const provider of [record(), webdav({ webdavAuthMode: 'bearer' })])
        for (const verification of ['verified', 'unverified', 'failed'] as const)
          for (const active of [true, false])
            for (const credentialPresent of [true, false])
              for (const consent of [false, true, 'https://elsewhere.example.test/']) {
                const candidate = snapshot({ ...provider, verification, active, credentialPresent }, { secureStorage, consent });
                expect(setupState(candidate) === 'connected').toBe(
                  secureStorage === 'available' && verification === 'verified' && active && credentialPresent && consent === true);
              }
  });
});

describe('webdavDestinationLabel', () => {
  it('drops the scheme and trailing slash', () => {
    expect(webdavDestinationLabel('https://dav.example.test/books/')).toBe('dav.example.test/books');
  });

  it('keeps a port', () => {
    expect(webdavDestinationLabel('https://dav.example.test:8443/a/b')).toBe(
      'dav.example.test:8443/a/b',
    );
  });

  it('shows a bare host for the root', () => {
    expect(webdavDestinationLabel('https://dav.example.test/')).toBe('dav.example.test');
    expect(webdavDestinationLabel('https://dav.example.test')).toBe('dav.example.test');
  });

  it('never returns user info', () => {
    const label = webdavDestinationLabel('https://u:p@host/x');
    expect(label).toBe('host/x');
    expect(label).not.toMatch(/u:|p@/);
  });

  it('returns garbage unchanged', () => {
    expect(webdavDestinationLabel('not a url')).toBe('not a url');
  });

  it('returns the empty string unchanged', () => {
    expect(webdavDestinationLabel('')).toBe('');
  });
});

describe('whenSynchronized', () => {
  /** An ISO instant for local wall-clock components, so the test is timezone-independent. */
  const at = (y: number, mo: number, d: number, h: number, mi: number, s = 0) => new Date(y, mo - 1, d, h, mi, s);
  const now = at(2026, 12, 23, 18, 0);
  const when = (done: Date, from = now, locale: string | undefined = 'en-GB', strings = en) =>
    whenSynchronized(done.toISOString(), from, strings, locale);

  it('is null for a time that does not parse', () => {
    expect(whenSynchronized('garbage', now, en, 'en-GB')).toBeNull();
  });

  it('uses the today form on the same local day, also for a completion later than now', () => {
    expect(when(at(2026, 12, 23, 14, 12))).toBe(en.syncedToday('14:12'));
    expect(when(at(2026, 12, 23, 23, 30), at(2026, 12, 23, 8, 0))).toMatch(/today at/i);
  });

  it('uses a short date and time on another day, never an ISO string', () => {
    const text = when(at(2026, 12, 20, 9, 5));
    expect(text).not.toMatch(/\d{4}-\d{2}-\d{2}T|today/i);
    expect(text).toMatch(/09:05$/);
  });

  it('treats 23:59:59 and the next day 00:00:00 as different days', () => {
    const done = at(2026, 12, 22, 23, 59, 59);
    expect(when(done, at(2026, 12, 23, 0, 0, 0))).not.toMatch(/today/i);
    expect(when(done, done)).toMatch(/today/i);
  });

  it('formats the time for the locale: 12-hour in en-US, 24-hour in en-GB', () => {
    expect(when(at(2026, 12, 23, 14, 12), now, 'en-US')).toMatch(/2:12\s?PM/);
    expect(when(at(2026, 12, 23, 14, 12), now, undefined)).toMatch(/today at/i);
  });

  it('localizes the sentence through the catalog it is given', () => {
    expect(when(at(2026, 12, 23, 14, 12), now, 'it-IT', it_)).toBe(it_.syncedToday('14:12'));
  });
});
