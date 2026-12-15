/* SPDX-License-Identifier: MPL-2.0 */
import type { BookRecord, ReadingState } from './model';
import { ReadingStateService } from './state-repository';
import { nativeStateRepository } from './native-state';
import { LibraryService } from './library-repository';
import { nativeLibrary } from './native-library';
import { InactiveHighlightMaterializer, ReaderSessionGate } from './sync/inactive-highlights';
import { ContractError, type LocatorValidator } from './sync/materialization-contract';
import {
  MaterializationSession,
  type MaterializationSnapshot,
} from './sync/materialization-session';
import { nativeJournalRepository, nativeMaterializationIpc } from './sync/native-repository';
import { SelectedBookMaterializer } from './sync/selected-book';
import { listCatalogAvailability } from './sync/catalog-availability';
import { LocalBookConflictResolver } from './sync/local-book-conflict';
import { RemoteBookConflictResolver } from './sync/remote-book-conflict';
import { syncFailure, syncForeground } from './sync/provider-session';
import type { ForegroundFinishInput, ForegroundTarget } from './sync/foreground-session';
import { ReaderSession } from './reader-session';

let connection: Promise<IDBDatabase> | undefined;
function database() {
  if (!connection) connection = new Promise((resolve, reject) => {
    const req = indexedDB.open('minima-poc', 1);
    req.onupgradeneeded = () => {
      req.result.createObjectStore('books', { keyPath: 'id' });
      req.result.createObjectStore('states', { keyPath: 'id' });
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error ?? new Error('IndexedDB open failed'));
    req.onblocked = () => reject(new Error('IndexedDB open blocked'));
  });
  return connection;
}
async function read<T>(store: string, key?: string): Promise<T> {
  const db = await database();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(store, 'readonly');
    const req = key === undefined ? tx.objectStore(store).getAll() : tx.objectStore(store).get(key);
    req.onsuccess = () => resolve(req.result as T);
    req.onerror = () => reject(req.error ?? new Error('IndexedDB read failed: ' + store));
    tx.onabort = () => reject(tx.error ?? new Error('IndexedDB read aborted: ' + store));
  });
}
async function write(store: string, value: BookRecord | ReadingState): Promise<void> {
  const db = await database();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(store, 'readwrite');
    const req = tx.objectStore(store).put(value);
    req.onerror = () => reject(req.error ?? new Error('IndexedDB put failed: ' + store));
    tx.oncomplete = () => resolve();
    tx.onabort = () => reject(tx.error ?? new Error('IndexedDB write aborted: ' + store));
  });
}
async function bookIds(): Promise<string[]> {
  const db = await database();
  return new Promise((resolve, reject) => {
    const tx = db.transaction('books', 'readonly');
    const req = tx.objectStore('books').getAllKeys();
    req.onsuccess = () => resolve(req.result.map(String));
    req.onerror = () => reject(req.error ?? new Error('Library keys unavailable'));
    tx.onabort = () => reject(tx.error ?? new Error('Library listing aborted'));
  });
}

// The reader and any future native projection must use the same gate and
// migration service. Native paths use the additive v2 reads and leased write;
// browser preview stays on IndexedDB and native failures never fall back to it.
export const readerSessionGate = new ReaderSessionGate();

const native = nativeLibrary();
const libraryNative = native
  ? {
      list: () => native.list(),
      read: (id: string) => native.readV2(id),
      importIfMissing: (book: BookRecord) => native.importIfMissing(book),
      importLocal: (book: BookRecord) => native.importLocal(book),
      identities: () => native.identities(),
    }
  : undefined;
const library = new LibraryService({
  ids: bookIds,
  get: id => read<BookRecord | undefined>('books', id),
  save: book => write('books', book),
}, libraryNative);
export const listBooks = () => library.list();
export const saveBook = (book: BookRecord) => library.save(book);
export const readBook = (id: string) => library.read(id);
/** Explicit user import; see `LibraryService.importLocal`. */
export const importLocalBook = (book: BookRecord) => library.importLocal(book);

