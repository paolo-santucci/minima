// SPDX-License-Identifier: MPL-2.0
/**
 * The one tapped download (spec section 5.1, FR-13 to FR-20): admission, the order in
 * which a book's copies are tried, the card state with real progress, cancel, the notice
 * of each outcome, the source append and the open that follows.
 *
 * One download at a time, with no queue. Every effect is a port, so this module knows
 * neither Tauri, the journal repository nor Svelte. The admission ticket is released in
 * the `finally` of the run that acquired it; book leases belong to the install ports.
 *
 * A cancel makes the flow stale, so bytes that arrive later are never installed. A book
 * that was nevertheless installed (the cancel lost the race) still gets its source
 * recorded and appears on the shelf, but does not open.
 */
import type { ShelfEntry, ShelfKey } from '../shelf';
import type { DiscoveredDownloadResult } from './discovered-download';
import type { Change } from './journal';
import type { DeferredReason, RefusedReason } from './materialization-contract';
import type { ProviderSession, SyncErrorCode } from './provider-session';
import type {
  DownloadOptions,
  RemoteFileKey,
  RemoteLibraryPort,
  TransferId,
  TransferProgress,
} from './remote-library';
import type { SelectedTransferResult, TransferFlowControl } from './selected-book';

export type CloudCardState =
  | { kind: 'not-on-device' }
  | { kind: 'downloading'; fraction: number | null }
  | { kind: 'failed' };

export type CloudNotice =
  | 'download-cancelled'
  | 'another-downloading'
  | 'offline'
  | 'cannot-download-yet'
  | 'unsupported'
  | 'removed-book'
  | 'admission-busy'
  | { deferred: DeferredReason };

export interface CloudDownloadPorts {
  /** The returned ticket is released by this module on every path. */
  admit(signal: AbortSignal): Promise<{ session: ProviderSession; release(): Promise<void> } | 'sync-off' | 'admission-busy'>;
  remote(session: ProviderSession): Pick<RemoteLibraryPort, 'download' | 'downloadObject' | 'cancelDownload' | 'recordObject'>;
  /** `options` must reach the file read, or the download has no progress and cannot be cancelled. */
  openDiscovered(
    session: ProviderSession,
    file: RemoteFileKey,
    flow: TransferFlowControl,
    expected: string | undefined,
    options: DownloadOptions,
  ): Promise<DiscoveredDownloadResult>;
  installObject(bookId: string, bytes: ArrayBuffer, flow: TransferFlowControl): Promise<SelectedTransferResult>;
  appendSource(change: Change, parents: string[]): Promise<'appended' | 'stale' | 'unchanged'>;
  canOpen(): boolean;
  openBook(bookId: string): void;
  reloadShelf(): Promise<void>;
  notify(notice: CloudNotice): void;
}

type CloudEntry = Extract<ShelfEntry, { origin: 'journal' | 'found' }>;
type Remote = ReturnType<CloudDownloadPorts['remote']>;

const MAX_STALE_RETRIES = 3;

/** How one run ended. `installed` carries no id when the flow did not report one. */
type End =
  | { kind: 'installed'; bookId?: string; locked?: true }
  | { kind: 'notice'; notice: CloudNotice }
  | { kind: 'failed' }
  | { kind: 'cancelled' };

/** A listed row that cannot serve the book; another copy may. */
type RowMiss = { kind: 'row-miss' };

/** Read failures that belong to one listed file; any other rejection ends the whole tap. */
const ONE_FILE_FAILURES: ReadonlySet<unknown> = new Set<SyncErrorCode>(
  ['provider-request-failed', 'timed-out', 'invalid-request', 'invalid-remote-path']);

const CANCELLED: End = { kind: 'cancelled' };
const FAILED: End = { kind: 'failed' };
const notice = (value: CloudNotice): End => ({ kind: 'notice', notice: value });

/** The state of one tap, from admission to its end. */
class Tap {
  private readonly controller = new AbortController();
  fraction: number | null = null;
  /** Whether any byte arrived: separates a tap made offline from a dropped download. */
  received = false;
  /** The transfer native may be running, with the port that can cancel it. */
  transfer: { id: TransferId; remote: Remote } | null = null;
  cancelling: Promise<unknown> = Promise.resolve();

  readonly flow: TransferFlowControl = {
    generation: () => 0,
    isCurrent: generation => generation === 0 && !this.signal.aborted,
  };

  constructor(readonly key: ShelfKey) {}

  get signal(): AbortSignal {
    return this.controller.signal;
  }

  cancel(): void {
    this.controller.abort();
    if (!this.transfer) return;
    // A failed cancel changes nothing here: the stale flow already discards the bytes.
    this.cancelling = this.transfer.remote.cancelDownload(this.transfer.id).catch(() => undefined);
  }

