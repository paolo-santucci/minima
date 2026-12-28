/* SPDX-License-Identifier: MPL-2.0 */
import type { BookRecord, ReadingState } from './model';
import { ReadingStateService } from './state-repository';
import { nativeReadingMarks, nativeStateRepository } from './native-state';
import { BookActions, type ClearPlan, type FinishedWriter, type HighlightClearer, type MetadataEditor } from './book-actions';
import { deriveBookMarks, journalMarks, storedFraction, type BookMarks, type LocalReading } from './reading-marks';
import type { HighlightClearPlan } from './sync/persistent';
import { LibraryService, browserLibraryStore } from './library-repository';
import { editBookMetadata, nativeCoverStore, nativeLibrary } from './native-library';
import { CoverShelf } from './cover-thumbnails';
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
import { drainCapture } from './sync/coordinator';
import { copyAnnotations } from './sync/copy-annotations';
import { MergeCopies, type MergeCopiesPorts } from './merge-copies';
import { ReaderSession } from './reader-session';
import { SettingsRepository, browserSettingsStore, nativeSettingsStore } from './settings';

/** Bytes, not a Blob: WebKit cannot store Blobs in IndexedDB in ephemeral sessions. */
interface CoverRecord { id: string; type: string; bytes: ArrayBuffer }
/** Preview-only finished mark; the native app keeps it in the sync journal. */
interface MarkRecord { id: string; finishedAt: string | null }