const nativeState = nativeStateRepository();
const nativeStateV2 = nativeState
  ? {
      get: (id: string) => nativeState.getV2(id),
      save: async (state: ReadingState) => {
        const leaseId = readerSessionGate.readerLeaseId(state.id);
        if (leaseId === undefined) throw new ContractError('invalid-request');
        await nativeState.saveLeased(state, leaseId);
      },
      importIfMissing: (state: ReadingState) => nativeState.importIfMissing(state),
    }
  : undefined;
const states = new ReadingStateService({
  get: id => read<ReadingState | undefined>('states', id),
  save: state => write('states', state),
}, nativeStateV2);
export const saveState = (state: ReadingState) => states.save(state);
export const getState = (id: string) => states.get(id);

/** Open one reader session with the shared gate, native reader lease and
 * v2/leased store composition. Browser preview uses its local store. */
export async function openReaderSession(bookId: string): Promise<ReaderSession | null> {
  const leases = nativeMaterializationIpc();
  return ReaderSession.open(readerSessionGate, bookId, {
    leases,
    readState: id => states.get(id),
    readBook: async id => {
      const data = await library.read(id);
      return data instanceof Blob ? data.arrayBuffer() : data;
    },
    saveState: async (state, leaseId) => {
      if (nativeState) {
        if (leaseId === undefined) throw new ContractError('invalid-request');
        await nativeState.saveLeased(state, leaseId);
      } else {
        await states.save(state);
      }
    },
  });
}

export function nativeInactiveHighlightMaterializer() {
  const journal = nativeJournalRepository();
  return journal
    ? new InactiveHighlightMaterializer(
        readerSessionGate, states, journal, nativeMaterializationIpc(),
      )
    : undefined;
}
/** Internal composition boundary; no provider access is initiated here.
 * The caller must supply a scoped, authorized reader before production use. */
export function nativeSelectedBookMaterializer(
  read: (id: string, signal?: AbortSignal) => Promise<ArrayBuffer | null>,
) {
  const journal = nativeJournalRepository();
  if (!journal) return undefined;
  const ipc = nativeMaterializationIpc();
  return new SelectedBookMaterializer(readerSessionGate, library, journal, read,
    ipc ? {
      leases: ipc,
      transfer: ipc,
      retained: {
        getMetadata: async id => (await ipc.listMaterializationCatalog()).items
          .find(item => item.metadata.id === id && !item.removed)?.metadata,
      },
    } : undefined);
}
/** Local-only conflict coordination. Call only after explicit user confirmation. */
export function nativeLocalBookConflictResolver() {
  const journal = nativeJournalRepository();
  const native = nativeLibrary();
  if (!journal || !native) return undefined;
  return new LocalBookConflictResolver(readerSessionGate,native,journal);
}
/** Native-only remote conflict coordination. Call only after explicit confirmation. */
export function nativeRemoteBookConflictResolver() {
  const journal = nativeJournalRepository();
  const native = nativeLibrary();
  if (!journal || !native) return undefined;
  return new RemoteBookConflictResolver(readerSessionGate,native,{ids:bookIds},journal);
}
/** Native-only advisory catalog; does not migrate legacy rows or start sync. */
export function nativeCatalogAvailability() {
  const journal = nativeJournalRepository();
  const native = nativeLibrary();
  if (!journal || !native) return undefined;
  return listCatalogAvailability(journal,native,{ids:bookIds});
}
/** Native-only capabilities supplied to an explicit lifecycle/foreground flow.
 * Construction never reads IndexedDB or contacts a provider. */
export interface NativeMaterializationSessionOptions {
  /** Authorized remote reader for confirmed transfers only, never resume validation. */
  readonly read?: (bookId: string, signal?: AbortSignal) => Promise<ArrayBuffer | null>;
  readonly nextRequestId?: () => string;
  readonly snapshot?: (bookId: string) => Promise<MaterializationSnapshot>;
  readonly refresh?: (bookId: string) => Promise<void>;
  /** Local sync-document device identity supplied to resume review. */
  readonly localDeviceId?: string | (() => Promise<string> | string);
  /** Isolated offline locator validator factory; defaults to the pinned engine. */
  readonly locator?: () => Promise<LocatorValidator> | LocatorValidator;
}