  /** The fraction only grows; a message without a total leaves it as it was. */
  advance({ received, total }: TransferProgress): boolean {
    if (received > 0) this.received = true;
    if (!total) return false;
    const next = Math.min(received / total, 1);
    if (this.fraction !== null && next <= this.fraction) return false;
    this.fraction = next;
    return true;
  }
}

export class CloudDownloads {
  private active: Tap | null = null;
  /** Settles when every started run, cancelled ones included, has ended. */
  private settled: Promise<void> = Promise.resolve();
  private disposed = false;
  private readonly failed = new Set<ShelfKey>();
  private readonly listeners = new Set<() => void>();

  constructor(private readonly ports: CloudDownloadPorts) {}

  /** Starts the download, cancels it when this card is the active one, or says why not. */
  tap(entry: CloudEntry): void {
    if (this.disposed) return;
    if (this.active?.key === entry.key) return this.cancelActive();
    if (entry.origin === 'found' && entry.unsupported) return this.ports.notify('unsupported');
    if (this.active) return this.ports.notify('another-downloading');
    const tap = new Tap(entry.key);
    this.active = tap;
    this.failed.delete(entry.key);
    this.emit();
    // A cancelled run still holds its ticket until it ends, so the next one waits for it.
    // A UI port that throws must not stall the runs queued behind this one.
    this.settled = this.settled.then(() => this.run(tap, entry)).catch(() => undefined);
  }

