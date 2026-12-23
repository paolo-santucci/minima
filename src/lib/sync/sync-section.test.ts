/* SPDX-License-Identifier: MPL-2.0 */
import { describe, expect, it } from 'vitest';

import type { LibraryBook } from '../library-view';
import type { ShelfEntry } from '../shelf';
import { SETTINGS_CATALOG } from '../strings';
import type { JournalSuccessView } from './foreground-status';
import type { ProviderRecord, SyncSettingsSnapshot } from './provider-session';
import {
  lastSynchronized,
  providerRow,
  shelfCounts,
  webdavDestinationLabel,
} from './sync-section';

const en = SETTINGS_CATALOG.en;
const it_ = SETTINGS_CATALOG.it;
const DAV = 'https://dav.example.test/books';
const APP_KEY = 'app-key-secret-0123';

function record(overrides: Partial<ProviderRecord> = {}): ProviderRecord {
  return {
    kind: 'dropbox',
    destination: '/',
    verification: 'verified',
    active: true,
    appKey: APP_KEY,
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

describe('providerRow', () => {
  it('has no provider: none, Not connected, one line', () => {
    expect(providerRow(snapshot(null), en)).toEqual({
      state: 'none',
      title: 'Not connected',
      detail: null,
    });
  });

  it('failed verification wins over inactive', () => {
    const row = providerRow(snapshot(record({ verification: 'failed', active: false })), en);
    expect(row).toEqual({ state: 'failed', title: 'Dropbox', detail: en.stateFailed });
  });

  it('an inactive row reads Not connected with the connect-again detail', () => {
    const row = providerRow(snapshot(record({ verification: 'unverified', active: false })), en);
    expect(row).toEqual({
      state: 'inactive',
      title: 'Not connected',
      detail: 'Dropbox · connect again to synchronize',
    });
  });

  it('an active row without credential needs authorization', () => {
    const row = providerRow(snapshot(record({ credentialPresent: false })), en);
    expect(row).toEqual({
      state: 'needs-authorization',
      title: 'Dropbox',
      detail: en.stateNeedsAuthorization,
    });
  });

  it('no consent needs approval', () => {
    const row = providerRow(snapshot(record(), { consent: false }), en);
    expect(row).toEqual({ state: 'needs-approval', title: 'Dropbox', detail: en.stateNeedsApproval });
  });

  it('a consent for another destination needs approval', () => {
    const row = providerRow(snapshot(webdav(), { consent: 'https://other.example.test/x' }), en);
    expect(row.state).toBe('needs-approval');
    expect(row.title).toBe('WebDAV');
  });

  it('a verified Dropbox connection names its own app folder', () => {
    expect(providerRow(snapshot(record()), en)).toEqual({
      state: 'connected',
      title: 'Dropbox',
      detail: 'Connected · its own folder in Dropbox (Apps)',
    });
  });

  it('a verified WebDAV connection shows host and path', () => {
    expect(providerRow(snapshot(webdav()), en)).toEqual({
      state: 'connected',
      title: 'WebDAV',
      detail: 'Connected · dav.example.test/books',
    });
  });

  it('unavailable secure storage wins over a failed row', () => {
    const row = providerRow(
      snapshot(record({ verification: 'failed' }), { secureStorage: 'unavailable' }),
      en,
    );
    expect(row).toEqual({
      state: 'secure-storage-unavailable',
      title: 'Dropbox',
      detail: en.stateSecureStorageUnavailable,
    });
  });

  it('unavailable secure storage without a provider reads Not connected', () => {
    const row = providerRow(snapshot(null, { secureStorage: 'unavailable' }), en);
    expect(row.state).toBe('secure-storage-unavailable');
    expect(row.title).toBe('Not connected');
  });

  it('localizes through the catalog it is given', () => {
    expect(providerRow(snapshot(record()), it_).detail).toBe(it_.connectedDropbox);
  });

  describe('over a generated grid', () => {
    const grid: SyncSettingsSnapshot[] = [];
    for (const secureStorage of ['available', 'unavailable'] as const)
      for (const kind of ['dropbox', 'webdav'] as const)
        for (const verification of ['verified', 'unverified', 'failed'] as const)
          for (const active of [true, false])
            for (const credentialPresent of [true, false])
              for (const consent of [false, true, 'https://elsewhere.example.test/'])
                grid.push(
                  snapshot(
                    record({
                      kind,
                      destination: kind === 'dropbox' ? '/' : DAV,
                      verification,
                      active,
                      credentialPresent,
                      webdavAuthMode: kind === 'webdav' ? 'bearer' : null,
                    }),
                    { secureStorage, consent },
                  ),
                );
    grid.push(snapshot(null), snapshot(null, { secureStorage: 'unavailable' }));

    it('is total and says connected only when all four conditions hold', () => {
      for (const candidate of grid) {
        const row = providerRow(candidate, en);
        const p = candidate.provider;
        const expectConnected =
          candidate.secureStorage === 'available' &&
          p !== null &&
          p.verification === 'verified' &&
          p.active &&
          p.credentialPresent &&
          candidate.consent?.destination === p.destination;
        expect(row.state === 'connected').toBe(expectConnected);
        if (row.state !== 'connected') {
          expect(`${row.title} ${row.detail ?? ''}`).not.toMatch(/Connected|Connesso/);
        }
      }
    });

    it('never echoes the app key', () => {
      for (const candidate of grid) {
        const row = providerRow(candidate, en);
        expect(`${row.title} ${row.detail ?? ''}`).not.toContain(APP_KEY);
      }
    });
  });

  it('never prints a password or token, even in a WebDAV destination with user info', () => {
    const row = providerRow(
      snapshot(webdav({ destination: 'https://user:hunter2@dav.example.test/books' })),
      en,
    );
    expect(`${row.title} ${row.detail}`).not.toMatch(/user|hunter2/);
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

describe('shelfCounts', () => {
  const book = {} as LibraryBook;
  const local = (n: number): ShelfEntry =>
    ({ origin: 'local', key: `l${n}`, bookId: `l${n}`, book }) as ShelfEntry;
  const journal = (n: number): ShelfEntry =>
    ({ origin: 'journal', key: `j${n}`, bookId: `j${n}`, book }) as ShelfEntry;

  it('counts an empty shelf as zero', () => {
    expect(shelfCounts([])).toEqual({ books: 0, notOnDevice: 0 });
  });

  it('counts journal-only cards as not on this device', () => {
    expect(shelfCounts([local(1), local(2), local(3), journal(1), journal(2)])).toEqual({
      books: 5,
      notOnDevice: 2,
    });
  });

  it('does not mutate its input', () => {
    const entries = Object.freeze([local(1), journal(1)]);
    expect(() => shelfCounts(entries)).not.toThrow();
    expect(entries).toHaveLength(2);
  });
});

describe('lastSynchronized', () => {
  const pad = (n: number) => String(n).padStart(2, '0');
  /** An ISO instant for local wall-clock components, so the test is timezone-independent. */
  const at = (y: number, mo: number, d: number, h: number, mi: number, s = 0) => new Date(y, mo - 1, d, h, mi, s);
  const success = (date: Date): JournalSuccessView => ({
    scope: { configurationId: 'c1', kind: 'dropbox', destination: '/' },
    completedAt: date.toISOString(),
  });
  const counts = { books: 9, notOnDevice: 2 };
  const now = at(2026, 12, 23, 18, 0);

  it('says Not yet synchronized without a completion', () => {
    expect(lastSynchronized(null, counts, now, en, 'en-GB')).toBe('Not yet synchronized');
  });

  it('says Not yet synchronized for an unparseable completedAt', () => {
    const bad: JournalSuccessView = { ...success(now), completedAt: 'garbage' };
    expect(lastSynchronized(bad, counts, now, en, 'en-GB')).toBe('Not yet synchronized');
  });

  it('uses the today form on the same local day, with counts', () => {
    const text = lastSynchronized(success(at(2026, 12, 23, 14, 12)), counts, now, en, 'en-GB');
    expect(text).toBe(`${en.syncedToday('14:12')} · 9 books, 2 not on this device`);
    expect(text).toMatch(/today at 14:12/i);
  });

  it('uses a short date and time on another day, never an ISO string', () => {
    const text = lastSynchronized(success(at(2026, 12, 20, 9, 5)), counts, now, en, 'en-GB');
    expect(text).not.toMatch(/\d{4}-\d{2}-\d{2}T/);
    expect(text).not.toMatch(/today/i);
    expect(text).toMatch(/^(?!Synchronized).*09:05 · 9 books, 2 not on this device$/);
  });

  it('writes 0 books for an empty shelf', () => {
    const text = lastSynchronized(success(at(2026, 12, 23, 14, 12)), { books: 0, notOnDevice: 0 }, now, en, 'en-GB');
    expect(text.endsWith(' · 0 books')).toBe(true);
  });

  it('writes 1 book in the singular', () => {
    const text = lastSynchronized(success(at(2026, 12, 23, 14, 12)), { books: 1, notOnDevice: 0 }, now, en, 'en-GB');
    expect(text.endsWith(' · 1 book')).toBe(true);
  });

  it('treats 23:59:59 and the next day 00:00:00 as different days', () => {
    const done = success(at(2026, 12, 22, 23, 59, 59));
    const next = at(2026, 12, 23, 0, 0, 0);
    expect(lastSynchronized(done, counts, next, en, 'en-GB')).not.toMatch(/today/i);
    expect(lastSynchronized(done, counts, at(2026, 12, 22, 23, 59, 59), en, 'en-GB')).toMatch(/today/i);
  });

  it('uses the today form for a completion later than now on the same day', () => {
    const text = lastSynchronized(success(at(2026, 12, 23, 23, 30)), counts, at(2026, 12, 23, 8, 0), en, 'en-GB');
    expect(text).toMatch(/today at/i);
  });

  it('formats the time for the locale: 12-hour in en-US, 24-hour in en-GB', () => {
    const done = success(at(2026, 12, 23, 14, 12));
    expect(lastSynchronized(done, counts, now, en, 'en-US')).toMatch(/2:12\s?PM/);
    expect(lastSynchronized(done, counts, now, en, 'en-GB')).toContain('14:12');
  });

  it('works with an undefined locale (device locale)', () => {
    const done = success(at(2026, 12, 23, 14, 12));
    expect(lastSynchronized(done, counts, now, en, undefined)).toContain(' · 9 books');
  });

  it('localizes the sentence through the catalog it is given', () => {
    const text = lastSynchronized(success(at(2026, 12, 23, 14, 12)), counts, now, it_, 'it-IT');
    expect(text).toBe(`${it_.syncedToday('14:12')} · 9 libri, 2 non su questo dispositivo`);
  });
});
