/* SPDX-License-Identifier: MPL-2.0 */
/**
 * Pins the IPC arguments the native adapter sends for the 15 M4 commands. The
 * same fixture file drives the registered Rust handlers in `src-tauri/src/lib.rs`,
 * so a wire-shape change on either side fails one of the two suites.
 */
import { describe, expect, it, vi } from 'vitest';
import fixtures from '../../../src-tauri/src/m4_wire_fixtures.json';
import { nativeMaterializationIpc, type NativeMaterializationIpc } from './native-repository';

const invoke = vi.hoisted(() => vi.fn());
vi.mock('@tauri-apps/api/core', () => ({ invoke, isTauri: () => true }));

const ADAPTERS: Record<keyof typeof fixtures, keyof NativeMaterializationIpc> = {
  acquire_book_lease: 'acquireBookLease',
  release_book_lease: 'releaseBookLease',
  write_leased_reading_state: 'writeLeasedReadingState',
  read_publication_v2: 'readPublicationV2',
  read_reading_state_v2: 'readReadingStateV2',
  list_materialization_catalog: 'listMaterializationCatalog',
  apply_sync_publication: 'applySyncPublication',
  resolve_sync_annotation: 'resolveSyncAnnotation',
  install_sync_content: 'installSyncContent',
  redownload_sync_content: 'redownloadSyncContent',
  verify_sync_recoverability: 'verifySyncRecoverability',
  evict_sync_content: 'evictSyncContent',
  remove_sync_publication: 'removeSyncPublication',
  restore_sync_publication: 'restoreSyncPublication',
  adopt_sync_resume: 'adoptSyncResume',
};

describe('M4 native wire shape', () => {
  it.each(Object.entries(ADAPTERS))('%s sends the shared fixture', async (command, method) => {
    // The reply is irrelevant here; rejecting keeps the test on the request.
    invoke.mockReset().mockRejectedValue(new Error('unused'));
    const ipc = nativeMaterializationIpc();
    if (!ipc) throw new Error('native adapter unavailable');
    const fixture = fixtures[command as keyof typeof fixtures];

    const call = ipc[method] as (input: unknown) => Promise<unknown>;
    await expect(call(fixture.input)).rejects.toBeDefined();

    expect(invoke.mock.calls).toEqual([[command, fixture]]);
  });
});
