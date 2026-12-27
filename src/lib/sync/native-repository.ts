/* SPDX-License-Identifier: MPL-2.0 */
import { invoke, isTauri } from '@tauri-apps/api/core';
import type { ReadingState } from '../model';
import type {
  AcquireLeaseRequest,
  AdoptRequest,
  AnnotationRequest,
  CatalogReply,
  EvictRequest,
  InstallRequest,
  LeaseReply,
  Outcome,
  ProjectRequest,
  PublicationResult,
  ReadBookRequest,
  ReleaseLeaseRequest,
  ReleaseReply,
  RemoveRequest,
  RestoreRequest,
  VerifyRequest,
  WriteLeasedStateReply,
  WriteLeasedStateRequest,
} from './materialization-contract';
import {
  ContractError,
  decodeCatalogReply,
  decodeLeaseReply,
  decodeOutcome,
  decodePublicationResult,
  decodeReadingState,
  decodeReleaseReply,
  decodeWriteLeasedStateReply,
  encodeAcquireLeaseRequest,
  encodeAdoptRequest,
  encodeAnnotationRequest,
  encodeEvictRequest,
  encodeInstallRequest,
  encodeProjectRequest,
  encodeReadBookRequest,
  encodeReleaseLeaseRequest,
  encodeRemoveRequest,
  encodeRestoreRequest,
  encodeVerifyRequest,
  encodeWriteLeasedStateRequest,
} from './materialization-contract';
import { encodeBinary } from './native-http';
import { MAX_PUBLICATION_BYTES } from './publications';
import {
  PersistentJournalRepository,
  type HighlightClearReply,
  type LibraryReplacementReply,
  type PendingSnapshot,
  type StorageSnapshot,
} from './persistent';
import { syncFailure, syncRejection } from './provider-session';

/** Runtime decoder for one journal-store reply; `null` rejects the shape. */
type Decoder<T> = (value: unknown) => T | null;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function decodeBoolean(value: unknown): boolean | null {
  return typeof value === 'boolean' ? value : null;
}

function decodePending(value: unknown): PendingSnapshot | null {
  if (!isRecord(value)) return null;
  const { sequence, kind, bookId, payload, capturedAt } = value;
  if (typeof sequence !== 'number' || !Number.isSafeInteger(sequence) || sequence <= 0) {
    return null;
  }
  if (kind !== 'book' && kind !== 'state') return null;
  if (typeof bookId !== 'string' || typeof payload !== 'string' || typeof capturedAt !== 'string') {
    return null;
  }
  return { sequence, kind, bookId, payload, capturedAt };
}

function decodeSnapshot(value: unknown): StorageSnapshot | null {
  if (!isRecord(value)) return null;
  const { revision, document, pending } = value;
  if (typeof revision !== 'number' || !Number.isSafeInteger(revision) || revision < 0) {
    return null;
  }
  if (document !== null) {
    if (typeof document !== 'string') return null;
    try {
      const parsed: unknown = JSON.parse(document);
      if (!isRecord(parsed)) return null;
    } catch {
      return null;
    }
  }
  const snapshot = pending === null ? null : decodePending(pending);
  if (snapshot === null && pending !== null) return null;
  return { revision, document, pending: snapshot };
}

function decodeClearReply(value: unknown): HighlightClearReply | null {
  if (!isRecord(value)) return null;
  const { outcome, revision, reason } = value;
  if (outcome === 'applied') {
    return typeof revision === 'number' && Number.isSafeInteger(revision) && revision >= 0
      ? { outcome, revision }
      : null;
  }
  if (outcome !== 'deferred') return null;
  return reason === 'stale-revision' || reason === 'local-divergence' || reason === 'contention'
    ? { outcome, reason }
    : null;
}

const REPLACEMENT_DEFERRALS = ['stale-revision','pending-capture','local-divergence','reader-busy','contention'] as const;

function decodeReplacementReply(value: unknown): LibraryReplacementReply | null {
  if (!isRecord(value)) return null;
  const { outcome, revision } = value;
  if (outcome === 'applied') {
    return typeof revision === 'number' && Number.isSafeInteger(revision) && revision > 0
      ? { outcome, revision }
      : null;
  }
  const reason = REPLACEMENT_DEFERRALS.find(known => known === value.reason);
  return outcome === 'deferred' && reason ? { outcome, reason } : null;
}

