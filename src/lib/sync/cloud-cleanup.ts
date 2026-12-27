/* SPDX-License-Identifier: MPL-2.0 */
/**
 * The cleanups of the sync folder the reader asks for in Settings (LIB-018, LIB-019), each a
 * cycle of the foreground session: delete the files of removed books, start the cloud over from
 * this device, or bring this device to a cloud that another one started over. These are the only
 * runs that delete remote objects. The folder is never listed: what to delete comes from the
 * journals, so an object no journal names stays.
 */
import type { BookMetadata } from '../model';
import { drainCapture, type CaptureControl, type SyncCycle } from './coordinator';
import { JournalContentionError, type JournalProvider, type RemoteSnapshot } from './engine';
import type { ForegroundCycle } from './foreground-session';
import { decodeRemoteJournal, encodeRemoteJournal, type RemoteJournal } from './journal';
import type { LibraryReplacement, PersistentJournalRepository } from './persistent';
import { verifyPublication, type LocalPublicationSource, type PublicationObjects } from './publications';
import { journalRemovedBooks } from './removed-books';

export type CloudCleanup =
  | { kind: 'purge'; bookIds: readonly string[] }
  | { kind: 'restart' }
  | { kind: 'rejoin'; keep: 'cloud' | 'device' };

export interface CleanupPorts {
  readonly local: Pick<PersistentJournalRepository,
    'capture' | 'load' | 'recordPurged' | 'planFromDevice' | 'planFromCloud' | 'replaceLibrary'>;
  readonly remote: JournalProvider;
  readonly objects: PublicationObjects;
  readonly library: LocalPublicationSource & { list(): Promise<BookMetadata[]> };
  /** The ordinary synchronization of the same session. */
  readonly synchronize: ForegroundCycle;
  /** Names the folder in the notes of deleted files. */
  readonly scope: string;
  /** Resolves when the book has no file in the folder any more; rejects otherwise. */
  delete(bookId: string): Promise<void>;
  createId(): string;
}

/** Conditional writes, and local replacements, tried again after a concurrent change. */
const ATTEMPTS = 4;

export function cloudCleanup(ports: CleanupPorts, cleanup: CloudCleanup): ForegroundCycle {
  switch (cleanup.kind) {
    case 'purge': return { run: control => purge(ports, cleanup.bookIds, control) };
    case 'restart': return { run: control => restart(ports, control) };
    case 'rejoin': return { run: control => rejoin(ports, cleanup.keep, control) };
  }
}

/** Synchronizes first, so a book another device restored meanwhile keeps its files. */
async function purge(ports: CleanupPorts, bookIds: readonly string[], control: CaptureControl): Promise<SyncCycle> {
  const cycle = await ports.synchronize.run(control);
  if (cycle.status === 'deferred') return cycle;
  const removed = journalRemovedBooks(await ports.local.load());
  for (const id of bookIds.filter(id => removed.has(id))) {
    control.checkpoint();
    await ports.delete(id);
    await ports.local.recordPurged(ports.scope, id);
  }
  return cycle;
}

/**
 * Uploads what this device holds, deletes the files of every other book the journals name, then
 * replaces the journal and at last the local library. Deleting comes before the new journal, so
 * an interrupted restart still knows what to delete when it is repeated. After the journal is
 * written nothing cancels: a device left behind would find a cloud it no longer belongs to.
 */
async function restart(ports: CleanupPorts, control: CaptureControl): Promise<SyncCycle> {
  const progress = await drainCapture(ports.local, control);
  const { captured } = progress;
  const epoch = ports.createId();
  const plan = progress.pending ? null : await ports.local.planFromDevice(await ports.library.list(), epoch);
  if (!plan) return { status: 'deferred', captured, progress };
  const { keep } = plan.request;
  for (const id of keep) {
    control.checkpoint();
    await ensureObject(ports, id);
  }
  const kept = new Set(keep);
  const attempts = await publishAnew(ports, { journal: plan.journal, epoch }, async old => {
    for (const id of new Set([...plan.dropped, ...old])) {
      if (kept.has(id)) continue;
      control.checkpoint();
      await ports.delete(id);
    }
    control.checkpoint();
  });
  await replaceFromDevice(ports, epoch, kept);
  return {
    status: 'reconciled', captured, progress,
    result: { attempts, uploaded: true, operationCount: plan.journal.operations.length },
  };
}

/** A valid object stays; a missing or damaged one is written from this device's verified copy. */
async function ensureObject({ library, objects, ...ports }: CleanupPorts, id: string): Promise<void> {
  const existing = await objects.read(id);
  if (existing && await isPublication(id, existing)) return;
  const data = await library.read(id);
  const bytes = data instanceof Blob ? await data.arrayBuffer() : data;
  await verifyPublication(id, bytes);
  if (existing) await ports.delete(id);
  if (!await objects.create(id, bytes)) throw new JournalContentionError();
}

async function isPublication(id: string, bytes: ArrayBuffer): Promise<boolean> {
  try {
    await verifyPublication(id, bytes);
    return true;
  } catch {
    return false;
  }
}

async function publishAnew(
  { remote }: CleanupPorts, next: RemoteJournal, clean: (old: ReadonlySet<string>) => Promise<void>,
): Promise<number> {
  const content = encodeRemoteJournal(next);
  for (let attempt = 1; attempt <= ATTEMPTS; attempt++) {
    const snapshot = await remote.read();
    // A write whose answer was lost: this is already the new history.
    if (snapshot && epochOf(snapshot) === next.epoch) return attempt;
    await clean(bookIdsIn(snapshot ?? await remote.readLegacy()));
    if (await remote.compareAndSwap(snapshot?.revision ?? null, content)) return attempt;
  }
  throw new JournalContentionError();
}

function epochOf({ content }: RemoteSnapshot): string | null {
  try {
    return decodeRemoteJournal(content).epoch;
  } catch {
    return null;
  }
}

/** Every book an old journal names. It is read as text: a restart must work on a damaged journal too. */
function bookIdsIn(snapshot: RemoteSnapshot | null): ReadonlySet<string> {
  const names = snapshot?.content.matchAll(/"bookId"\s*:\s*"([a-f0-9]{64})"/g) ?? [];
  return new Set([...names].map(([, id]) => id));
}

/** Follows the edits made meanwhile, which the next synchronization publishes. */
async function replaceFromDevice(ports: CleanupPorts, epoch: string | null, published: ReadonlySet<string>): Promise<void> {
  await replaceLibrary(ports, async () => {
    await drainCapture(ports.local);
    const plan = await ports.local.planFromDevice(await ports.library.list(), epoch, published);
    return plan?.request ?? null;
  });
}

async function replaceLibrary({ local }: CleanupPorts, plan: () => Promise<LibraryReplacement | null>): Promise<void> {
  for (let attempt = 1; attempt <= ATTEMPTS; attempt++) {
    const request = await plan();
    if (request && (await local.replaceLibrary(request)).outcome === 'applied') return;
  }
  throw new JournalContentionError();
}

async function rejoin(ports: CleanupPorts, keep: 'cloud' | 'device', control: CaptureControl): Promise<SyncCycle> {
  control.checkpoint();
  const snapshot = await ports.remote.read();
  control.checkpoint();
  // Emptied since: there is no history to join.
  if (!snapshot) throw new JournalContentionError();
  const remote = decodeRemoteJournal(snapshot.content);
  if (keep === 'cloud') {
    await replaceLibrary(ports, async () => ports.local.planFromCloud(remote, await ports.library.list()));
  } else {
    await replaceFromDevice(ports, remote.epoch, new Set());
  }
  return ports.synchronize.run(control);
}
