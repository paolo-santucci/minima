/* SPDX-License-Identifier: MPL-2.0 */
import { invoke, isTauri } from '@tauri-apps/api/core';
import { encodeBinary } from './native-http';
import { PersistentJournalRepository, type StorageSnapshot } from './persistent';

/** Native-only; browser preview remains local and does not stage cloud changes. */
export function nativeJournalRepository(): PersistentJournalRepository | undefined {
  if (!isTauri()) return undefined;
  return new PersistentJournalRepository({
    insertBook: (revision,document,next,bytes) => invoke<boolean>('insert_sync_book',{
      revision,document,next,encoded:encodeBinary(bytes),
    }),
    resolveBookConflict: (revision,document,expected,next,selectedId) => invoke<boolean>('resolve_sync_book_conflict',{
      revision,document,expected,next,selectedId,
    }),
    resolveRemoteBookConflict: (revision,document,bookId,candidateId,selectedId,choice) => invoke<boolean>('resolve_sync_remote_book_conflict',{
      revision,document,bookId,candidateId,selectedId,choice,
    }),
    applyBookMetadata: (revision,document,expected,next) => invoke<boolean>('apply_sync_book_metadata',{
      revision,document,expected,next,
    }),
    applyHighlights: (revision,document,expected,next) => invoke<boolean>('apply_sync_highlights',{
      revision,document,expected,next,
    }),
    read: includePending => invoke<StorageSnapshot>('read_sync_snapshot',{includePending}),
    commit: (revision,document,acknowledge) => invoke<boolean>('commit_sync_snapshot',{
      revision,document,acknowledge:acknowledge ?? null,
    }),
  });
}
