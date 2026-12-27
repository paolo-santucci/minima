// SPDX-License-Identifier: MPL-2.0
/**
 * The two quiet sync lines of the design: the library header's line
 * (`Synced with Dropbox 2 min ago`, bible §6.6) and the reader top bar's short
 * state (`Synced`, bible §6.2). Pure: the caller passes the displayed state,
 * the last journal success of the current configuration and the time.
 */
import { FOREGROUND_STATE_LABELS, type JournalSuccessView, type SyncDisplayState } from './foreground-status';
import { syncStrings } from './sync-strings';

const PROVIDERS = { dropbox: 'Dropbox', webdav: 'WebDAV' } as const;

/** States that need the reader keep their full label instead of a short one. */
const NEEDS_READER: ReadonlySet<SyncDisplayState> = new Set(['authorizing', 'offline', 'needs authorization', 'conflict', 'error']);

/** Nothing is under way and nothing failed, so waiting choices are what there is to say. */
const RESTS: ReadonlySet<SyncDisplayState> = new Set(['idle', 'pending']);

/** `just now`, `2 min ago`, `1 h ago`, `2 days ago`; null for an unreadable time. */
export function timeAgo(iso: string, now: Date): string | null {
  const at = Date.parse(iso);
  if (Number.isNaN(at)) return null;
  const minutes = Math.floor((now.getTime() - at) / 60000);
  if (minutes < 1) return syncStrings.justNow;
  if (minutes < 60) return syncStrings.minutesAgo(minutes);
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return syncStrings.hoursAgo(hours);
  return syncStrings.daysAgo(Math.floor(hours / 24));
}

/** The muted line under the library header. It is also the way to the sync details, so it speaks in every state. */
export function librarySyncLine(state: SyncDisplayState, lastSuccess: JournalSuccessView | null, now: Date, choices = 0): string {
  if (state === 'disabled') return syncStrings.syncOff;
  if (choices > 0 && RESTS.has(state)) return syncStrings.choices.line(choices);
  if (NEEDS_READER.has(state)) return FOREGROUND_STATE_LABELS[state];
  if (state === 'synchronizing') return syncStrings.syncing;
  const ago = state === 'idle' && lastSuccess ? timeAgo(lastSuccess.completedAt, now) : null;
  if (!lastSuccess || ago === null) return syncStrings.notSyncedYet;
  return syncStrings.syncedWith(PROVIDERS[lastSuccess.scope.kind], ago);
}

/**
 * The mark drawn inside the sync cloud of the library header and the reader's top bar (bible §5, §6.2, §6.6). It is a shape, never a colour,
 * and it says what the line under the header says: nothing while sync is off or idle before the
 * first run, a check once synced, dots while a run or an authorization is under way, and an
 * exclamation mark for the states that need the reader.
 */
export type SyncMark = 'none' | 'synced' | 'syncing' | 'attention';

export function syncMark(state: SyncDisplayState, lastSuccess: JournalSuccessView | null, choices = 0): SyncMark {
  if (state === 'synchronizing' || state === 'authorizing') return 'syncing';
  if (NEEDS_READER.has(state) || (choices > 0 && RESTS.has(state))) return 'attention';
  return state === 'idle' && lastSuccess ? 'synced' : 'none';
}

/** The reader top bar's sync state: `Synced`, `Not synced yet`, `Syncing…` or `Sync off`. */
export function readerSyncState(state: SyncDisplayState, lastSuccess: JournalSuccessView | null): string {
  if (state === 'disabled') return syncStrings.syncOff;
  if (state === 'synchronizing') return syncStrings.syncing;
  return state === 'idle' && lastSuccess ? syncStrings.synced : syncStrings.notSyncedYet;
}
