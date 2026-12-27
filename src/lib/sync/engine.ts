/* SPDX-License-Identifier: MPL-2.0 */
import { decodeJournal, decodeRemoteJournal, encodeJournal, encodeRemoteJournal, emptyJournal, mergeJournals, type Journal, type RemoteJournal } from './journal';

export interface RemoteSnapshot { content: string; revision: string }
export interface JournalProvider {
  read(): Promise<RemoteSnapshot | null>;
  /** Read-only access to the superseded v1 journal object, used solely to upgrade
   *  when `read()` finds no v2 object. It must never write, delete or overwrite v1.
   *  Required so that no provider can silently skip the upgrade. */
  readLegacy(): Promise<RemoteSnapshot | null>;
  /** Null revision means create-only. False means a conditional-write conflict. */
  compareAndSwap(expectedRevision: string | null, content: string): Promise<boolean>;
}
export interface JournalRepository {
  load(): Promise<Journal>;
  /** Atomically union with local operations, never replace the local journal. */
  merge(incoming: Journal): Promise<Journal>;
  /** The history the local journal belongs to (see `RemoteJournal`); absent means it has none. */
  epoch?(): Promise<string | null>;
  /** Joins `epoch` when nothing would be mixed: false, with nothing written, when the local journal holds operations. */
  adoptEpoch?(epoch: string | null): Promise<boolean>;
}
/** Cooperative control for a foreground cycle. `checkpoint` throws the caller's
 *  private cancellation sentinel; the engine only propagates it, so a cancelled run
 *  starts no next stage while settled work is reconciled on the following attempt. */
export interface CycleControl {
  checkpoint(): void;
}
/** Availability evidence for the immutable objects newly referenced by a journal.
 *  Aggregate only: no object identifiers or personal text cross this boundary. */
export interface PreparationOutcome { verifiedObjects: number; scope: 'new-references-only' }
export interface PublicationPreparation {
  beforePublish(remote: Journal, merged: Journal, control?: CycleControl): Promise<void | PreparationOutcome>;
}
export interface SyncResult {
  attempts: number;
  uploaded: boolean;
  operationCount: number;
  /** Present only when preparation returned explicit evidence. Absent means the
   *  new references were not checked, which is not proof that content is available. */
  preparation?: PreparationOutcome;
}

/** Conditional-write retry exhaustion, distinct from the settings `contention` code. */
export class JournalContentionError extends Error {
  readonly code = 'journal-contention' as const;
  constructor() {
    super('Sync journal contention: conditional-write retry limit exceeded; local changes retained');
    this.name = 'JournalContentionError';
  }
}

/** The folder holds another history than this device's: merging them would bring back what a restart removed. */
export class CloudRestartedError extends Error {
  readonly code = 'cloud-restarted' as const;
  constructor() {
    super('The sync folder was started over; choose what this device keeps');
    this.name = 'CloudRestartedError';
  }
}

export class SyncEngine {
  constructor(private local: JournalRepository, private remote: JournalProvider, private maxAttempts = 4, private publications?: PublicationPreparation) {}

  async synchronize(control?: CycleControl): Promise<SyncResult> {
    for (let attempt = 1; attempt <= this.maxAttempts; attempt++) {
      control?.checkpoint();
      const snapshot = await this.remote.read();
      control?.checkpoint();
      // v2 absent: fall back to v1 for its content only. The write below still uses the
      // v2 snapshot (null), so the upgrade is a create-only publish and v1 stays untouched.
      // A history that was started over never takes v1 back: it holds what the restart removed.
      const local = await this.local.epoch?.() ?? null;
      let source: RemoteJournal = { journal: emptyJournal(), epoch: local };
      if (snapshot) source = decodeRemoteJournal(snapshot.content);
      else if (local === null) {
        const legacy = await this.remote.readLegacy();
        control?.checkpoint();
        if (legacy) source.journal = decodeJournal(legacy.content);
      }
      const { journal: remote, epoch } = source;
      if (epoch !== local && !await this.local.adoptEpoch?.(epoch)) throw new CloudRestartedError();
      // Store fetched operations before publishing: interruption cannot discard a fetched edit.
      const merged = await this.local.merge(remote);
      control?.checkpoint();
      const content = encodeRemoteJournal({ journal: merged, epoch });
      if (snapshot && content === encodeRemoteJournal(source))
        return { attempts: attempt, uploaded: false, operationCount: merged.operations.length };
      if (!snapshot && merged.operations.length === 0)
        return { attempts: attempt, uploaded: false, operationCount: 0 };
      // Production orchestration must provide publication preparation before enabling sync.
      let preparation: PreparationOutcome | undefined;
      if (this.publications) {
        const verified = control
          ? await this.publications.beforePublish(remote, merged, control)
          : await this.publications.beforePublish(remote, merged);
        // Report only explicit evidence. A void result carries no verified count, so the
        // legacy result shape is preserved and content is not implied available.
        if (verified) preparation = verified;
        control?.checkpoint();
      }
      // Retry always reads and merges first: a possibly committed write is reconciled,
      // never replayed as an unconditional overwrite.
      const committed = await this.remote.compareAndSwap(snapshot?.revision ?? null, content);
      control?.checkpoint();
      if (committed)
        return preparation
          ? { attempts: attempt, uploaded: true, operationCount: merged.operations.length, preparation }
          : { attempts: attempt, uploaded: true, operationCount: merged.operations.length };
    }
    throw new JournalContentionError();
  }
}

/** In-memory reference repository for protocol tests; not production persistence. */
export class MemoryJournalRepository implements JournalRepository {
  private journal: Journal;
  constructor(initial = emptyJournal()) { this.journal = mergeJournals(initial); }
  async load() { return decodeJournal(encodeJournal(this.journal)); }
  async merge(incoming: Journal) {
    const merged = mergeJournals(this.journal,incoming);
    this.journal = decodeJournal(encodeJournal(merged));
    return this.load();
  }
}
