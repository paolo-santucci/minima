/* SPDX-License-Identifier: MPL-2.0 */
import { invoke, isTauri } from '@tauri-apps/api/core';
import { PersistentJournalRepository, type StorageSnapshot } from './persistent';

/** Native-only; browser preview remains local and does not stage cloud changes. */
export function nativeJournalRepository(): PersistentJournalRepository | undefined {
  if (!isTauri()) return undefined;
  return new PersistentJournalRepository({
    read: includePending => invoke<StorageSnapshot>('read_sync_snapshot',{includePending}),
    commit: (revision,document,acknowledge) => invoke<boolean>('commit_sync_snapshot',{
      revision,document,acknowledge:acknowledge ?? null,
    }),
  });
}
