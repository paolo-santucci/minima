/* SPDX-License-Identifier: MPL-2.0 */
import { invoke, isTauri } from '@tauri-apps/api/core';
import type { ReadingState } from './model';
import type { MigratableStateRepository } from './state-repository';

export function nativeStateRepository(): MigratableStateRepository | undefined {
  if (!isTauri()) return undefined;
  return {
    get: async id => (await invoke<ReadingState | null>('read_reading_state', { id })) ?? undefined,
    save: state => invoke<void>('write_reading_state', { state }),
    importIfMissing: state => invoke<ReadingState>('migrate_reading_state', { state }),
  };
}
