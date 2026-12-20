/* SPDX-License-Identifier: MPL-2.0 */
import { invoke, isTauri } from '@tauri-apps/api/core';
import type { ReadingState } from './model';
import type { LocalReading } from './reading-marks';
import type { WriteLeasedStateRequest } from './sync/materialization-contract';
import { nativeMaterializationIpc } from './sync/native-repository';
import { syncFailure, syncRejection } from './sync/provider-session';

/** Native-only state adapter: v2 reads and typed leased writes. */
export interface NativeStateRepository {
  /** Reads through `read_reading_state_v2`; undefined means no persisted row. */
  getV2(id: string): Promise<ReadingState | undefined>;
  /** Writes through `write_leased_reading_state` with a native reader lease. */
  saveLeased(state: ReadingState, leaseId: string): Promise<void>;
}

/**
 * Builds the native adapter, or returns undefined outside the Tauri shell. Both
 * operations delegate to the materialization IPC, which validates requests and
 * replies and rejects with sanitized typed errors.
 */
export function nativeStateRepository(): NativeStateRepository | undefined {
  if (!isTauri()) return undefined;
  const materialization = nativeMaterializationIpc();
  if (!materialization) return undefined;
  return {
    getV2: async id => (await materialization.readReadingStateV2({ bookId: id })) ?? undefined,
    saveLeased: async (state, leaseId) => {
      const request: WriteLeasedStateRequest = { leaseId, state };
      await materialization.writeLeasedReadingState(request);
    },
  };
}

function decodeReading(value: unknown): LocalReading {
  if (typeof value !== 'object' || value === null) throw syncFailure('storage-error');
  const { bookId, positioned, fraction, highlights } = value as Record<string, unknown>;
  if (typeof bookId !== 'string' || !/^[a-f0-9]{64}$/.test(bookId) ||
      typeof positioned !== 'boolean' ||
      !(fraction === null || (typeof fraction === 'number' && fraction >= 0 && fraction <= 1)) ||
      typeof highlights !== 'number' || !Number.isSafeInteger(highlights) || highlights < 0) {
    throw syncFailure('storage-error');
  }
  return { bookId, positioned, fraction, highlights };
}

/**
 * The `list_reading_marks` adapter: one summary per listed book with a reading state, or
 * undefined outside the Tauri shell. Rejects with a sanitized typed error on a native
 * failure or a malformed reply.
 */
export function nativeReadingMarks(): (() => Promise<LocalReading[]>) | undefined {
  if (!isTauri()) return undefined;
  return async () => {
    let reply: unknown;
    try {
      reply = await invoke<unknown>('list_reading_marks', {});
    } catch (error) {
      throw syncRejection(error, 'storage-error');
    }
    const items = (reply as { items?: unknown } | null)?.items;
    if (!Array.isArray(items)) throw syncFailure('storage-error');
    return items.map(decodeReading);
  };
}
