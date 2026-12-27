/* SPDX-License-Identifier: MPL-2.0 */
import { describe, expect, it } from 'vitest';
import { SETTINGS_CATALOG } from '../strings';
import { SYNC_SERVICES, serviceInUse, servicePlace, serviceRows } from './sync-services';

const en = SETTINGS_CATALOG.en;
const webdav = { kind: 'webdav', destination: 'https://user:hunter2@dav.example.test/books/' } as const;

describe('sync services', () => {
  it('has the words of every service in both languages', () => {
    for (const { service, providerName } of Object.values(SETTINGS_CATALOG)) {
      for (const kind of SYNC_SERVICES) {
        expect(service[kind].hint).not.toBe('');
        expect(providerName(kind)).not.toBe('');
      }
    }
  });

  it('is in use only while it is set up', () => {
    for (const state of ['connected', 'needs-authorization', 'needs-approval'] as const) expect(serviceInUse(state, webdav)).toBe('webdav');
    for (const state of ['none', 'failed', 'inactive', 'secure-storage-unavailable'] as const) expect(serviceInUse(state, webdav)).toBeNull();
    expect(serviceInUse('connected', null)).toBeNull();
  });

  it('lists every service once, with none in use before a cloud is connected', () => {
    expect(serviceRows(null, null, en)).toEqual([
      { kind: 'dropbox', name: 'Dropbox', detail: en.service.dropbox.hint, inUse: false },
      { kind: 'webdav', name: 'WebDAV', detail: en.service.webdav.hint, inUse: false },
    ]);
  });

  it('shows the place of the one in use, or what it needs, never a credential', () => {
    const rows = serviceRows(webdav, null, en);
    expect(rows.map(({ inUse }) => inUse)).toEqual([false, true]);
    expect(rows[1].detail).toBe(en.serviceInUse('dav.example.test/books'));
    expect(serviceRows(webdav, 'sign in again', en)[1].detail).toBe(en.serviceInUse('sign in again'));
    expect(JSON.stringify(rows)).not.toMatch(/user|hunter2|https/);
    expect(servicePlace({ kind: 'dropbox', destination: '/' }, en)).toBe(en.dropboxFolder);
  });
});
