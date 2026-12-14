/* SPDX-License-Identifier: MPL-2.0 */
import type { BookMetadata } from '../model';
import type { NativeBookLeasePort, ReaderSessionGate } from './inactive-highlights';
import type { BookProjection } from './book-materialization';
import type {
  CatalogDownloadSelection,
  CatalogTransferSelection,
} from './catalog-availability';
import {
  sameBookMetadata,
  type Expected,
  type InstallRequest,
  type Outcome,
  type RefusedReason,
} from './materialization-contract';
import { MAX_PUBLICATION_BYTES, verifyPublication } from './publications';

interface Catalog {
  getMetadata(id: string): Promise<BookMetadata | undefined>;
}
interface SelectedBookRepository {
  downloadBook(id: string, read: (id: string) => Promise<ArrayBuffer | null>, selection?: CatalogDownloadSelection): Promise<BookProjection | null>;
}

/** Native install/redownload dispatch surface used by an explicit transfer. */
export interface SelectedBookTransferPort {
  installSyncContent(input: InstallRequest): Promise<Outcome>;
  redownloadSyncContent(input: InstallRequest): Promise<Outcome>;
}

/** Native lease and transfer adapters for explicit M4 transfers. */
export interface SelectedBookMaterializerOptions {
  leases?: NativeBookLeasePort;
  transfer?: SelectedBookTransferPort;
  /** Metadata of every retained, non-removed publication, including evicted
   * rows whose bytes are absent. Required by redownload. */
  retained?: Catalog;
}

/** Application-owned flow generation and cancellation check. */
export interface TransferFlowControl {
  generation(): number;
  isCurrent(generation: number): boolean;
}

/** Explicit confirmed transfer bound to its reviewed revision, head and rows. */
export interface SelectedBookTransferConfirmation {
  selection: CatalogTransferSelection;
  expected: Expected;
  flow: TransferFlowControl;
  /** Aborts a pending body read when the flow is dismissed. */
  signal?: AbortSignal;
}

export type SelectedTransferResult =
  | {status:'already-local'; book:BookMetadata}
  | {status:'outcome'; outcome:Outcome; leaseReleaseFailed?: true};

export type SelectedBookResult =
  | {status:'already-local'; book:BookMetadata}
  | {status:'deferred'; reason:'book-busy' | 'storage-contention'}
  | {status:'projected'; projection:BookProjection};

const FINGERPRINT = /^[a-f0-9]{64}$/;

function outcome(value: Outcome): Extract<SelectedTransferResult, {status:'outcome'}> {
  return {status:'outcome',outcome:value};
}

function readFailureReason(error: unknown): RefusedReason {
  const code = typeof error === 'object' && error !== null
    ? (error as {code?: unknown}).code
    : undefined;
  if (code === 'offline') return 'offline';
  if (code === 'cancelled') return 'cancelled';
  return 'unavailable';
}

function encodeBase64(bytes: ArrayBuffer): string {
  const view = new Uint8Array(bytes);
  // Divisible by three so chunks concatenate without intermediate padding.
  const chunkSize = 24 * 1024;
  const parts: string[] = [];
  for (let index = 0; index < view.length; index += chunkSize) {
    parts.push(btoa(String.fromCharCode(...view.subarray(index,index + chunkSize))));
  }
  return parts.join('');
}

/** Explicit per-book selection only. Resolve local and legacy catalog entries
 * before invoking the guarded remote download. The shared in-process lease
 * prevents overlapping selection/reader work; native CAS protects against
 * concurrent imports and journal edits across processes. */
export class SelectedBookMaterializer {
  constructor(private gate: ReaderSessionGate, private catalog: Catalog,
    private journal: SelectedBookRepository,
    private read: (id: string, signal?: AbortSignal) => Promise<ArrayBuffer | null>,
    private options: SelectedBookMaterializerOptions = {}) {}