/**
 * Invokes one journal-store command and validates both directions of the
 * boundary. A native `{code, message}` rejection is preserved as a typed error;
 * any other rejection or an undecodable success shape becomes the fixed
 * `storage-error`, so a raw database string, path or provider text never
 * reaches a caller.
 */
async function storeCommand<T>(
  command: string,
  args: Record<string, unknown>,
  decode: Decoder<T>,
): Promise<T> {
  let value: unknown;
  try {
    value = await invoke<unknown>(command, args);
  } catch (error) {
    throw syncRejection(error, 'storage-error');
  }
  const decoded = decode(value);
  if (decoded === null) throw syncFailure('storage-error');
  return decoded;
}

/**
 * Validates a request through the shared contract before crossing IPC. The
 * contract's fixed copy is preserved; structural failures map to the closed
 * `invalid-request` code while a structurally valid journal-limit failure
 * keeps its distinct fixed error.
 */
function requestArgs<T>(encode: (value: unknown) => { input: T }, value: unknown): { input: T } {
  try {
    return encode(value);
  } catch (error) {
    if (error instanceof ContractError) {
      if (error.code === 'journal-limit') throw error;
      throw syncFailure(error.code);
    }
    throw syncFailure('invalid-request');
  }
}

async function invokeChecked(
  command: string,
  args: Record<string, unknown>,
): Promise<unknown> {
  try {
    return await invoke<unknown>(command, args);
  } catch (error) {
    throw syncRejection(error, 'storage-error');
  }
}

function decodeChecked<T>(decode: (value: unknown) => T, value: unknown): T {
  try {
    return decode(value);
  } catch {
    throw syncFailure('storage-error');
  }
}

/**
 * Invokes one additive materialization command and decodes its closed reply.
 * No native failure falls back to IndexedDB or an older command; malformed
 * replies and unknown variants become the fixed `storage-error`.
 */
async function outcomeCommand(
  command: string,
  encode: (value: unknown) => { input: unknown },
  input: unknown,
): Promise<Outcome> {
  const args = requestArgs(encode, input);
  return decodeChecked(decodeOutcome, await invokeChecked(command, args));
}

/** Runtime-validated typed adapters for the additive §5.1 command surface. */
export interface NativeMaterializationIpc {
  acquireBookLease(input: AcquireLeaseRequest): Promise<LeaseReply>;
  releaseBookLease(input: ReleaseLeaseRequest): Promise<ReleaseReply>;
  writeLeasedReadingState(input: WriteLeasedStateRequest): Promise<WriteLeasedStateReply>;
  readPublicationV2(input: ReadBookRequest): Promise<ArrayBuffer>;
  readReadingStateV2(input: ReadBookRequest): Promise<ReadingState | null>;
  listMaterializationCatalog(): Promise<CatalogReply>;
  applySyncPublication(input: ProjectRequest): Promise<PublicationResult>;
  resolveSyncAnnotation(input: AnnotationRequest): Promise<Outcome>;
  installSyncContent(input: InstallRequest): Promise<Outcome>;
  redownloadSyncContent(input: InstallRequest): Promise<Outcome>;
  verifySyncRecoverability(input: VerifyRequest): Promise<Outcome>;
  evictSyncContent(input: EvictRequest): Promise<Outcome>;
  removeSyncPublication(input: RemoveRequest): Promise<Outcome>;
  restoreSyncPublication(input: RestoreRequest): Promise<Outcome>;
  adoptSyncResume(input: AdoptRequest): Promise<Outcome>;
}

/**
 * Native-only materialization IPC adapter. Returns `undefined` in browser
 * preview so callers cannot dispatch an additive command without a native host.
 */