  state(key: ShelfKey): CloudCardState {
    if (this.active?.key === key) return { kind: 'downloading', fraction: this.active.fraction };
    return this.failed.has(key) ? { kind: 'failed' } : { kind: 'not-on-device' };
  }

  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => { this.listeners.delete(listener); };
  }

  /** Cancels the active transfer and resolves once every run has released what it held. */
  async dispose(): Promise<void> {
    this.disposed = true;
    this.active?.cancel();
    this.active = null;
    await this.settled;
    this.listeners.clear();
  }

  private cancelActive(): void {
    this.active?.cancel();
    this.active = null;
    this.emit();
    this.ports.notify('download-cancelled');
  }

  private emit(): void {
    for (const listener of this.listeners) listener();
  }

  /** A failure of the download is the card's `failed` state, never a rejection. */
  private async run(tap: Tap, entry: CloudEntry): Promise<void> {
    let end: End;
    try {
      end = tap.signal.aborted ? CANCELLED : await this.admitted(tap, entry);
    } catch {
      end = FAILED;
    }
    await this.finish(tap, end);
    await tap.cancelling;
  }

  private async admitted(tap: Tap, entry: CloudEntry): Promise<End> {
    const ticket = await this.ports.admit(tap.signal);
    if (ticket === 'sync-off') return notice('offline');
    if (ticket === 'admission-busy') return notice('admission-busy');
    try {
      if (tap.signal.aborted) return CANCELLED;
      return await this.resolve(tap, ticket.session, entry);
    } finally {
      // A failed release must not undo a finished download; a ticket left held answers
      // the next tap with `admission-busy`.
      await ticket.release().catch(() => undefined);
    }
  }

  /** A found file is its only copy. A journal book tries each listed row, then the minima copy. */
  private async resolve(tap: Tap, session: ProviderSession, entry: CloudEntry): Promise<End> {
    const remote = this.ports.remote(session);
    if (entry.origin === 'found') {
      const { path, revision } = entry.file;
      const end = await this.fromRow(tap, session, remote, { path, revision }, undefined);
      return end.kind === 'row-miss' ? FAILED : end;
    }
    let failed = false;
    for (const row of entry.rows) {
      try {
        const end = await this.fromRow(tap, session, remote, row, entry.bookId);
        if (end.kind !== 'row-miss') return end;
      } catch (error) {
        if (!ONE_FILE_FAILURES.has((error as { code?: unknown }).code)) throw error;
        failed = true;
      }
      if (tap.signal.aborted) return CANCELLED;
    }
    const end = await this.fromObject(tap, remote, entry.bookId);
    // "Can't be downloaded yet" would be wrong while a listed copy only failed this time.
    return failed && end.kind === 'notice' && end.notice === 'cannot-download-yet' ? FAILED : end;
  }

  private async fromRow(
    tap: Tap,
    session: ProviderSession,
    remote: Remote,
    row: RemoteFileKey,
    expected: string | undefined,
  ): Promise<End | RowMiss> {
    const open = () => {
      const { id, onProgress } = this.startTransfer(tap, remote);
      return this.ports.openDiscovered(session, row, tap.flow, expected, { purpose: 'open', transfer: id, onProgress });
    };
    const result = await open();
    switch (result.kind) {
      case 'opened':
        await this.recordSource(tap, result, open);
        return { kind: 'installed', bookId: result.bookId, ...(result.leaseReleaseFailed ? { locked: true as const } : {}) };
      case 'installed-unlinked':
        return { kind: 'installed', bookId: result.bookId };
      // Both follow a committed install; only a journal book's id is known here.
      case 'link-refused':
      case 'source-refused':
        return { kind: 'installed', bookId: expected };
      case 'revision-changed':
      case 'remote-file-gone':
      case 'verification-failed':
        return { kind: 'row-miss' };
      case 'offline':
        return this.offline(tap);
      case 'deferred':
        if (result.reason === 'download-busy') return notice('another-downloading');
        return notice({ deferred: result.reason === 'capture-pending' ? 'pending-capture' : result.reason });
      case 'refused':
        return result.reason === 'conflicted' ? FAILED : this.refused(tap, result.reason);
    }
  }

  private async fromObject(tap: Tap, remote: Remote, bookId: string): Promise<End> {
    const { id, onProgress } = this.startTransfer(tap, remote);
    const reply = await remote.downloadObject(bookId, id, onProgress);
    if (tap.signal.aborted) return CANCELLED;
    if (!reply.ok) return this.refusedCode(tap, reply.code);
    if (reply.value.status === 'missing') return notice('cannot-download-yet');
    const { sha256, size, bytes } = reply.value.file;
    if (sha256 !== bookId || size !== bytes.byteLength) return FAILED;
    const installed = await this.ports.installObject(bookId, bytes.slice().buffer, tap.flow);
    if (installed.status === 'outcome') {
      const { outcome } = installed;
      if (outcome.kind === 'deferred') return notice({ deferred: outcome.reason });
      if (outcome.kind === 'refused') return this.refused(tap, outcome.reason);
    }
    // The object is verified and its book is here: without this record the next synchronization
    // would send the whole file again. Losing it costs only that, so the download stands.
    await remote.recordObject(bookId).catch(() => undefined);
    if (installed.status === 'already-local') return { kind: 'installed', bookId };
    return { kind: 'installed', bookId, ...(installed.leaseReleaseFailed ? { locked: true as const } : {}) };
  }

  /** A fresh id per read; progress of any other transfer of this or an earlier tap is ignored. */
  private startTransfer(tap: Tap, remote: Remote): { id: TransferId; onProgress: (p: TransferProgress) => void } {
    const id = crypto.randomUUID();
    tap.transfer = { id, remote };
    const onProgress = (progress: TransferProgress) => {
      if (this.active === tap && tap.transfer?.id === id && tap.advance(progress)) this.emit();
    };
    return { id, onProgress };
  }

  private offline(tap: Tap): End {
    return tap.received ? FAILED : notice('offline');
  }

  private refused(tap: Tap, reason: RefusedReason): End {
    if (reason === 'cancelled') return CANCELLED;
    if (reason === 'offline') return this.offline(tap);
    if (reason === 'unsupported-content') return notice('unsupported');
    if (reason === 'removed') return notice('removed-book');
    return FAILED;
  }

  private refusedCode(tap: Tap, code: SyncErrorCode): End {
    if (code === 'cancelled') return CANCELLED;
    if (code === 'offline') return this.offline(tap);
    if (code === 'contention') return notice('another-downloading');
    return FAILED;
  }

  /**
   * Appends the source link with exactly the reviewed parents. The review lives in
   * `openDiscovered`, so a stale append opens the row again for fresh parents. The book is
   * installed by now: if the link cannot be recorded, it stays a local book.
   */
  private async recordSource(
    tap: Tap,
    first: Extract<DiscoveredDownloadResult, { kind: 'opened' }>,
    reopen: () => Promise<DiscoveredDownloadResult>,
  ): Promise<void> {
    let current = first;
    try {
      for (let retry = 0; current.change !== null; retry += 1) {
        const appended = await this.ports.appendSource(current.change, current.parents);
        if (appended !== 'stale' || retry === MAX_STALE_RETRIES || tap.signal.aborted) return;
        const next = await reopen();
        if (next.kind !== 'opened') return;
        current = next;
      }
    } catch {
      // See above: the installed book is kept.
    }
  }

  /** Publishes the end on the card, unless the tap was cancelled, which already did. */
  private async finish(tap: Tap, end: End): Promise<void> {
    const shelfChanged = end.kind === 'installed' || end.kind === 'failed' ||
      // The file's hash is known now, so the shelf can drop a removed book's card.
      (end.kind === 'notice' && (end.notice === 'cannot-download-yet' || end.notice === 'removed-book'));
    // A shelf that cannot be read now is read again by the next reload.
    if (shelfChanged) await this.ports.reloadShelf().catch(() => undefined);
    if (this.active !== tap) return;
    this.active = null;
    if (end.kind === 'failed') this.failed.add(tap.key);
    this.emit();
    if (end.kind === 'notice') this.ports.notify(end.notice);
    if (end.kind !== 'installed' || end.bookId === undefined) return;
    if (end.locked) this.ports.notify({ deferred: 'contention' });
    else if (this.ports.canOpen()) this.ports.openBook(end.bookId);
  }
}
