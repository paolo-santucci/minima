// SPDX-License-Identifier: MPL-2.0
import { describe, expect, it } from 'vitest';
import { librarySyncLine, readerSyncState, syncMark, timeAgo } from './sync-line';
import { FOREGROUND_STATE_LABELS, type JournalSuccessView, type SyncDisplayState } from './foreground-status';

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
  it('says that sync is off, so the way to the sync details is always there', () => {
    expect(line('disabled')).toBe('Sync off');
    expect(line('disabled', success(2))).toBe('Sync off');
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
  it('names the choices that wait, with the attention mark, while nothing else is under way or wrong', () => {
    for (const state of ['idle', 'pending'] as const) {
      expect(librarySyncLine(state, success(2), NOW, 1)).toBe('One choice waiting');
      expect(librarySyncLine(state, success(2), NOW, 3)).toBe('3 choices waiting');
      expect(syncMark(state, success(2), 1)).toBe('attention');
    }
    expect(librarySyncLine('synchronizing', success(2), NOW, 1)).toBe('Syncing…');
    expect(syncMark('synchronizing', success(2), 1)).toBe('syncing');
    expect(librarySyncLine('offline', success(2), NOW, 1)).toBe('Provider unreachable');
    expect(librarySyncLine('disabled', null, NOW, 1)).toBe('Sync off');
    expect(syncMark('disabled', null, 1)).toBe('none');
  });
  it('says that the cloud changed meanwhile, with the attention mark', () => {
    expect(line('conflict', success(2))).toBe('The cloud changed meanwhile. Synchronize again.');
    expect(line('conflict', success(2))).toBe(FOREGROUND_STATE_LABELS.conflict);
    expect(syncMark('conflict', success(2))).toBe('attention');
  });
  it('keeps every other state label unchanged', () => {
    expect(line('authorizing', success(2))).toBe('Authorizing the provider');
    expect(line('offline', success(2))).toBe('Provider unreachable');
    expect(line('needs authorization', success(2))).toBe('Authorization required');
    expect(line('error', success(2))).toBe('Synchronization failed');
  });
  it('keeps the line plain prose with no markup or nested control', () => {
    const states: SyncDisplayState[] = [
      'disabled', 'authorizing', 'idle', 'pending', 'synchronizing',
      'offline', 'needs authorization', 'conflict', 'error',
    ];
    for (const state of states) {
      const text = line(state, success(2));
      expect(text, state).not.toMatch(/[<>]/);
      expect(text, state).not.toMatch(/\p{Cc}/u);
    }
  });
});

describe('mark of the header sync icon (bible §5, §6.6)', () => {
  it('shows the state as a shape that the line under the header also says in words', () => {
    expect(syncMark('disabled', null)).toBe('none');
    expect(syncMark('idle', null)).toBe('none');
    expect(syncMark('pending', success(1))).toBe('none');
    expect(syncMark('idle', success(1))).toBe('synced');
    expect(syncMark('synchronizing', success(1))).toBe('syncing');
    expect(syncMark('authorizing', null)).toBe('syncing');
    for (const state of ['offline', 'needs authorization', 'conflict', 'error'] as const) {
      expect(syncMark(state, success(1))).toBe('attention');
    }
  });
  it('agrees with the line: a check only where the line says Synced', () => {
    const states: SyncDisplayState[] = ['disabled', 'authorizing', 'idle', 'pending', 'synchronizing', 'offline', 'needs authorization', 'conflict', 'error'];
    for (const state of states) {
      for (const last of [null, success(1)]) {
        expect(syncMark(state, last) === 'synced').toBe(librarySyncLine(state, last, NOW).startsWith('Synced with'));
      }
    }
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