  async download(id: string, selection?: CatalogDownloadSelection): Promise<SelectedBookResult> {
    if (!FINGERPRINT.test(id)) throw new Error('Invalid publication identity');
    const release = this.gate.tryAcquire(id);
    if (!release) return {status:'deferred',reason:'book-busy'};
    try {
      const local = await this.catalog.getMetadata(id);
      if (local) return {status:'already-local',book:local};
      const projection = await (selection
        ? this.journal.downloadBook(id,this.read,selection)
        : this.journal.downloadBook(id,this.read));
      return projection === null
        ? {status:'deferred',reason:'storage-contention'}
        : {status:'projected',projection};
    } finally {
      release();
    }
  }

  /** Execute one explicitly confirmed initial install or redownload. The
   * mutation lease is acquired before any canonical read or transfer and held
   * until native settlement. Preflight runs outside write transactions; the
   * body is read at most once and never retried. A cancellation observed
   * before dispatch refuses without changing state; cancellation after the
   * synchronous native dispatch cannot revoke a committed outcome. */
  async transfer(
    confirmation: SelectedBookTransferConfirmation,
  ): Promise<SelectedTransferResult> {
    const { selection, expected, flow, signal } = confirmation;
    const id = selection.bookId;
    if (!FINGERPRINT.test(id)) throw new Error('Invalid publication identity');
    const { leases, transfer, retained } = this.options;
    if (!leases || !transfer || !retained) throw new Error('Native transfer unavailable');
    const generation = flow.generation();
    const access = await this.gate.acquire(id,'mutation',leases);
    if (access.kind === 'deferred') {
      return outcome({kind:'deferred',reason:access.reason});
    }
    let committed: Extract<SelectedTransferResult, {status:'outcome'}> | undefined;
    try {
      if (expected.removed) return outcome({kind:'refused',reason:'removed'});
      if (expected.content?.kind === 'present') {
        return outcome({kind:'refused',reason:'already-present'});
      }
      // An evicted publication is retained metadata without bytes, which the
      // openable library omits.
      const local = selection.kind === 'redownload'
        ? await retained.getMetadata(id)
        : await this.catalog.getMetadata(id);
      if (!flow.isCurrent(generation)) {
        return outcome({kind:'refused',reason:'cancelled'});
      }
      if (selection.kind === 'download') {
        if (local) return {status:'already-local',book:local};
      } else if (selection.kind === 'redownload') {
        if (!local || expected.metadata === null) {
          return outcome({kind:'refused',reason:'invalid-selection'});
        }
        if (!sameBookMetadata(local,expected.metadata)) {
          return outcome({kind:'deferred',reason:'local-divergence'});
        }
      } else {
        return outcome({kind:'refused',reason:'invalid-selection'});
      }

      let bytes: ArrayBuffer | null;
      try {
        bytes = await this.read(id,signal);
      } catch (error) {
        return outcome({kind:'refused',reason:readFailureReason(error)});
      }
      if (!flow.isCurrent(generation)) {
        return outcome({kind:'refused',reason:'cancelled'});
      }
      if (bytes === null) {
        return outcome({kind:'refused',reason:'unavailable'});
      }
      if (bytes.byteLength <= 0 || bytes.byteLength > MAX_PUBLICATION_BYTES) {
        return outcome({kind:'refused',reason:'unsupported-content'});
      }
      try {
        await verifyPublication(id,bytes);
      } catch {
        if (!flow.isCurrent(generation)) {
          return outcome({kind:'refused',reason:'cancelled'});
        }
        return outcome({kind:'refused',reason:'unsupported-content'});
      }
      if (!flow.isCurrent(generation)) {
        return outcome({kind:'refused',reason:'cancelled'});
      }

      const leaseId = access.lease.leaseId;
      if (leaseId === undefined) throw new Error('Native mutation lease unavailable');
      const request: InstallRequest = {
        bookId:id,
        revision:selection.revision,
        expected,
        leaseId,
        bookHeadId:selection.operationId,
        encoded:encodeBase64(bytes),
      };
      const result = selection.kind === 'download'
        ? await transfer.installSyncContent(request)
        : await transfer.redownloadSyncContent(request);
      const settled = outcome(result);
      if (result.kind === 'applied') committed = settled;
      return settled;
    } finally {
      try {
        await access.lease.release();
      } catch (error) {
        // A failed release cannot revoke a committed install; report both.
        if (!committed) throw error;
        committed.leaseReleaseFailed = true;
      }
    }
  }
}