export function nativeMaterializationIpc(): NativeMaterializationIpc | undefined {
  if (!isTauri()) return undefined;
  return {
    acquireBookLease: async input =>
      decodeChecked(
        decodeLeaseReply,
        await invokeChecked('acquire_book_lease', requestArgs(encodeAcquireLeaseRequest, input)),
      ),
    releaseBookLease: async input =>
      decodeChecked(
        decodeReleaseReply,
        await invokeChecked('release_book_lease', requestArgs(encodeReleaseLeaseRequest, input)),
      ),
    writeLeasedReadingState: async input =>
      decodeChecked(
        decodeWriteLeasedStateReply,
        await invokeChecked(
          'write_leased_reading_state',
          requestArgs(encodeWriteLeasedStateRequest, input),
        ),
      ),
    readPublicationV2: async input => {
      const args = requestArgs(encodeReadBookRequest, input);
      const value = await invokeChecked('read_publication_v2', args);
      if (
        !(value instanceof ArrayBuffer) ||
        value.byteLength <= 0 ||
        value.byteLength > MAX_PUBLICATION_BYTES
      ) {
        throw syncFailure('storage-error');
      }
      return value;
    },
    readReadingStateV2: async input => {
      const args = requestArgs(encodeReadBookRequest, input);
      const value = await invokeChecked('read_reading_state_v2', args);
      if (value === null) return null;
      return decodeChecked(decodeReadingState, value);
    },
    listMaterializationCatalog: async () =>
      decodeChecked(
        decodeCatalogReply,
        await invokeChecked('list_materialization_catalog', { input: {} }),
      ),
    applySyncPublication: async input =>
      decodeChecked(
        decodePublicationResult,
        await invokeChecked('apply_sync_publication', requestArgs(encodeProjectRequest, input)),
      ),
    resolveSyncAnnotation: input =>
      outcomeCommand('resolve_sync_annotation', encodeAnnotationRequest, input),
    installSyncContent: input =>
      outcomeCommand('install_sync_content', encodeInstallRequest, input),
    redownloadSyncContent: input =>
      outcomeCommand('redownload_sync_content', encodeInstallRequest, input),
    verifySyncRecoverability: input =>
      outcomeCommand('verify_sync_recoverability', encodeVerifyRequest, input),
    evictSyncContent: input => outcomeCommand('evict_sync_content', encodeEvictRequest, input),
    removeSyncPublication: input =>
      outcomeCommand('remove_sync_publication', encodeRemoveRequest, input),
    restoreSyncPublication: input =>
      outcomeCommand('restore_sync_publication', encodeRestoreRequest, input),
    adoptSyncResume: input => outcomeCommand('adopt_sync_resume', encodeAdoptRequest, input),
  };
}

/** Native-only; browser preview remains local and does not stage cloud changes. */
export function nativeJournalRepository(): PersistentJournalRepository | undefined {
  if (!isTauri()) return undefined;
  return new PersistentJournalRepository({
    insertBook: (revision,document,next,bytes) => storeCommand('insert_sync_book',{
      revision,document,next,encoded:encodeBinary(bytes),
    },decodeBoolean),
    resolveBookConflict: (revision,document,expected,next,selectedId) => storeCommand('resolve_sync_book_conflict',{
      revision,document,expected,next,selectedId,
    },decodeBoolean),
    resolveRemoteBookConflict: (revision,document,bookId,candidateId,selectedId,choice) => storeCommand('resolve_sync_remote_book_conflict',{
      revision,document,bookId,candidateId,selectedId,choice,
    },decodeBoolean),
    applyBookMetadata: (revision,document,expected,next) => storeCommand('apply_sync_book_metadata',{
      revision,document,expected,next,
    },decodeBoolean),
    applyHighlights: (revision,document,expected,next) => storeCommand('apply_sync_highlights',{
      revision,document,expected,next,
    },decodeBoolean),
    clearHighlights: ({leaseId,bookId,revision,expected,document,tombstones}) => storeCommand('clear_book_highlights',{
      input:{leaseId,bookId,revision,expected,document,tombstones},
    },decodeClearReply),
    replaceLibrary: ({revision,document,keep,source}) => storeCommand('replace_sync_library',{
      input:{revision,document,keep:[...keep],source},
    },decodeReplacementReply),
    read: includePending => storeCommand('read_sync_snapshot',{includePending},decodeSnapshot),
    commit: (revision,document,acknowledge) => storeCommand('commit_sync_snapshot',{
      revision,document,acknowledge:acknowledge ?? null,
    },decodeBoolean),
  });
}