let connection: Promise<IDBDatabase> | undefined;
function database() {
  if (!connection) connection = new Promise((resolve, reject) => {
    const req = indexedDB.open('minima-poc', 3);
    // Version 2 adds the device-local cover thumbnails, version 3 the finished marks;
    // existing stores and their records are kept.
    req.onupgradeneeded = () => {
      for (const store of ['books', 'states', 'covers', 'marks']) {
        if (!req.result.objectStoreNames.contains(store)) req.result.createObjectStore(store, { keyPath: 'id' });
      }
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
async function write(store: string, value: BookRecord | ReadingState | CoverRecord): Promise<void> {
  const db = await database();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(store, 'readwrite');
    const req = tx.objectStore(store).put(value);
    req.onerror = () => reject(req.error ?? new Error('IndexedDB put failed: ' + store));
    tx.oncomplete = () => resolve();
    tx.onabort = () => reject(tx.error ?? new Error('IndexedDB write aborted: ' + store));
  });
}
/** Read and replace one record in a single transaction. `change` returns undefined to
 * write nothing; resolves whether it wrote. */
async function update<T>(store: string, key: string, change: (current: T | undefined) => T | undefined): Promise<boolean> {
  const db = await database();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(store, 'readwrite');
    const objects = tx.objectStore(store);
    const req = objects.get(key);
    let written = false;
    req.onsuccess = () => {
      const next = change(req.result as T | undefined);
      if (next === undefined) return;
      objects.put(next);
      written = true;
    };
    tx.oncomplete = () => resolve(written);
    tx.onabort = () => reject(tx.error ?? new Error('IndexedDB update aborted: ' + store));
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

// The reader and any future native projection must use the same gate. Each store
// is chosen once, here: native adapters (v2 reads, leased write) under Tauri, or
// IndexedDB in the browser preview. Native failures never fall back to IndexedDB.
export const readerSessionGate = new ReaderSessionGate();

const native = nativeLibrary();
const library = new LibraryService(native
  ? {
      list: () => native.list(),
      read: (id: string) => native.readV2(id),
      importLocal: (book: BookRecord) => native.importLocal(book),
      backfillMetadata: (limit?: number) => native.backfillMetadata(limit),
    }
  : browserLibraryStore({
      ids: bookIds,
      get: id => read<BookRecord | undefined>('books', id),
      save: book => write('books', book),
    }));
export const listBooks = () => library.list();
/** Thumbnails for the library grid; one shelf per app, disposed with it. */
export function coverShelf(): CoverShelf {
  return new CoverShelf(nativeCoverStore() ?? {
    read: async id => {
      const record = await read<CoverRecord | undefined>('covers', id);
      return record ? new Blob([record.bytes], { type: record.type }) : undefined;
    },
    write: async (id, image) => write('covers', { id, type: image.type, bytes: await image.arrayBuffer() }),
  });
}
export const readBook = (id: string) => library.read(id);
/** Native catalog metadata backfill, drained; `undefined` in the browser preview.
 * See `LibraryService.backfillMetadata`. */
export const backfillCatalogMetadata = (isCancelled?: () => boolean) => library.backfillMetadata(isCancelled);
/** Explicit user import; see `LibraryStore.importLocal`. */
export const importLocalBook = (book: BookRecord) => library.importLocal(book);

const nativeState = nativeStateRepository();
const states = new ReadingStateService(nativeState
  ? {
      get: (id: string) => nativeState.getV2(id),
      save: async (state: ReadingState) => {
        const leaseId = readerSessionGate.readerLeaseId(state.id);
        if (leaseId === undefined) throw new ContractError('invalid-request');
        await nativeState.saveLeased(state, leaseId);
      },
    }
  : {
      get: id => read<ReadingState | undefined>('states', id),
      save: state => write('states', state),
    });
export const saveState = (state: ReadingState) => states.save(state);

export const getState = (id: string) => states.get(id);

/** Device-local export settings: the native table under Tauri, localStorage in the preview. */
export const settings = new SettingsRepository(nativeSettingsStore() ?? browserSettingsStore());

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
  return new RemoteBookConflictResolver(readerSessionGate,native,journal);
}
/** Native-only advisory catalog; does not start sync. */
export function nativeCatalogAvailability() {
  const journal = nativeJournalRepository();
  const ipc = nativeMaterializationIpc();
  if (!journal || !ipc) return undefined;
  return listCatalogAvailability(journal,{listCatalog:() => ipc.listMaterializationCatalog()});
}
/** Native-only capabilities supplied to an explicit lifecycle/foreground flow.
 * Construction performs no IPC and contacts no provider. */
export interface NativeMaterializationSessionOptions {
  /** Authorized remote reader for confirmed transfers only, never resume validation. */
  readonly read?: (bookId: string, signal?: AbortSignal) => Promise<ArrayBuffer | null>;
  readonly nextRequestId?: () => string;
  readonly snapshot?: (bookId: string) => Promise<MaterializationSnapshot>;
  readonly refresh?: (bookId: string) => Promise<void>;
  /** Local sync-document device identity supplied to resume review. */
  readonly localDeviceId?: string | (() => Promise<string> | string);
  /** Positions of a book the reader already chose between, which the review does not ask about again. */
  readonly answeredPositions?: (bookId: string) => ReadonlySet<string>;
  /** Isolated offline locator validator factory; defaults to the pinned engine. */
  readonly locator?: () => Promise<LocatorValidator> | LocatorValidator;
}

/**
 * Compose the native materialization session over the shared gate, typed IPC
 * adapters and the existing foreground ticket ports. Browser preview returns
 * `undefined`; every capability is lazy so constructing the session performs
 * no IPC or provider request.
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
    ? {localDeviceId, readBody, createLocator, answered: options.answeredPositions}
    : undefined;
  return new MaterializationSession({
    gate: readerSessionGate,
    leases: ipc,
    settleCatalog: async _bookId => {
      await ipc.listMaterializationCatalog();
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

function previewReading({ id, cfi, fraction, highlights }: ReadingState): LocalReading {
  return {
    bookId: id,
    positioned: typeof cfi === 'string',
    fraction: storedFraction(typeof fraction === 'number' ? fraction : undefined) ?? null,
    highlights: Array.isArray(highlights) ? highlights.length : 0,
    notes: Array.isArray(highlights) ? highlights.filter(({ note }) => note?.trim()).length : 0,
  };
}

const listReadings = nativeReadingMarks();
const journal = nativeJournalRepository();

/** A mark per book, derived on every call and never stored: native rows merged with the
 * journal, or the preview's states and `marks` stores. Rejects when a source cannot be read. */
export async function readingMarks(): Promise<Map<string, BookMarks>> {
  if (listReadings && journal) {
    const [local, observed] = await Promise.all([listReadings(), journal.loadObserved()]);
    return deriveBookMarks(local, journalMarks(observed.journal));
  }
  const [rows, records] = await Promise.all([read<ReadingState[]>('states'), read<MarkRecord[]>('marks')]);
  return deriveBookMarks(rows.map(previewReading), {
    finished: new Map(records.map(record => [record.id, { finished: record.finishedAt !== null, heads: [] }])),
    latestFraction: new Map(),
    annotations: new Map(),
  });
}

/** The preview has one writer and no merge, so there is no basis to compare. */
const previewFinished: FinishedWriter = {
  setFinished: async (id, finished, _basis, at) =>
    await update<MarkRecord>('marks', id, current =>
      finished === (typeof current?.finishedAt === 'string')
        ? undefined
        : { id, finishedAt: finished ? at : null })
      ? 'applied'
      : 'unchanged',
};

/** `planned` is the counted highlight list, so a later change refuses the clear. */
interface PreviewClearPlan extends ClearPlan { readonly planned: string }
const isPreviewPlan = (plan: ClearPlan): plan is PreviewClearPlan => 'planned' in plan;
const previewClearer: HighlightClearer = {
  plan: async bookId => {
    const highlights = (await read<ReadingState | undefined>('states', bookId))?.highlights;
    if (!Array.isArray(highlights) || highlights.length === 0) return null;
    const plan: PreviewClearPlan = {
      bookId,
      highlights: highlights.length,
      notes: highlights.filter(highlight => highlight.note).length,
      planned: JSON.stringify(highlights),
    };
    return plan;
  },
  apply: async plan => {
    if (!isPreviewPlan(plan)) throw new ContractError('invalid-request');
    const cleared = await update<ReadingState>('states', plan.bookId, state =>
      state && JSON.stringify(state.highlights) === plan.planned ? { ...state, highlights: [] } : undefined);
    return cleared ? 'applied' : 'stale';
  },
};

const isNativePlan = (plan: ClearPlan): plan is HighlightClearPlan => 'tombstones' in plan;
const nativeClearer = journal && nativeState
  ? {
      plan: async (bookId: string) =>
        journal.planHighlightClear(bookId, (await nativeState.getV2(bookId)) ?? null),
      apply: async (plan: ClearPlan, leaseId: string | undefined) => {
        if (!isNativePlan(plan) || leaseId === undefined) throw new ContractError('invalid-request');
        return await journal.clearHighlights(plan, leaseId) ? 'applied' as const : 'stale' as const;
      },
    }
  : undefined;

/** The edit is saved once the native write returns. Capturing it at once keeps the catalog readable,
 * which it is not while an edit is staged; a capture that fails is left to the next synchronization. */
const nativeEditor: MetadataEditor | undefined = journal && {
  edit: async (bookId, changes, leaseId) => {
    const outcome = await editBookMetadata(bookId, changes, leaseId);
    if (outcome === 'applied') {
      await drainCapture(journal).catch(error => console.error('Minima: capture of a metadata edit failed', error));
    }
    return outcome;
  },
};

/** The library's book actions under the shared gate. Native writes go to the journal
 * and never fall back to IndexedDB. */
export const bookActions = new BookActions({
  acquire: bookId => readerSessionGate.acquire(bookId, 'mutation', nativeMaterializationIpc()),
  finished: journal ?? previewFinished,
  clearer: nativeClearer ?? previewClearer,
  editor: nativeEditor,
  now: () => new Date().toISOString(),
});

/** Composes the merge of a book's copies; `undefined` in the preview, which cannot remove a book. */
export function nativeMergeCopies(remove: MergeCopiesPorts['remove']): MergeCopies | undefined {
  if (!journal) return undefined;
  return new MergeCopies({
    capture: async () => !(await drainCapture(journal)).pending,
    annotations: async bookId => copyAnnotations(await journal.load(), bookId),
    open: openReaderSession,
    place: async (bytes, highlights) => (await import('./passage-book')).placeHighlights(bytes, highlights),
    finish: bookId => bookActions.markFinished(bookId),
    remove,
  });
}

export async function fingerprint(file: Blob): Promise<string> {
  const bytes = await crypto.subtle.digest('SHA-256', await file.arrayBuffer());
  return Array.from(new Uint8Array(bytes), x => x.toString(16).padStart(2, '0')).join('');
}