/**
 * Compose the native materialization session over the shared gate, typed IPC
 * adapters and the existing foreground ticket ports. Browser preview returns
 * `undefined`; every capability is lazy so constructing the session performs
 * no IPC, IndexedDB access or provider request.
 */
export function nativeMaterializationSession(
  options: NativeMaterializationSessionOptions = {},
): MaterializationSession | undefined {
  const journal = nativeJournalRepository();
  const ipc = nativeMaterializationIpc();
  if (!journal || !ipc) return undefined;
  const transferMaterializer = options.read
    ? nativeSelectedBookMaterializer(options.read)
    : undefined;
  const snapshot = options.snapshot ?? (async (bookId: string): Promise<MaterializationSnapshot> => {
    const catalog = await ipc.listMaterializationCatalog();
    const item = catalog.items.find(candidate => candidate.metadata.id === bookId);
    const state = nativeState ? (await nativeState.getV2(bookId)) ?? null : null;
    const local = await journal.loadObserved();
    // Observations and heads must belong to the revision the request names.
    if (local.revision !== catalog.revision) throw syncFailure('journal-contention');
    return {
      revision: catalog.revision,
      expected: {
        metadata: item ? item.metadata : null,
        state,
        content: item ? item.content : null,
        removed: item ? item.removed : false,
      },
      journal: local.journal,
      observed: local.observed,
      pendingCapture: catalog.pendingCapture || local.pending,
    };
  });
  const refresh = options.refresh ?? (async (_bookId: string) => {
    await ipc.listMaterializationCatalog();
  });
  const foreground = options.nextRequestId
    ? {
        acquisition: { acquire: (requestId: string) => syncForeground.acquire(requestId) },
        cancellation: {
          cancel: (target: ForegroundTarget) => syncForeground.cancel(target),
        },
        finalization: {
          finish: (input: ForegroundFinishInput) => syncForeground.finish(input),
        },
        nextRequestId: options.nextRequestId,
      }
    : undefined;
  // Resume must validate the bytes already held locally, even when a remote
  // reader was supplied for explicit download/redownload actions.
  const readBody = native ? (bookId: string) => native.readV2(bookId) : undefined;
  const suppliedDeviceId = options.localDeviceId;
  const localDeviceId = suppliedDeviceId === undefined
    ? undefined
    : typeof suppliedDeviceId === 'string'
      ? () => suppliedDeviceId
      : suppliedDeviceId;
  const createLocator = options.locator ?? (async () => {
    const { FoliateLocatorValidator } = await import('./engine');
    return new FoliateLocatorValidator();
  });
  const resume = localDeviceId && readBody
    ? {localDeviceId, readBody, createLocator}
    : undefined;
  return new MaterializationSession({
    gate: readerSessionGate,
    leases: ipc,
    migrate: async bookId => {
      await ipc.listMaterializationCatalog();
      // Resolve legacy state before absence can authorize a default-pace adoption.
      // getPersisted preserves native authority and propagates failed imports.
      await states.getPersisted(bookId);
    },
    capture: maxSnapshots => journal.capture(maxSnapshots),
    snapshot,
    commands: ipc,
    refresh,
    transfer: transferMaterializer
      ? {transfer: confirmation => transferMaterializer.transfer(confirmation)}
      : undefined,
    foreground,
    resume,
    createId: () => crypto.randomUUID(),
  });
}

export async function fingerprint(file: Blob): Promise<string> {
  const bytes = await crypto.subtle.digest('SHA-256', await file.arrayBuffer());
  return Array.from(new Uint8Array(bytes), x => x.toString(16).padStart(2, '0')).join('');
}
