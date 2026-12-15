/* SPDX-License-Identifier: MPL-2.0 */
import { invoke, isTauri } from '@tauri-apps/api/core';
import type { ReadingState } from './model';
import type { MigratableStateRepository } from './state-repository';
import { decodeReadingState, type WriteLeasedStateRequest } from './sync/materialization-contract';
import { nativeMaterializationIpc } from './sync/native-repository';
import { syncFailure, syncRejection } from './sync/provider-session';

/** Native state adapter with additive M4 v2 reads and typed leased writes. */
export interface NativeStateRepository extends MigratableStateRepository {
  /** Reads state through `read_reading_state_v2`; null means no persisted row. */
  getV2(id: string): Promise<ReadingState | undefined>;
  /** Writes through `write_leased_reading_state` with a native reader lease. */
  saveLeased(state: ReadingState, leaseId: string): Promise<void>;
}

function validateStateRequest(state: ReadingState): void {
  try {
    decodeReadingState(state);
  } catch {
    throw syncFailure('invalid-request');
  }
}

function decodeStateResponse(value: unknown): ReadingState {
  try {
    return decodeReadingState(value);
  } catch {
    throw syncFailure('storage-error');
  }
}

async function getLegacyState(id: string): Promise<ReadingState | undefined> {
  let value: unknown;
  try {
    value = await invoke<unknown>('read_reading_state', { id });
  } catch (error) {
    throw syncRejection(error, 'storage-error');
  }
  return value === null ? undefined : decodeStateResponse(value);
}

async function saveLegacyState(state: ReadingState): Promise<void> {
  validateStateRequest(state);
  let value: unknown;
  try {
    value = await invoke<unknown>('write_reading_state', { state });
  } catch (error) {
    throw syncRejection(error, 'storage-error');
  }
  if (value !== null && value !== undefined) throw syncFailure('storage-error');
}

async function migrateLegacyState(state: ReadingState): Promise<ReadingState> {
  validateStateRequest(state);
  let value: unknown;
  try {
    value = await invoke<unknown>('migrate_reading_state', { state });
  } catch (error) {
    throw syncRejection(error, 'storage-error');
  }
  return decodeStateResponse(value);
}

/**
 * Native-only state adapter. The optional reader lease selects the M4 typed
 * leased write for `save`; without it the existing M3 whole-state command is
 * preserved for legacy composition. M4 composition uses `getV2`/`saveLeased`.
 */
export function nativeStateRepository(leaseId?: string): NativeStateRepository | undefined {
  if (!isTauri()) return undefined;
  const materialization = nativeMaterializationIpc();
  if (!materialization) return undefined;
  const saveLeased = async (state: ReadingState, lease: string): Promise<void> => {
    const request: WriteLeasedStateRequest = { leaseId: lease, state };
    await materialization.writeLeasedReadingState(request);
  };
  return {
    get: getLegacyState,
    getV2: async id => (await materialization.readReadingStateV2({ bookId: id })) ?? undefined,
    save: state =>
      leaseId === undefined ? saveLegacyState(state) : saveLeased(state, leaseId),
    saveLeased,
    importIfMissing: migrateLegacyState,
  };
}
