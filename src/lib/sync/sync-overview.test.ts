/* SPDX-License-Identifier: MPL-2.0 */
import { describe, expect, it } from 'vitest';
import type { ForegroundStatusView, JournalSuccessView, SyncDisplayState } from './foreground-status';
import { lastTime, syncFacts, syncOverview, type OverviewInput } from './sync-overview';
import { syncStrings } from './sync-strings';

const NOW = new Date(2026, 11, 23, 18, 0);
const success: JournalSuccessView = {
  scope: { configurationId: 'c1', kind: 'dropbox', destination: '/' }, completedAt: new Date(2026, 11, 23, 14, 12).toISOString(),
};
const view = (state: SyncDisplayState, reason: string | null = null, detail: string | null = null) =>
  ({ state, reason, detail, lastSuccess: null }) as unknown as ForegroundStatusView;
const overview = (extra: Partial<OverviewInput> = {}) => syncOverview({
  setup: 'connected', provider: 'dropbox', view: view('idle'), blocked: null, lastSuccess: success, unsent: 'none', choices: 0, unreadable: false, ...extra,
});

describe('sync overview (bible §6.6, §6.8)', () => {
  it('says that everything is synchronized only when nothing is known to be left', () => {
    expect(overview()).toEqual({ title: 'Everything is synchronized', text: null, action: null });
    expect(overview({ unsent: 'unknown' }).title).toBe('Synced');
    expect(overview({ unsent: 'waiting' }).title).toBe('Changes to send');
    expect(overview({ view: view('pending') }).title).toBe('Changes to send');
    expect(overview({ lastSuccess: null, unsent: 'unknown' }).title).toBe('Ready to synchronize');
  });

  it.each<[string, Partial<OverviewInput>, string, string | null]>([
    ['no cloud', { setup: 'none', provider: null, view: view('disabled') }, 'Synchronization is off', 'connect'],
    ['a disconnected cloud', { setup: 'inactive', view: view('disabled') }, 'Synchronization is off', 'connect'],
    ['a failed verification', { setup: 'failed', view: view('disabled') }, 'Dropbox isn’t connected', 'connect'],
    ['no credential', { setup: 'needs-authorization', view: view('needs authorization') }, 'Sign in again', 'sign-in'],
    ['a refused credential', { view: view('needs authorization') }, 'Sign in again', 'sign-in'],
    ['no approval', { setup: 'needs-approval', view: view('disabled') }, 'Your approval is needed', 'approve'],
    ['a cloud with another history', { view: view('error', 'cloud-restarted') }, 'The cloud was started over', 'rejoin'],
    ['no secure storage', { setup: 'secure-storage-unavailable', view: view('disabled') }, 'Synchronization isn’t available', null],
    ['a run', { view: view('synchronizing') }, 'Synchronizing', null],
    ['no network', { view: view('offline', 'offline') }, 'Dropbox can’t be reached', null],
    ['another device at the same time', { view: view('conflict', 'journal-contention') }, 'The cloud changed meanwhile', null],
    ['any other failure', { view: view('error', 'capture-budget') }, 'Synchronization didn’t work', null],
    ['settings that cannot be read', { setup: null, unreadable: true, view: view('disabled') }, syncStrings.statusUnavailable, null],
    ['the preview', { setup: null, view: view('disabled') }, 'Synchronization is off', null],
  ])('%s: one sentence and at most one thing to do', (_label, input, title, action) => {
    expect(overview(input)).toMatchObject({ title, action });
  });

  it('counts the choices, but tells a failure or a run first', () => {
    expect(overview({ choices: 1 })).toMatchObject({ title: 'One choice for you', text: 'Every version is kept until you choose.', action: null });
    expect(overview({ choices: 3 }).title).toBe('3 choices for you');
    expect(overview({ choices: 1, view: view('synchronizing') }).title).toBe('Synchronizing');
    expect(overview({ choices: 1, view: view('offline', 'offline') }).title).toBe('Dropbox can’t be reached');
  });

  it('says that a cancellation is under way', () => {
    expect(overview({ view: view('synchronizing', null, 'cancel-pending') }).text).toBe(syncStrings.cancelPending);
  });

  it('keeps the words of the protocol out of every sentence', () => {
    const plain = [syncStrings.overview, syncStrings.facts].flatMap((group) => Object.values(group)).filter((v) => typeof v === 'string');
    expect(plain.join(' ')).not.toMatch(/journal|provider|capture|revision|materializ/i);
  });
});

describe('sync facts', () => {
  const input = { provider: 'dropbox', lastSuccess: success, unsent: 'none', running: false, captured: 0, cloud: { books: 9, notOnDevice: 2 } } as const;
  const lines = (extra: object = {}) => syncFacts({ ...input, ...extra }, NOW, 'en-GB').map(({ label, value }) => `${label}: ${value}`);

  it('lists when, where, the books and what is left to send', () => {
    expect(lines()).toEqual(['Last time: today at 14:12', 'Service: Dropbox', 'Books in the cloud: 9', 'Not on this device: 2', 'Changes to send: none']);
  });

  it('leaves out what is not known', () => {
    expect(lines({ provider: null })).toEqual([]);
    expect(lines({ lastSuccess: null, unsent: 'unknown', cloud: { books: 0, notOnDevice: 0 } })).toEqual(['Last time: never', 'Service: Dropbox']);
    expect(lines({ unsent: 'waiting' }).at(-1)).toBe('Changes to send: waiting');
  });

  it('shows the progress of a run instead', () => {
    expect(lines({ running: true, captured: 4 })).toEqual(['Service: Dropbox', 'Changes processed: 4', 'Time before: today at 14:12']);
  });

  it('reads the last time inside a sentence', () => {
    expect(lastTime(null, NOW, 'en-GB')).toBeNull();
    expect(lastTime(success, NOW, 'en-GB')).toBe('today at 14:12');
  });
});
