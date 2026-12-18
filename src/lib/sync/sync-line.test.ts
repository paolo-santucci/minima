// SPDX-License-Identifier: MPL-2.0
import { describe, expect, it } from 'vitest';
import { librarySyncLine, readerSyncState, timeAgo } from './sync-line';
import type { JournalSuccessView, SyncDisplayState } from './foreground-status';

const NOW = new Date('2026-12-18T10:00:00Z');
const success = (minutesAgo: number, kind: 'dropbox' | 'webdav' = 'dropbox'): JournalSuccessView => ({
  scope: { configurationId: 'c'.repeat(32), kind, destination: '/minima' },
  completedAt: new Date(NOW.getTime() - minutesAgo * 60000).toISOString(),
});

describe('time ago', () => {
  it('reads like the mockup: just now, minutes, hours, then days', () => {
    expect(timeAgo('2026-12-18T09:59:40Z', NOW)).toBe('just now');
    expect(timeAgo('2026-12-18T09:58:00Z', NOW)).toBe('2 min ago');
    expect(timeAgo('2026-12-18T08:30:00Z', NOW)).toBe('1 h ago');
    expect(timeAgo('2026-12-16T09:00:00Z', NOW)).toBe('2 days ago');
    expect(timeAgo('2026-12-17T09:00:00Z', NOW)).toBe('1 day ago');
  });
  it('treats a future or unreadable time as just now or absent', () => {
    expect(timeAgo('2026-12-18T10:05:00Z', NOW)).toBe('just now');
    expect(timeAgo('yesterday', NOW)).toBeNull();
  });
});

describe('library sync line (bible §6.6)', () => {
  const line = (state: SyncDisplayState, last: JournalSuccessView | null = null) => librarySyncLine(state, last, NOW);
  it('says nothing while sync is off', () => {
    expect(line('disabled')).toBeNull();
  });
  it('names the provider and how long ago the last sync finished', () => {
    expect(line('idle', success(2))).toBe('Synced with Dropbox 2 min ago');
    expect(line('idle', success(90, 'webdav'))).toBe('Synced with WebDAV 1 h ago');
  });
  it('is short while a sync runs or before the first one', () => {
    expect(line('synchronizing', success(2))).toBe('Syncing…');
    expect(line('idle')).toBe('Not synced yet');
    expect(line('pending', success(2))).toBe('Not synced yet');
  });
  it('keeps the full label for states that need the reader', () => {
    expect(line('needs authorization', success(2))).toBe('Authorization required');
    expect(line('error')).toBe('Synchronization failed');
  });
});

describe('reader top bar sync state (bible §6.2)', () => {
  it('uses the four short states', () => {
    expect(readerSyncState('disabled', null)).toBe('Sync off');
    expect(readerSyncState('synchronizing', success(1))).toBe('Syncing…');
    expect(readerSyncState('idle', success(1))).toBe('Synced');
    expect(readerSyncState('idle', null)).toBe('Not synced yet');
    expect(readerSyncState('pending', success(1))).toBe('Not synced yet');
    expect(readerSyncState('offline', success(1))).toBe('Not synced yet');
  });
});
