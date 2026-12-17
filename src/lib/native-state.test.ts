/* SPDX-License-Identifier: MPL-2.0 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { ReadingState } from './model';
import { messageFor } from './sync/settings';

const host = vi.hoisted(() => ({
  invoke: vi.fn<(command: string, args?: Record<string, unknown>) => Promise<unknown>>(),
  isTauri: vi.fn<() => boolean>(),
}));
vi.mock('@tauri-apps/api/core', () => ({ invoke: host.invoke, isTauri: host.isTauri }));

import { nativeStateRepository } from './native-state';

const BOOK = 'a'.repeat(64);
const LEASE_ID = '11111111-1111-4111-8111-111111111111';
const SENTINEL = 'SENTINEL SELECT * FROM reading_states /home/private/note.epub private note';

const state: ReadingState = {
  id: BOOK,
  cfi: 'epubcfi(/6/4)',
  highlights: [
    {
      id: '22222222-2222-4222-8222-222222222222',
      cfi: 'epubcfi(/6/4!/4/2/1:0)',
      section: 1,
      chapter: 'Chapter One',
      offset: 12,
      text: 'A quoted passage.',
      note: 'A private note.',
      createdAt: '2026-12-13T10:00:00Z',
    },
  ],
  wordsPerMinute: 225,
};

function repository() {
  const created = nativeStateRepository();
  if (!created) throw new Error('native state repository unavailable');
  return created;
}

function idbSpy() {
  const open = vi.fn(() => {
    throw new Error('IndexedDB must not be accessed');
  });
  vi.stubGlobal('indexedDB', { open });
  return open;
}

async function rejection(promise: Promise<unknown>): Promise<Record<string, unknown>> {
  try {
    await promise;
  } catch (error) {
    if (typeof error === 'object' && error !== null) return error as Record<string, unknown>;
    throw new Error('rejection is not a typed error');
  }
  throw new Error('expected a rejection');
}

function assertSanitized(error: Record<string, unknown>, code: string): void {
  expect(error.code).toBe(code);
  expect(error.message).toBe(messageFor(code));
  expect(String(error.message)).not.toContain('SENTINEL');
}

beforeEach(() => {
  host.invoke.mockReset();
  host.isTauri.mockReset().mockReturnValue(true);
  vi.unstubAllGlobals();
});

describe('native state repository adapter', () => {
  it('is unavailable in browser preview without touching native or IndexedDB', () => {
    host.isTauri.mockReturnValue(false);
    const open = idbSpy();
    expect(nativeStateRepository()).toBeUndefined();
    expect(host.invoke).not.toHaveBeenCalled();
    expect(open).not.toHaveBeenCalled();
  });

  it('exposes only the v2 read and the leased write', async () => {
    const repo = repository();
    expect(Object.keys(repo).sort()).toEqual(['getV2', 'saveLeased']);

    host.invoke.mockResolvedValueOnce(null).mockResolvedValueOnce({ saved: true });
    await repo.getV2(BOOK);
    await repo.saveLeased(state, LEASE_ID);
    expect(host.invoke.mock.calls.map(([command]) => command)).toEqual([
      'read_reading_state_v2',
      'write_leased_reading_state',
    ]);
  });

  it('reads nullable state through the v2 command and {input} envelope', async () => {
    const open = idbSpy();
    const repo = repository();

    host.invoke.mockResolvedValueOnce(null);
    expect(await repo.getV2(BOOK)).toBeUndefined();
    expect(host.invoke).toHaveBeenLastCalledWith('read_reading_state_v2', {
      input: { bookId: BOOK },
    });

    host.invoke.mockResolvedValueOnce(state);
    expect(await repo.getV2(BOOK)).toEqual(state);

    host.invoke.mockResolvedValueOnce({ ...state, note: SENTINEL, cfi: 7 });
    assertSanitized(await rejection(repo.getV2(BOOK)), 'storage-error');

    await rejection(repo.getV2(SENTINEL));
    expect(host.invoke).toHaveBeenCalledTimes(3);

    host.invoke.mockRejectedValueOnce({ code: 'invalid-request', message: SENTINEL });
    assertSanitized(await rejection(repo.getV2(BOOK)), 'invalid-request');

    host.invoke.mockRejectedValueOnce({ code: 'unknown', message: SENTINEL });
    assertSanitized(await rejection(repo.getV2(BOOK)), 'storage-error');
    expect(open).not.toHaveBeenCalled();
  });

  it('writes through the typed leased command and validates request and reply', async () => {
    const open = idbSpy();
    const repo = repository();

    host.invoke.mockResolvedValueOnce({ saved: true });
    await repo.saveLeased(state, LEASE_ID);
    expect(host.invoke).toHaveBeenLastCalledWith('write_leased_reading_state', {
      input: { leaseId: LEASE_ID, state },
    });

    host.invoke.mockResolvedValueOnce({ saved: false });
    assertSanitized(await rejection(repo.saveLeased(state, LEASE_ID)), 'storage-error');

    const callsBefore = host.invoke.mock.calls.length;
    await rejection(repo.saveLeased(state, SENTINEL));
    await rejection(repo.saveLeased({ ...state, wordsPerMinute: 9999 }, LEASE_ID));
    expect(host.invoke.mock.calls.length).toBe(callsBefore);

    host.invoke.mockRejectedValueOnce({ code: 'invalid-request', message: SENTINEL });
    assertSanitized(await rejection(repo.saveLeased(state, LEASE_ID)), 'invalid-request');

    host.invoke.mockRejectedValueOnce(SENTINEL);
    assertSanitized(await rejection(repo.saveLeased(state, LEASE_ID)), 'storage-error');
    expect(open).not.toHaveBeenCalled();
  });
});
