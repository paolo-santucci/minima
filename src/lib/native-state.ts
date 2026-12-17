/* SPDX-License-Identifier: MPL-2.0 */
import { isTauri } from '@tauri-apps/api/core';
import type { ReadingState } from './model';
import type { WriteLeasedStateRequest } from './sync/materialization-contract';
import { nativeMaterializationIpc } from './sync/native-repository';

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
